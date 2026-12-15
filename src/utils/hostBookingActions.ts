// ── Phase 3 Step 5: Host booking action rules ───────────────────────────────
//
// Pure helpers for host session controls in HostBookingsModal. They mirror
// the server-authoritative rules in
// supabase/migrations/20261118_phase3_bookings.sql so the UI only offers
// actions the backend will accept for the host, and explains the rest.
// The backend remains the final authority: every action still goes through
// its version-checked RPC, and RPC errors are shown to the host as-is.

import type { Booking } from '../types/charger'

export interface HostBookingActions {
  /** cancel_booking (host flow) will accept this booking right now. */
  canCancel: boolean
  /** Why host cancellation is unavailable (null when it is, or not applicable). */
  cancelHint: string | null
  /** complete_booking will accept this booking right now. */
  canComplete: boolean
  /** Why completion is unavailable yet (null when it is, or not applicable). */
  completeHint: string | null
  /** abort_booking_after_checkin will accept this booking (reason required). */
  canAbort: boolean
}

const FIFTEEN_MINUTES_MS = 15 * 60 * 1000

/**
 * Computes which host actions are available for a booking at `nowMs`.
 * Mirrors cancel_booking (host flow), complete_booking and
 * abort_booking_after_checkin exactly. Host cancellation and abort both
 * require a reason of at least 10 trimmed characters (backend rule,
 * enforced in the UI via isValidMandatoryReason).
 */
export function getHostBookingActions(
  booking: Pick<Booking, 'state' | 'start_time' | 'end_time'>,
  nowMs: number,
): HostBookingActions {
  const startMs = new Date(booking.start_time).getTime()
  const endMs = new Date(booking.end_time).getTime()

  const actions: HostBookingActions = {
    canCancel: false,
    cancelHint: null,
    canComplete: false,
    completeHint: null,
    canAbort: false,
  }

  if (Number.isNaN(startMs) || Number.isNaN(endMs)) {
    return actions
  }

  // ── Host cancel (cancel_booking, host flow) ─────────────────────────────
  // Only accepted bookings, only before the session start. Requested
  // bookings are declined instead (respond_to_booking), never cancelled.
  if (booking.state === 'accepted') {
    if (nowMs < startMs) {
      actions.canCancel = true
    } else if (nowMs < endMs) {
      actions.cancelHint =
        'Session time has started — if the driver has not arrived, ' +
        'it will end unconfirmed. Cancellation is only possible before start.'
    } else {
      actions.cancelHint = 'This session time has passed without check-in.'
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

  return actions
}
