import test from 'node:test'
import assert from 'node:assert/strict'
import {
  formatPKTDateTime,
  formatPKTTime,
  formatPKTEndDateTime,
  isSamePKTDate,
  getDefaultNextHourPKT,
  getDefaultBookingTimesPKT,
  pktLocalInputToUtcIso,
  utcIsoToPktLocalInput,
  formatDuration,
  getWindowStatus,
  PKT_TIMEZONE,
  PKT_OFFSET_STR,
} from '../src/utils/dateTimeUtils.ts'
import { computeSafeWindowStart } from '../src/utils/bookingUtils.ts'

test('dateTimeUtils - Pakistan Timezone configuration', () => {
  assert.equal(PKT_TIMEZONE, 'Asia/Karachi')
  assert.equal(PKT_OFFSET_STR, '+05:00')
})

test('dateTimeUtils - pktLocalInputToUtcIso converts PKT input correctly to UTC ISO regardless of system timezone', () => {
  // 14:00 PKT (UTC+5) is 09:00 UTC
  const input = '2026-11-25T14:00'
  const expectedUtc = '2026-11-25T09:00:00.000Z'
  const actualUtc = pktLocalInputToUtcIso(input)
  assert.equal(actualUtc, expectedUtc)

  // Morning: 09:30 PKT is 04:30 UTC
  const input2 = '2026-12-01T09:30'
  const expectedUtc2 = '2026-12-01T04:30:00.000Z'
  assert.equal(pktLocalInputToUtcIso(input2), expectedUtc2)

  // Empty or invalid input
  assert.equal(pktLocalInputToUtcIso(''), '')
  assert.equal(pktLocalInputToUtcIso('invalid'), '')
})

test('dateTimeUtils - utcIsoToPktLocalInput converts UTC ISO to PKT input string', () => {
  const utcIso = '2026-11-25T09:00:00.000Z'
  const expectedLocal = '2026-11-25T14:00'
  assert.equal(utcIsoToPktLocalInput(utcIso), expectedLocal)

  const utcIso2 = '2026-12-01T04:30:00.000Z'
  const expectedLocal2 = '2026-12-01T09:30'
  assert.equal(utcIsoToPktLocalInput(utcIso2), expectedLocal2)

  assert.equal(utcIsoToPktLocalInput(''), '')
  assert.equal(utcIsoToPktLocalInput('invalid'), '')
})

test('dateTimeUtils - formatPKTDateTime formats in Asia/Karachi time with PKT suffix', () => {
  const utcIso = '2026-11-25T09:00:00.000Z'
  const formatted = formatPKTDateTime(utcIso)
  // Should contain "Nov 25, 2026" or "25 Nov 2026", "02:00 pm" or "02:00 PM", and end with "PKT"
  assert.match(formatted, /25.*Nov.*2026/i)
  assert.match(formatted, /02:00/i)
  assert.match(formatted, /PKT$/)
})

test('dateTimeUtils - formatPKTTime formats time-only in Asia/Karachi', () => {
  const utcIso = '2026-11-25T09:00:00.000Z'
  const formatted = formatPKTTime(utcIso)
  assert.match(formatted, /02:00/i)
  assert.match(formatted, /PKT$/)
})

test('dateTimeUtils - formatDuration calculates durations correctly', () => {
  const start = '2026-11-25T09:00:00.000Z'
  const end30m = '2026-11-25T09:30:00.000Z'
  assert.equal(formatDuration(start, end30m), '30 mins')

  const end2h = '2026-11-25T11:00:00.000Z'
  assert.equal(formatDuration(start, end2h), '2 hrs')

  const end2h15m = '2026-11-25T11:15:00.000Z'
  assert.equal(formatDuration(start, end2h15m), '2 hrs 15 mins')
})

