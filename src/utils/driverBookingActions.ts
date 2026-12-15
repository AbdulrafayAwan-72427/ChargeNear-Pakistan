// ── Phase 3 Step 4: Driver booking action rules ─────────────────────────────
//
// Pure helpers for the driver "My Bookings" page. They mirror the
// server-authoritative rules in
// supabase/migrations/20261118_phase3_bookings.sql so the UI only offers
// actions the backend will accept, and explains the ones it will not.
// The backend remains the final authority: every action still goes through
// its version-checked RPC, and RPC errors are shown to the driver as-is.

import type { Booking, BookingState } from '../types/charger'

export type DriverBookingGroup = 'upcoming' | 'active' | 'past'

/** Which tab a booking belongs to on the My Bookings page. */
export function getDriverBookingGroup(state: BookingState): DriverBookingGroup {
  switch (state) {
    case 'requested':
    case 'accepted':
      return 'upcoming'
    case 'checked_in':
      return 'active'
    default:
      // declined, cancelled_*, expired, completed, ended_unconfirmed
      return 'past'
  }
}

export interface DriverBookingActions {
  /** cancel_booking will accept this booking right now. */
  canCancel: boolean
  /** Cancelling now would be recorded as a late cancellation (<2h to start). */
  isLateCancellation: boolean
  /** check_in_booking will accept this booking right now. */
  canCheckIn: boolean
  /** Why check-in is not available yet (null when it is, or not applicable). */
  checkInHint: string | null
  /** complete_booking will accept this booking right now. */
  canComplete: boolean
  /** Why completion is not available yet (null when it is, or not applicable). */
  completeHint: string | null
  /** abort_booking_after_checkin will accept this booking (reason still required). */
  canAbort: boolean
  /** get_booking_location will reveal the exact location right now. */
  canRevealLocation: boolean
  /** Why the exact location is hidden (null when revealable). */
  locationHint: string | null
}

const TWO_HOURS_MS = 2 * 60 * 60 * 1000
const FIFTEEN_MINUTES_MS = 15 * 60 * 1000

/**
 * Computes which driver actions are available for a booking at `nowMs`.
 * Mirrors cancel_booking, check_in_booking, complete_booking,
 * abort_booking_after_checkin and get_booking_location exactly.
 */
export function getDriverBookingActions(
  booking: Pick<Booking, 'state' | 'start_time' | 'end_time'>,
  nowMs: number,
): DriverBookingActions {
  const startMs = new Date(booking.start_time).getTime()
  const endMs = new Date(booking.end_time).getTime()
  const timesValid = !Number.isNaN(startMs) && !Number.isNaN(endMs)

  const actions: DriverBookingActions = {
    canCancel: false,
    isLateCancellation: false,
    canCheckIn: false,
    checkInHint: null,
    canComplete: false,
    completeHint: null,
    canAbort: false,
    canRevealLocation: false,
    locationHint: null,
  }

  if (!timesValid) {
    actions.locationHint = 'Exact location is unavailable for this booking.'
    return actions
  }

  // ── Cancel (cancel_booking, driver flow) ────────────────────────────────
  // requested: always cancellable. accepted: only before start; within
  // 2 hours of start it is recorded as a late cancellation. The backend
  // treats cancelling exactly 2 hours before start as NOT late
  // (now <= start - 2h), so late means strictly inside that window.
  if (booking.state === 'requested') {
    actions.canCancel = true
  } else if (booking.state === 'accepted' && nowMs < startMs) {
    actions.canCancel = true
    actions.isLateCancellation = nowMs > startMs - TWO_HOURS_MS
  }

  // ── Check in (check_in_booking) ─────────────────────────────────────────
  // Only accepted bookings, inside [start_time, end_time). At/after
  // end_time the backend persists ended_unconfirmed instead, so the UI
  // must not offer check-in then.
  if (booking.state === 'accepted') {
    if (nowMs < startMs) {
      actions.checkInHint = 'Check-in opens at your session start time.'
    } else if (nowMs >= endMs) {
      actions.checkInHint = 'This session time has passed without check-in.'
    } else {
      actions.canCheckIn = true
    }
  }

  // ── Complete / abort (complete_booking, abort_booking_after_checkin) ───
  if (booking.state === 'checked_in') {
    if (nowMs < startMs + FIFTEEN_MINUTES_MS) {
      actions.completeHint =
        'Completion can be confirmed 15 minutes after the session start.'
    } else {
      actions.canComplete = true
    }
    actions.canAbort = true
  }

  // ── Exact location (get_booking_location) ───────────────────────────────
  // Driver only, accepted/checked_in only, until end_time + 2 hours.
  // private_access_instructions (gate codes/PINs) are never returned.
  if (booking.state === 'accepted' || booking.state === 'checked_in') {
    if (nowMs <= endMs + TWO_HOURS_MS) {
      actions.canRevealLocation = true
    } else {
      actions.locationHint =
        'Exact location access ended 2 hours after your session.'
    }
  } else if (booking.state === 'requested') {
    actions.locationHint =
      'Exact location is revealed after the host accepts your request.'
  }

  return actions
}

/**
 * Validates a mandatory reason the way the backend does
 * (trimmed length of at least 10 characters).
 */
export function isValidMandatoryReason(reason: string): boolean {
  return reason.trim().length >= 10
}
