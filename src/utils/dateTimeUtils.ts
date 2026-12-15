/**
 * Timezone and Date-time utilities for ChargeNear Pakistan.
 *
 * All user-facing schedules, availability windows, and bookings in ChargeNear Pakistan
 * operate strictly in Pakistan Standard Time (PKT, Asia/Karachi, UTC+05:00).
 *
 * These utilities ensure that converting between UI input strings and UTC ISO strings
 * is 100% deterministic and independent of the user's browser/system timezone.
 */

export const PKT_TIMEZONE = 'Asia/Karachi'
export const PKT_OFFSET_STR = '+05:00'
export const PKT_OFFSET_HOURS = 5

/**
 * Formats a UTC ISO string (or Date object) into a human-readable Pakistan Time string.
 * Example output: "25 Nov 2026, 02:00 PM PKT"
 */
export function formatPKTDateTime(isoOrDate: string | Date): string {
  const d = typeof isoOrDate === 'string' ? new Date(isoOrDate) : isoOrDate
  if (isNaN(d.getTime())) return 'Invalid date'

  const formatted = new Intl.DateTimeFormat('en-PK', {
    timeZone: PKT_TIMEZONE,
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  }).format(d)

  return `${formatted} PKT`
}

/**
 * Formats a UTC ISO string (or Date object) into short time only in Pakistan Time.
 * Example output: "02:00 PM PKT"
 */
export function formatPKTTime(isoOrDate: string | Date): string {
  const d = typeof isoOrDate === 'string' ? new Date(isoOrDate) : isoOrDate
  if (isNaN(d.getTime())) return 'Invalid time'

  const formatted = new Intl.DateTimeFormat('en-PK', {
    timeZone: PKT_TIMEZONE,
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  }).format(d)

  return `${formatted} PKT`
}

/**
 * Converts a datetime-local input string (YYYY-MM-DDTHH:mm) interpreted strictly as
 * Pakistan Time (UTC+05:00) into a UTC ISO 8601 string.
 *
 * Does NOT depend on the browser's local timezone.
 *
 * Example:
 * Input: "2026-11-25T14:00" (2:00 PM PKT)
 * Output: "2026-11-25T09:00:00.000Z" (9:00 AM UTC)
 */
export function pktLocalInputToUtcIso(localVal: string): string {
  if (!localVal || typeof localVal !== 'string') return ''
  const trimmed = localVal.trim()
  if (!trimmed) return ''

  // Format must be YYYY-MM-DDTHH:mm or YYYY-MM-DDTHH:mm:ss
  const normalized = trimmed.length === 16 ? `${trimmed}:00` : trimmed
  const isoWithPktOffset = `${normalized}${PKT_OFFSET_STR}`

  const date = new Date(isoWithPktOffset)
  if (isNaN(date.getTime())) return ''
  return date.toISOString()
}

/**
 * Converts a UTC ISO string (e.g. from the database) into a string suitable for an HTML
 * datetime-local input (YYYY-MM-DDTHH:mm), represented in Pakistan Time (Asia/Karachi).
 *
 * Does NOT depend on the browser's local timezone.
 */
export function utcIsoToPktLocalInput(utcIso: string): string {
  if (!utcIso) return ''
  const d = new Date(utcIso)
  if (isNaN(d.getTime())) return ''

  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: PKT_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(d)

  const get = (type: string) => parts.find((p) => p.type === type)?.value || '00'
  return `${get('year')}-${get('month')}-${get('day')}T${get('hour')}:${get('minute')}`
}

/**
 * Returns current date and time in Pakistan Time as a datetime-local input string (YYYY-MM-DDTHH:mm).
 */
export function nowInPKT(): string {
  return utcIsoToPktLocalInput(new Date().toISOString())
}

/**
 * Calculates duration between two ISO timestamps in hours and minutes.
 * Example: "2 hrs 30 mins", "45 mins"
 */
export function formatDuration(startIso: string, endIso: string): string {
  const start = new Date(startIso).getTime()
  const end = new Date(endIso).getTime()
  if (isNaN(start) || isNaN(end) || end <= start) return '0 mins'

  const totalMinutes = Math.round((end - start) / 60000)
  const hours = Math.floor(totalMinutes / 60)
  const minutes = totalMinutes % 60

  if (hours === 0) return `${minutes} mins`
  if (minutes === 0) return `${hours} hr${hours > 1 ? 's' : ''}`
  return `${hours} hr${hours > 1 ? 's' : ''} ${minutes} mins`
}

/**
 * Checks whether two ISO timestamps or Date objects fall on the exact same calendar date
 * in Pakistan Time (Asia/Karachi).
 */
