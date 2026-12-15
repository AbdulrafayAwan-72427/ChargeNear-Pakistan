// ── Phase 3 Step 4: Driver booking card ─────────────────────────────────────
//
// One booking on the driver's My Bookings page: charger summary, PKT
// schedule, price snapshot, status, and the actions the backend will
// accept right now (see utils/driverBookingActions.ts). Confirmations and
// reason prompts expand inline in the card. All mutations go through the
// page's version-checked RPC handlers; errors are shown inline.

import { useState } from 'react'
import type { Booking } from '../../types/charger'
import { getBookingStateConfig } from '../../utils/bookingUtils'
import {
  getDriverBookingActions,
  isValidMandatoryReason,
} from '../../utils/driverBookingActions'
import {
  formatDuration,
  formatPKTDateTime,
  formatPKTEndDateTime,
} from '../../utils/dateTimeUtils'

/** Public charger details for display (from the public_chargers view). */
export interface BookingChargerSummary {
  id: string
  name: string
  area: string
  city: string
  connector: string
  power_kw: number
}

/** Exact location returned by get_booking_location (driver, confirmed only). */
export interface BookingLocation {
  exact_lat: number
  exact_lng: number
  exact_address: string
  public_access_instructions: string
  disclosure_valid_until: string
}

export type DriverBookingAction = 'cancel' | 'check_in' | 'complete' | 'abort'

interface BookingCardProps {
  booking: Booking
  charger: BookingChargerSummary | null
  nowMs: number
  /** Runs the RPC for an action; throws an Error with a driver-facing message. */
  onAction: (action: DriverBookingAction, reason?: string) => Promise<void>
  /** Calls get_booking_location; throws an Error with a driver-facing message. */
  onRevealLocation: () => Promise<BookingLocation>
}

type ConfirmPanel = 'cancel' | 'check_in' | 'complete' | 'abort' | null