test('dateTimeUtils - getWindowStatus exact boundary tests (past: now >= end; active: start <= now < end; upcoming: now < start)', () => {
  const startMs = 1765000000000 // T_start
  const endMs = startMs + 2 * 3600 * 1000 // T_end (+2 hrs)
  const startIso = new Date(startMs).toISOString()
  const endIso = new Date(endMs).toISOString()

  // 1. Well before start: upcoming
  assert.equal(getWindowStatus(startIso, endIso, startMs - 10000), 'upcoming')
  // 2. Exact 1ms before start: upcoming
  assert.equal(getWindowStatus(startIso, endIso, startMs - 1), 'upcoming')

  // 3. Exact start edge: active (start <= now < end)
  assert.equal(getWindowStatus(startIso, endIso, startMs), 'active')
  // 4. During window: active
  assert.equal(getWindowStatus(startIso, endIso, startMs + 3600 * 1000), 'active')
  // 5. Exact 1ms before end: active
  assert.equal(getWindowStatus(startIso, endIso, endMs - 1), 'active')

  // 6. Exact end edge: past (now >= end)
  assert.equal(getWindowStatus(startIso, endIso, endMs), 'past')
  // 7. After end: past
  assert.equal(getWindowStatus(startIso, endIso, endMs + 1), 'past')
  assert.equal(getWindowStatus(startIso, endIso, endMs + 3600 * 1000), 'past')
})

test('dateTimeUtils - isSamePKTDate correctly detects same vs different calendar days in Asia/Karachi', () => {
  // 5 Dec 2026, 09:00 PKT (04:00Z) and 5 Dec 2026, 12:00 PKT (07:00Z) -> Same day
  assert.equal(
    isSamePKTDate('2026-12-05T04:00:00.000Z', '2026-12-05T07:00:00.000Z'),
    true
  )

  // Overnight window: 5 Dec 2026, 23:00 PKT (18:00Z) to 6 Dec 2026, 02:00 PKT (21:00Z on 5 Dec in UTC!)
  // In UTC, both are 5 Dec! But in PKT, start is 5 Dec and end is 6 Dec!
  assert.equal(
    isSamePKTDate('2026-12-05T18:00:00.000Z', '2026-12-05T21:00:00.000Z'),
    false
  )

  // Multi-day window: 5 Dec 2026 to 7 Dec 2026
  assert.equal(
    isSamePKTDate('2026-12-05T04:00:00.000Z', '2026-12-07T04:00:00.000Z'),
    false
  )
})

test('dateTimeUtils - formatPKTEndDateTime formats time-only when same date, full date/time when cross-date', () => {
  // Same date: should display short time only
  const sameDateStart = '2026-12-05T04:00:00.000Z' // 09:00 PKT
  const sameDateEnd = '2026-12-05T07:00:00.000Z' // 12:00 PKT
  const sameFormatted = formatPKTEndDateTime(sameDateStart, sameDateEnd)
  assert.match(sameFormatted, /12:00/i)
  assert.match(sameFormatted, /PKT$/)
  assert.equal(sameFormatted.includes('Dec'), false)

  // Overnight cross-date: should display full date and time
  const overnightStart = '2026-12-05T18:00:00.000Z' // 23:00 PKT 5 Dec
  const overnightEnd = '2026-12-05T21:00:00.000Z' // 02:00 PKT 6 Dec
  const overnightFormatted = formatPKTEndDateTime(overnightStart, overnightEnd)
  assert.match(overnightFormatted, /6.*Dec.*2026/i)
  assert.match(overnightFormatted, /02:00/i)
  assert.match(overnightFormatted, /PKT$/)
})

test('dateTimeUtils - getDefaultNextHourPKT calculates fresh next hour without browser-local setters', () => {
  // Fixed reference: 2026-11-23 13:45:00 UTC = 2026-11-23 18:45 PKT
  const testNowMs = new Date('2026-11-23T13:45:00.000Z').getTime()
  const defaults = getDefaultNextHourPKT(testNowMs)

  // Next whole PKT hour should be 19:00 PKT, and end should be 21:00 PKT (+2h)
  assert.equal(defaults.startLocal, '2026-11-23T19:00')
  assert.equal(defaults.endLocal, '2026-11-23T21:00')

  // Rollover across midnight PKT: 2026-11-23 18:30:00 UTC = 2026-11-23 23:30 PKT
  const midnightNowMs = new Date('2026-11-23T18:30:00.000Z').getTime()
  const midnightDefaults = getDefaultNextHourPKT(midnightNowMs)

  // Next whole PKT hour should be 2026-11-24 00:00 PKT, and end 02:00 PKT
  assert.equal(midnightDefaults.startLocal, '2026-11-24T00:00')
  assert.equal(midnightDefaults.endLocal, '2026-11-24T02:00')
})

