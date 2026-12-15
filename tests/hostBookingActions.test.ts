// Phase 3 Step 5: host booking action rules.
// Pure unit tests — no database, no env vars. The rules mirror the host
// flows in supabase/migrations/20261118_phase3_bookings.sql exactly.
import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { getHostBookingActions } from '../src/utils/hostBookingActions.ts'
import type { BookingState } from '../src/types/charger.ts'

// Session: 20 Dec 2026, 10:00–12:00 PKT = 05:00–07:00 UTC.
const START = '2026-12-20T05:00:00.000Z'
const END = '2026-12-20T07:00:00.000Z'
const startMs = new Date(START).getTime()
const endMs = new Date(END).getTime()
const HOUR = 60 * 60 * 1000
const MIN = 60 * 1000

function actions(state: BookingState, nowMs: number) {
  return getHostBookingActions(
    { state, start_time: START, end_time: END },
    nowMs,
  )
}

describe('host cancel rules (cancel_booking, host flow)', () => {
  test('accepted booking can be cancelled before start', () => {
    assert.equal(actions('accepted', startMs - HOUR).canCancel, true)
    assert.equal(actions('accepted', startMs - MIN).canCancel, true)
  })

  test('at/after start host cancellation is closed, with hint', () => {
    const during = actions('accepted', startMs)
    assert.equal(during.canCancel, false)
    assert.match(during.cancelHint ?? '', /started/)

    const after = actions('accepted', endMs)
    assert.equal(after.canCancel, false)
    assert.match(after.cancelHint ?? '', /passed/)
  })

  test('requested bookings are declined, never host-cancelled', () => {
    assert.equal(actions('requested', startMs - HOUR).canCancel, false)
  })

  test('checked_in and terminal states cannot be host-cancelled', () => {
    assert.equal(actions('checked_in', startMs + HOUR).canCancel, false)
    assert.equal(actions('completed', startMs - HOUR).canCancel, false)
    assert.equal(actions('cancelled_by_host', startMs - HOUR).canCancel, false)
  })
})

describe('host complete/abort rules', () => {
  test('completion blocked in first 15 minutes, with hint; abort open', () => {
    const a = actions('checked_in', startMs + 14 * MIN)
    assert.equal(a.canComplete, false)
    assert.match(a.completeHint ?? '', /15 minutes/)
    assert.equal(a.canAbort, true)
  })

  test('completion available from start + 15 minutes, even after end', () => {
    assert.equal(actions('checked_in', startMs + 15 * MIN).canComplete, true)
    assert.equal(actions('checked_in', endMs + HOUR).canComplete, true)
  })

  test('complete/abort only for checked-in sessions', () => {
    for (const state of ['requested', 'accepted', 'completed', 'expired'] as BookingState[]) {
      const a = actions(state, startMs + HOUR)
      assert.equal(a.canComplete, false, state)
      assert.equal(a.canAbort, false, state)
    }
  })
})

describe('invalid times', () => {
  test('no actions offered for unparseable session times', () => {
    const a = getHostBookingActions(
      { state: 'accepted', start_time: 'not-a-date', end_time: END },
      startMs - HOUR,
    )
    assert.equal(a.canCancel, false)
    assert.equal(a.canComplete, false)
    assert.equal(a.canAbort, false)
  })
})