export default function BookingCard({
  booking,
  charger,
  nowMs,
  onAction,
  onRevealLocation,
}: BookingCardProps) {
  const [panel, setPanel] = useState<ConfirmPanel>(null)
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [revealing, setRevealing] = useState(false)
  const [location, setLocation] = useState<BookingLocation | null>(null)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)

  const stateConfig = getBookingStateConfig(booking.state)
  const actions = getDriverBookingActions(booking, nowMs)
  const chargerName = charger?.name ?? 'Community charger'
  const chargerPlace = charger
    ? `${charger.area}, ${charger.city} · ${charger.connector} · ${charger.power_kw} kW`
    : 'Charger details unavailable (listing may have been withdrawn)'

  function openPanel(next: ConfirmPanel) {
    setPanel(next)
    setReason('')
    setErrorMsg(null)
  }

  async function runAction(action: DriverBookingAction, withReason: boolean) {
    if (busy) return
    if (action === 'abort' && !isValidMandatoryReason(reason)) {
      setErrorMsg('Please give a reason of at least 10 characters.')
      return
    }
    setBusy(true)
    setErrorMsg(null)
    try {
      await onAction(action, withReason ? reason.trim() || undefined : undefined)
      setPanel(null)
      setReason('')
    } catch (err: unknown) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Something went wrong. Please try again.',
      )
    } finally {
      setBusy(false)
    }
  }

  async function revealLocation() {
    if (revealing) return
    setRevealing(true)
    setErrorMsg(null)
    try {
      setLocation(await onRevealLocation())
    } catch (err: unknown) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Could not load the exact location.',
      )
    } finally {
      setRevealing(false)
    }
  }

  const actionButtonClass =
    'text-sm font-bold px-3 py-2 rounded-lg transition-colors disabled:opacity-50 disabled:cursor-not-allowed'
  const primaryButtonClass = `${actionButtonClass} text-white bg-green-700 hover:bg-green-800`
  const secondaryButtonClass = `${actionButtonClass} text-green-700 border border-green-700 hover:bg-green-50`
  const dangerButtonClass = `${actionButtonClass} text-red-600 border border-red-300 hover:bg-red-50`

  return (
    <article className="bg-white border border-gray-200 rounded-xl shadow-xs p-4 md:p-5">
      {/* Header: charger + status */}
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="font-bold text-gray-900 break-words">{chargerName}</h3>
          <p className="text-sm text-gray-500 break-words">{chargerPlace}</p>
        </div>
        <span
          className={`text-xs font-bold px-2 py-1 rounded-full shrink-0 ${stateConfig.badgeClass}`}
        >
          {stateConfig.icon} {stateConfig.title}
        </span>
      </div>

      {/* Schedule + price snapshot */}
      <dl className="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-1 text-sm">
        <div>
          <dt className="text-gray-500">Session</dt>
          <dd className="font-medium text-gray-800">
            {formatPKTDateTime(booking.start_time)} →{' '}
            {formatPKTEndDateTime(booking.start_time, booking.end_time)}
          </dd>
        </div>
        <div>
          <dt className="text-gray-500">Duration</dt>
          <dd className="font-medium text-gray-800">
            {formatDuration(booking.start_time, booking.end_time)}
          </dd>
        </div>
        <div>
          <dt className="text-gray-500">Rate</dt>
          <dd className="font-medium text-gray-800">
            {booking.pricing_currency} {booking.pricing_rate} per{' '}
            {booking.pricing_unit}
            {booking.session_fee ? ` · Session fee: ${booking.session_fee}` : ''}
            {booking.parking_fee ? ` · Parking: ${booking.parking_fee}` : ''}
          </dd>
        </div>
        <div>
          <dt className="text-gray-500">Estimated total</dt>
          <dd className="font-medium text-gray-800">
            {booking.estimated_total !== null &&
            booking.estimated_total !== undefined
              ? `${booking.pricing_currency} ${Number(booking.estimated_total).toFixed(2)}`
              : 'Total unavailable'}
          </dd>
        </div>
      </dl>

      {booking.state === 'requested' && (
        <p className="mt-2 text-sm text-amber-800">
          Waiting for the host to respond
          {booking.expires_at
            ? ` — this request expires ${formatPKTDateTime(booking.expires_at)}`
            : ''}
          .
        </p>
      )}

      {booking.cancellation_reason && (
        <p className="mt-2 text-sm text-gray-600">
          <span className="font-medium">Reason:</span> {booking.cancellation_reason}
        </p>
      )}

      {/* Exact location (confirmed bookings only) */}
      {location ? (
        <div className="mt-3 bg-green-50 border border-green-200 rounded-lg p-3 text-sm">
          <p className="font-bold text-green-900">Exact location</p>
          <p className="text-gray-800 break-words">{location.exact_address}</p>
          {location.public_access_instructions && (
            <p className="text-gray-700 mt-1 break-words">
              {location.public_access_instructions}
            </p>
          )}
          <p className="mt-2 flex flex-wrap gap-x-4 gap-y-1">
            <a
              className="font-bold text-green-700 hover:text-green-800 underline"
              href={`https://www.google.com/maps/dir/?api=1&destination=${location.exact_lat},${location.exact_lng}`}
              target="_blank"
              rel="noreferrer"
            >
              Get directions
            </a>
            <span className="text-gray-500">
              Visible until {formatPKTDateTime(location.disclosure_valid_until)}
            </span>
          </p>
        </div>
      ) : actions.canRevealLocation ? (
        <div className="mt-3">
          <button
            type="button"
            className={secondaryButtonClass}
            onClick={() => void revealLocation()}
            disabled={revealing}
          >
            {revealing ? 'Loading location…' : '📍 Show exact location'}
          </button>
        </div>
      ) : actions.locationHint ? (
        <p className="mt-3 text-sm text-gray-500">📍 {actions.locationHint}</p>
      ) : null}

      {/* Hints for actions that are not open yet */}
      {actions.checkInHint && booking.state === 'accepted' && (
        <p className="mt-2 text-sm text-gray-500">{actions.checkInHint}</p>
      )}
      {actions.completeHint && booking.state === 'checked_in' && (
        <p className="mt-2 text-sm text-gray-500">{actions.completeHint}</p>
      )}

      {errorMsg && (
        <p
          role="alert"
          className="mt-3 text-sm font-medium text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2"
        >
          {errorMsg}
        </p>
      )}

      {/* Action buttons */}
      {(actions.canCancel ||
        actions.canCheckIn ||
        actions.canComplete ||
        actions.canAbort) &&
        panel === null && (
          <div className="mt-4 flex flex-wrap gap-2">
            {actions.canCheckIn && (
              <button
                type="button"
                className={primaryButtonClass}
                onClick={() => openPanel('check_in')}
              >
                ⚡ Check in
              </button>
            )}
            {actions.canComplete && (
              <button
                type="button"
                className={primaryButtonClass}
                onClick={() => openPanel('complete')}
              >
                🏁 Complete session
              </button>
            )}
            {actions.canCancel && (
              <button
                type="button"
                className={dangerButtonClass}
                onClick={() => openPanel('cancel')}
              >
                Cancel booking
              </button>
            )}
            {actions.canAbort && (
              <button
                type="button"
                className={dangerButtonClass}
                onClick={() => openPanel('abort')}
              >
                End session early
              </button>
            )}
          </div>
        )}

      {/* Inline confirmation panels */}
      {panel !== null && (
        <div className="mt-4 border border-gray-200 rounded-lg p-3 bg-gray-50">
          {panel === 'check_in' && (
            <>
              <p className="text-sm font-medium text-gray-800">
                Check in now? This tells the host your charging session has
                started.
              </p>
              <div className="mt-3 flex flex-wrap gap-2">
                <button
                  type="button"
                  className={primaryButtonClass}
                  disabled={busy}
                  onClick={() => void runAction('check_in', false)}
                >
                  {busy ? 'Checking in…' : 'Yes, check in'}
                </button>
                <button
                  type="button"
                  className={secondaryButtonClass}
                  disabled={busy}
                  onClick={() => openPanel(null)}
                >
                  Not yet
                </button>
              </div>
            </>
          )}

          {panel === 'complete' && (
            <>
              <p className="text-sm font-medium text-gray-800">
                Mark this session as completed? Only do this once you have
                finished charging.
              </p>
              <div className="mt-3 flex flex-wrap gap-2">
                <button
                  type="button"
                  className={primaryButtonClass}
                  disabled={busy}
                  onClick={() => void runAction('complete', false)}
                >
                  {busy ? 'Completing…' : 'Yes, completed'}
                </button>
                <button
                  type="button"
                  className={secondaryButtonClass}
                  disabled={busy}
                  onClick={() => openPanel(null)}
                >
                  Not yet
                </button>
              </div>
            </>
          )}

          {panel === 'cancel' && (
            <>
              <p className="text-sm font-medium text-gray-800">
                Cancel this booking?
                {actions.isLateCancellation && (
                  <span className="block mt-1 font-bold text-red-700">
                    ⚠️ This is within 2 hours of the session start, so it will
                    be recorded as a late cancellation.
                  </span>
                )}
              </p>
              <label className="block mt-3 text-sm text-gray-600">
                Reason (optional)
                <textarea
                  className="mt-1 w-full border border-gray-300 rounded-lg px-3 py-2 text-sm bg-white"
                  rows={2}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder="e.g. My plans changed"
                />
              </label>
              <div className="mt-3 flex flex-wrap gap-2">
                <button
                  type="button"
                  className={`${actionButtonClass} text-white bg-red-600 hover:bg-red-700`}
                  disabled={busy}
                  onClick={() => void runAction('cancel', true)}
                >
                  {busy ? 'Cancelling…' : 'Yes, cancel booking'}
                </button>
                <button
                  type="button"
                  className={secondaryButtonClass}
                  disabled={busy}
                  onClick={() => openPanel(null)}
                >
                  Keep booking
                </button>
              </div>
            </>
          )}

          {panel === 'abort' && (
            <>
              <p className="text-sm font-medium text-gray-800">
                End this session early? The host will see your reason.
              </p>
              <label className="block mt-3 text-sm text-gray-600">
                Reason (at least 10 characters)
                <textarea
                  className="mt-1 w-full border border-gray-300 rounded-lg px-3 py-2 text-sm bg-white"
                  rows={2}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder="e.g. Charger stopped working mid-session"
                />
              </label>
              <div className="mt-3 flex flex-wrap gap-2">
                <button
                  type="button"
                  className={`${actionButtonClass} text-white bg-red-600 hover:bg-red-700`}
                  disabled={busy || !isValidMandatoryReason(reason)}
                  onClick={() => void runAction('abort', true)}
                >
                  {busy ? 'Ending…' : 'Yes, end session'}
                </button>
                <button
                  type="button"
                  className={secondaryButtonClass}
                  disabled={busy}
                  onClick={() => openPanel(null)}
                >
                  Keep charging
                </button>
              </div>
            </>
          )}
        </div>
      )}
    </article>
  )
}
