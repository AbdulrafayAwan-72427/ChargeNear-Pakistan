// Phase 3 Step 4: driver "My Bookings" action rules.
// Pure unit tests — no database, no env vars. The rules mirror
// supabase/migrations/20261118_phase3_bookings.sql RPCs exactly.
import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import {
  getDriverBookingActions,
  getDriverBookingGroup,
  isValidMandatoryReason,
} from '../src/utils/driverBookingActions.ts'
import { isSafeInternalRedirect } from '../src/utils/urlUtils.ts'
import type { BookingState } from '../src/types/charger.ts'

// Session: 20 Dec 2026, 10:00–12:00 PKT = 05:00–07:00 UTC.
const START = '2026-12-20T05:00:00.000Z'
const END = '2026-12-20T07:00:00.000Z'
const startMs = new Date(START).getTime()
const endMs = new Date(END).getTime()
const HOUR = 60 * 60 * 1000
const MIN = 60 * 1000

function actions(state: BookingState, nowMs: number) {
  return getDriverBookingActions(
    { state, start_time: START, end_time: END },
    nowMs,
  )
}

describe('getDriverBookingGroup', () => {
  test('requested and accepted are upcoming', () => {
    assert.equal(getDriverBookingGroup('requested'), 'upcoming')
    assert.equal(getDriverBookingGroup('accepted'), 'upcoming')
  })

  test('checked_in is active', () => {
    assert.equal(getDriverBookingGroup('checked_in'), 'active')
  })

  test('every terminal state is past', () => {
    const past: BookingState[] = [
      'declined',
      'cancelled_by_driver',
      'cancelled_by_driver_late',
      'cancelled_by_host',
      'cancelled_after_checkin',
      'expired',
      'completed',
      'ended_unconfirmed',
    ]
    for (const state of past) {
      assert.equal(getDriverBookingGroup(state), 'past', state)
    }
  })
})

describe('driver cancel rules (cancel_booking)', () => {
  test('requested booking can always be cancelled, never late', () => {
    const a = actions('requested', startMs - 30 * MIN)
    assert.equal(a.canCancel, true)
    assert.equal(a.isLateCancellation, false)
  })

  test('accepted booking cancelled more than 2h before start is not late', () => {
    const a = actions('accepted', startMs - 3 * HOUR)
    assert.equal(a.canCancel, true)
    assert.equal(a.isLateCancellation, false)
  })

  test('exactly 2h before start is not late (backend: now <= start - 2h)', () => {
    const a = actions('accepted', startMs - 2 * HOUR)
    assert.equal(a.canCancel, true)
    assert.equal(a.isLateCancellation, false)
  })

  test('inside 2h before start is a late cancellation', () => {
    const a = actions('accepted', startMs - 2 * HOUR + 1)
    assert.equal(a.canCancel, true)
    assert.equal(a.isLateCancellation, true)
  })

  test('accepted booking cannot be cancelled at or after start', () => {
    assert.equal(actions('accepted', startMs).canCancel, false)
    assert.equal(actions('accepted', startMs + HOUR).canCancel, false)
  })

  test('checked_in and terminal states cannot be cancelled', () => {
    assert.equal(actions('checked_in', startMs + HOUR).canCancel, false)
    assert.equal(actions('completed', startMs - HOUR).canCancel, false)
    assert.equal(actions('declined', startMs - HOUR).canCancel, false)
  })
})

describe('driver check-in rules (check_in_booking)', () => {
  test('before start: not available, with hint', () => {
    const a = actions('accepted', startMs - MIN)
    assert.equal(a.canCheckIn, false)
    assert.match(a.checkInHint ?? '', /start time/)
  })

  test('at start and during session: available', () => {
    assert.equal(actions('accepted', startMs).canCheckIn, true)
    assert.equal(actions('accepted', endMs - MIN).canCheckIn, true)
  })

  test('at/after end: not offered (backend would end it unconfirmed)', () => {
    const a = actions('accepted', endMs)
    assert.equal(a.canCheckIn, false)
    assert.match(a.checkInHint ?? '', /passed/)
  })

  test('only accepted bookings can check in', () => {
    assert.equal(actions('requested', startMs + MIN).canCheckIn, false)
    assert.equal(actions('checked_in', startMs + MIN).canCheckIn, false)
  })
})

describe('driver complete/abort rules', () => {
  test('completion blocked in first 15 minutes, with hint', () => {
    const a = actions('checked_in', startMs + 14 * MIN)
    assert.equal(a.canComplete, false)
    assert.match(a.completeHint ?? '', /15 minutes/)
    assert.equal(a.canAbort, true)
  })

  test('completion available from start + 15 minutes', () => {
    assert.equal(actions('checked_in', startMs + 15 * MIN).canComplete, true)
    assert.equal(actions('checked_in', endMs + HOUR).canComplete, true)
  })

  test('abort only for checked-in sessions', () => {
    assert.equal(actions('accepted', startMs + HOUR).canAbort, false)
    assert.equal(actions('completed', endMs).canAbort, false)
  })
})

describe('exact location reveal rules (get_booking_location)', () => {
  test('requested: hidden until host accepts', () => {
    const a = actions('requested', startMs - HOUR)
    assert.equal(a.canRevealLocation, false)
    assert.match(a.locationHint ?? '', /accepts/)
  })

  test('accepted and checked_in: revealable until end + 2h', () => {
    assert.equal(actions('accepted', startMs - HOUR).canRevealLocation, true)
    assert.equal(actions('checked_in', startMs + HOUR).canRevealLocation, true)
    assert.equal(actions('accepted', endMs + 2 * HOUR).canRevealLocation, true)
  })

  test('after end + 2h: access expired', () => {
    const a = actions('accepted', endMs + 2 * HOUR + 1)
    assert.equal(a.canRevealLocation, false)
    assert.match(a.locationHint ?? '', /ended/)
  })

  test('terminal states never reveal location', () => {
    for (const state of ['declined', 'cancelled_by_host', 'completed', 'expired'] as BookingState[]) {
      assert.equal(actions(state, startMs).canRevealLocation, false, state)
    }
  })
})

describe('mandatory reason validation', () => {
  test('requires at least 10 trimmed characters', () => {
    assert.equal(isValidMandatoryReason('short'), false)
    assert.equal(isValidMandatoryReason('   padded   '), false)
    assert.equal(isValidMandatoryReason('Charger is not working'), true)
    assert.equal(isValidMandatoryReason('  1234567890  '), true)
  })
})

describe('my-bookings route allowlist', () => {
  test('/my-bookings is an allowed internal redirect', () => {
    assert.equal(isSafeInternalRedirect('/my-bookings'), true)
    assert.equal(isSafeInternalRedirect('/my-bookings?tab=past'), true)
  })
})