export function isSamePKTDate(isoA: string | Date, isoB: string | Date): boolean {
  const dA = typeof isoA === 'string' ? new Date(isoA) : isoA
  const dB = typeof isoB === 'string' ? new Date(isoB) : isoB
  if (isNaN(dA.getTime()) || isNaN(dB.getTime())) return false

  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: PKT_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  })

  return formatter.format(dA) === formatter.format(dB)
}

/**
 * Formats the end date/time of an availability window.
 * If the end date falls on the same Pakistan calendar day as the start date, returns short time (e.g. "12:00 PM PKT").
 * If the end date is on a different Pakistan calendar day (e.g. overnight or multi-day), returns full date/time (e.g. "6 Dec 2026, 02:00 AM PKT").
 */
export function formatPKTEndDateTime(startIsoOrDate: string | Date, endIsoOrDate: string | Date): string {
  if (isSamePKTDate(startIsoOrDate, endIsoOrDate)) {
    return formatPKTTime(endIsoOrDate)
  }
  return formatPKTDateTime(endIsoOrDate)
}

/**
 * Calculates default next-hour start and end local strings for Pakistan Time inputs.
 * Uses explicit PKT/UTC arithmetic and does NOT use browser-local Date setters.
 *
 * Example:
 * If current PKT time is 2026-11-23 18:35,
 * Next whole PKT hour start is 2026-11-23 19:00.
 * Default end (+2 hrs) is 2026-11-23 21:00.
 */
export function getDefaultNextHourPKT(nowMs: number = Date.now()): {
  startLocal: string
  endLocal: string
} {
  const PKT_OFFSET_MS = PKT_OFFSET_HOURS * 60 * 60 * 1000
  const pktMs = nowMs + PKT_OFFSET_MS
  const pktDate = new Date(pktMs)

  const nextHourPktMs = Date.UTC(
    pktDate.getUTCFullYear(),
    pktDate.getUTCMonth(),
    pktDate.getUTCDate(),
    pktDate.getUTCHours() + 1,
    0,
    0,
    0,
  )

  const startUtcMs = nextHourPktMs - PKT_OFFSET_MS
  const endUtcMs = startUtcMs + 2 * 60 * 60 * 1000

  return {
    startLocal: utcIsoToPktLocalInput(new Date(startUtcMs).toISOString()),
    endLocal: utcIsoToPktLocalInput(new Date(endUtcMs).toISOString()),
  }
}

/**
 * Calculates default start and end local strings for Pakistan Time booking requests.
 * Ensures the start time is at least 45 minutes in the future (safely satisfying the 35-minute lead time)
 * rounded up to the nearest 15-minute boundary in Pakistan Time, with a default 2-hour duration.
 *
 * Uses explicit PKT/UTC arithmetic and does NOT use browser-local Date setters.
 */
export function getDefaultBookingTimesPKT(nowMs: number = Date.now()): {
  startLocal: string
  endLocal: string
} {
  const PKT_OFFSET_MS = PKT_OFFSET_HOURS * 60 * 60 * 1000
  // Require at least 45 minutes lead time for default selection
  const targetMs = nowMs + 45 * 60 * 1000
  const pktMs = targetMs + PKT_OFFSET_MS
  const pktDate = new Date(pktMs)

  const currentMinutes = pktDate.getUTCMinutes()
  const remainder = currentMinutes % 15
  const minutesToAdd = remainder === 0 ? 0 : 15 - remainder

  const roundedPktMs = Date.UTC(
    pktDate.getUTCFullYear(),
    pktDate.getUTCMonth(),
    pktDate.getUTCDate(),
    pktDate.getUTCHours(),
    currentMinutes + minutesToAdd,
    0,
    0,
  )

  const startUtcMs = roundedPktMs - PKT_OFFSET_MS
  const endUtcMs = startUtcMs + 2 * 60 * 60 * 1000 // 2-hour default duration

  return {
    startLocal: utcIsoToPktLocalInput(new Date(startUtcMs).toISOString()),
    endLocal: utcIsoToPktLocalInput(new Date(endUtcMs).toISOString()),
  }
}


/**
 * Evaluates whether an availability window is past, currently active, or upcoming.
 *
 * Invariants:
 * - past: now >= end
 * - active: start <= now < end
 * - upcoming: otherwise (now < start)
 */
export function getWindowStatus(
  startIso: string,
  endIso: string,
  nowMs: number = Date.now(),
): 'past' | 'active' | 'upcoming' {
  const start = new Date(startIso).getTime()
  const end = new Date(endIso).getTime()

  if (nowMs >= end) return 'past'
  if (start <= nowMs && nowMs < end) return 'active'
  return 'upcoming'
}