test('dateTimeUtils - Acceptance Check 1: America/New_York timezone independence', () => {
  const origTz = process.env.TZ
  try {
    process.env.TZ = 'America/New_York'

    const resolvedTz = Intl.DateTimeFormat().resolvedOptions().timeZone
    assert.equal(resolvedTz, 'America/New_York')

    // 5 Dec 2026, 09:00-12:00 Pakistan time
    const startInput = '2026-12-05T09:00'
    const endInput = '2026-12-05T12:00'

    // Verify stored UTC values are exactly 04:00:00Z and 07:00:00Z
    const storedStartUtc = pktLocalInputToUtcIso(startInput)
    const storedEndUtc = pktLocalInputToUtcIso(endInput)

    assert.equal(storedStartUtc, '2026-12-05T04:00:00.000Z')
    assert.equal(storedEndUtc, '2026-12-05T07:00:00.000Z')

    // Confirm UI display formatting remains strictly in PKT
    const displayedStart = formatPKTDateTime(storedStartUtc)
    const displayedEnd = formatPKTTime(storedEndUtc)

    assert.match(displayedStart, /5.*Dec.*2026/i)
    assert.match(displayedStart, /09:00/i)
    assert.match(displayedStart, /PKT$/)

    assert.match(displayedEnd, /12:00/i)
    assert.match(displayedEnd, /PKT$/)
  } finally {
    process.env.TZ = origTz
  }
})

test('dateTimeUtils - getDefaultBookingTimesPKT satisfies minimum 35m lead time and 15m rounding', () => {
  // Test at 14:10 PKT (09:10 UTC)
  const nowMs = new Date('2026-11-25T09:10:00.000Z').getTime()
  const defaults = getDefaultBookingTimesPKT(nowMs)

  // 14:10 + 45m = 14:55 PKT -> rounded to 15m mark = 15:00 PKT
  assert.equal(defaults.startLocal, '2026-11-25T15:00')
  // Default duration = 2 hours -> 17:00 PKT
  assert.equal(defaults.endLocal, '2026-11-25T17:00')

  // Lead time should be 50 minutes (>= 35 minutes)
  const startUtc = pktLocalInputToUtcIso(defaults.startLocal)
  const startMs = new Date(startUtc).getTime()
  const leadMinutes = (startMs - nowMs) / 60000
  assert.ok(leadMinutes >= 35, `Lead time ${leadMinutes} must be at least 35m`)
})

test('dateTimeUtils - computeSafeWindowStart correctly rounds non-zero seconds on window boundaries', () => {
  // Reference nowMs far before window
  const nowMs = new Date('2026-12-05T00:00:00.000Z').getTime()

  // Window with non-zero seconds on start (09:00:30 PKT = 04:00:30 UTC) and end (11:00:45 PKT = 06:00:45 UTC)
  const winStart = '2026-12-05T04:00:30.000Z'
  const winEnd = '2026-12-05T06:00:45.000Z'

  const safe = computeSafeWindowStart(winStart, winEnd, nowMs)
  assert.ok(safe !== null, 'Safe timeslot should be computed')

  // Start must round up to whole minute: 09:01 PKT (04:01 UTC)
  assert.equal(safe.startLocal, '2026-12-05T09:01')
  // End must round down to whole minute: 11:00 PKT (06:00 UTC)
  assert.equal(safe.endLocal, '2026-12-05T11:00')

  // Converted back to UTC, start must be strictly >= window start and end strictly <= window end
  const startUtc = pktLocalInputToUtcIso(safe.startLocal)
  const endUtc = pktLocalInputToUtcIso(safe.endLocal)
  assert.ok(new Date(startUtc).getTime() >= new Date(winStart).getTime(), 'Calculated start must be >= winStart')
  assert.ok(new Date(endUtc).getTime() <= new Date(winEnd).getTime(), 'Calculated end must be <= winEnd')
})

test('dateTimeUtils - computeSafeWindowStart returns null when seconds rounding reduces duration below 30 minutes', () => {
  const nowMs = new Date('2026-12-05T00:00:00.000Z').getTime()

  // Exact 30-minute window with seconds offset: 09:00:30 PKT to 09:30:30 PKT
  // Start ceiling rounds up to 09:01:00 PKT
  // End floor rounds down to 09:30:00 PKT
  // Available duration is 29 minutes (< 30 minutes) -> must return null
  const winStart = '2026-12-05T04:00:30.000Z'
  const winEnd = '2026-12-05T04:30:30.000Z'

  const safe = computeSafeWindowStart(winStart, winEnd, nowMs)
  assert.equal(safe, null, 'Should return null when remaining duration is under 30 minutes after rounding')
})


