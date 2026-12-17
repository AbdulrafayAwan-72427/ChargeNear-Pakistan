// Phase 3 Step 4: Driver booking card 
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
  formatPKTTime,
  PKT_TIMEZONE,
} from '../../utils/dateTimeUtils'
import { IconAlert, IconBolt, IconCheck, IconClock, IconPin } from '../ui/icons'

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

  // Date block parts, always in PKT regardless of the viewer's timezone.
  const startParts = new Intl.DateTimeFormat('en-PK', {
    timeZone: PKT_TIMEZONE,
    month: 'short',
    day: 'numeric',
    weekday: 'short',
  }).formatToParts(new Date(booking.start_time))
  const part = (type: string) =>
    startParts.find((p) => p.type === type)?.value ?? ''

  return (
    <article className="cn-card">
      <div className="flex gap-4 sm:gap-5">
        {/* Date block */}
        <div className="w-[72px] shrink-0 self-start rounded-xl border border-slate-200 bg-slate-50 px-2 py-3 text-center">
          <div className="cn-kpi-label">{part('month')}</div>
          <div className="cn-num text-[28px] font-bold leading-tight text-slate-900">
            {part('day')}
          </div>
          <div className="text-xs font-medium text-slate-600">{part('weekday')}</div>
          <div className="cn-num mt-1 text-xs font-semibold text-slate-700">
            {formatPKTTime(booking.start_time).replace(' PKT', '')}
          </div>
          <div className="text-xs font-medium text-slate-500">PKT</div>
        </div>

        <div className="min-w-0 flex-1">
          {/* Header: charger + status */}
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0">
              <h3 className="text-[15px] font-semibold text-slate-900 break-words">{chargerName}</h3>
              <p className="text-sm text-slate-600 break-words">{chargerPlace}</p>
            </div>
            <span className={`${stateConfig.badgeClass} shrink-0`}>
              {stateConfig.title}
            </span>
          </div>

          {/* Schedule + price snapshot */}
          <dl className="mt-4 grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-x-6 gap-y-3 border-t border-slate-100 pt-4">
            <div>
              <dt className="cn-kpi-label">Session</dt>
              <dd className="cn-num mt-0.5 text-sm font-semibold text-slate-900">
                {formatPKTDateTime(booking.start_time)} –{' '}
                {formatPKTEndDateTime(booking.start_time, booking.end_time)}
              </dd>
            </div>
            <div>
              <dt className="cn-kpi-label">Duration</dt>
              <dd className="cn-num mt-0.5 text-sm font-semibold text-slate-900">
                {formatDuration(booking.start_time, booking.end_time)}
              </dd>
            </div>
            <div>
              <dt className="cn-kpi-label">Rate</dt>
              <dd className="cn-num mt-0.5 text-sm font-semibold text-slate-900">
                {booking.pricing_currency} {booking.pricing_rate} per{' '}
                {booking.pricing_unit}
                {booking.session_fee ? ` · Session fee: ${booking.session_fee}` : ''}
                {booking.parking_fee ? ` · Parking: ${booking.parking_fee}` : ''}
              </dd>
            </div>
            <div>
              <dt className="cn-kpi-label">Estimated total</dt>
              <dd className="cn-num mt-0.5 text-sm font-semibold text-slate-900">
                {booking.estimated_total !== null &&
                booking.estimated_total !== undefined
                  ? `${booking.pricing_currency} ${Number(booking.estimated_total).toFixed(2)}`
                  : 'Total unavailable'}
              </dd>
            </div>
          </dl>

          {booking.state === 'requested' && (
            <p className="mt-3 flex items-start gap-2 text-sm font-medium text-amber-900 bg-amber-50 border border-amber-200 rounded-xl px-3.5 py-2.5">
              <IconClock className="w-4 h-4 mt-0.5 shrink-0" />
              <span>
                Waiting for the host to respond
                {booking.expires_at
                  ? ` — this request expires ${formatPKTDateTime(booking.expires_at)}`
                  : ''}
                .
              </span>
            </p>
          )}

          {booking.cancellation_reason && (
            <p className="mt-3 text-sm text-slate-700">
              <span className="font-semibold">Reason:</span> {booking.cancellation_reason}
            </p>
          )}

          {/* Exact location (confirmed bookings only) */}
          {location ? (
            <div className="mt-4 rounded-xl border border-green-200 bg-green-50 p-4 text-sm">
              <p className="flex items-center gap-2 font-bold text-green-950">
                <IconPin className="w-4 h-4 text-green-700" />
                Exact location
              </p>
              <p className="mt-1 text-slate-800 break-words">{location.exact_address}</p>
              {location.public_access_instructions && (
                <p className="mt-1 text-slate-700 break-words">
                  {location.public_access_instructions}
                </p>
              )}
              <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2">
                <a
                  className="cn-btn cn-btn-sm"
                  href={`https://www.google.com/maps/dir/?api=1&destination=${location.exact_lat},${location.exact_lng}`}
                  target="_blank"
                  rel="noreferrer"
                >
                  <IconPin className="w-4 h-4" />
                  Get directions
                </a>
                <span className="cn-num text-[13px] text-slate-600">
                  Visible until {formatPKTDateTime(location.disclosure_valid_until)}
                </span>
              </div>
            </div>
          ) : actions.canRevealLocation ? (
            <div className="mt-4">
              <button
                type="button"
                className="cn-btn-secondary"
                onClick={() => void revealLocation()}
                disabled={revealing}
              >
                <IconPin className="w-4 h-4" />
                {revealing ? 'Loading location…' : 'Show exact location'}
              </button>
            </div>
          ) : actions.locationHint ? (
            <p className="mt-4 flex items-start gap-2 text-sm text-slate-600">
              <IconPin className="w-4 h-4 mt-0.5 shrink-0" />
              <span>{actions.locationHint}</span>
            </p>
          ) : null}

          {/* Hints for actions that are not open yet */}
          {actions.checkInHint && booking.state === 'accepted' && (
            <p className="mt-3 flex items-start gap-2 text-sm text-slate-600">
              <IconClock className="w-4 h-4 mt-0.5 shrink-0" />
              <span>{actions.checkInHint}</span>
            </p>
          )}
          {actions.completeHint && booking.state === 'checked_in' && (
            <p className="mt-3 flex items-start gap-2 text-sm text-slate-600">
              <IconClock className="w-4 h-4 mt-0.5 shrink-0" />
              <span>{actions.completeHint}</span>
            </p>
          )}

          {errorMsg && (
            <p
              role="alert"
              className="mt-3 text-sm font-medium text-red-800 bg-red-50 border border-red-200 rounded-xl px-3.5 py-2.5"
            >
              {errorMsg}
            </p>
          )}

          {/* Action buttons: primary CTA first, destructive secondary */}
          {(actions.canCancel ||
            actions.canCheckIn ||
            actions.canComplete ||
            actions.canAbort) &&
            panel === null && (
              <div className="mt-4 flex flex-wrap gap-2 border-t border-slate-100 pt-4">
                {actions.canCheckIn && (
                  <button
                    type="button"
                    className="cn-btn"
                    onClick={() => openPanel('check_in')}
                  >
                    <IconBolt className="w-4 h-4" />
                    Check in
                  </button>
                )}
                {actions.canComplete && (
                  <button
                    type="button"
                    className="cn-btn"
                    onClick={() => openPanel('complete')}
                  >
                    <IconCheck className="w-4 h-4" />
                    Complete session
                  </button>
                )}
                {actions.canCancel && (
                  <button
                    type="button"
                    className="cn-btn-danger"
                    onClick={() => openPanel('cancel')}
                  >
                    Cancel booking
                  </button>
                )}
                {actions.canAbort && (
                  <button
                    type="button"
                    className="cn-btn-danger"
                    onClick={() => openPanel('abort')}
                  >
                    End session early
                  </button>
                )}
              </div>
            )}

          {/* Inline confirmation panels */}
          {panel !== null && (
            <div className="mt-4 rounded-xl border border-slate-200 bg-slate-50 p-4">
              {panel === 'check_in' && (
                <>
                  <p className="text-sm font-medium text-slate-800">
                    Check in now? This tells the host your charging session has
                    started.
                  </p>
                  <div className="mt-3 flex flex-wrap gap-2">
                    <button
                      type="button"
                      className="cn-btn"
                      disabled={busy}
                      onClick={() => void runAction('check_in', false)}
                    >
                      {busy ? 'Checking in…' : 'Yes, check in'}
                    </button>
                    <button
                      type="button"
                      className="cn-btn-secondary"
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
                  <p className="text-sm font-medium text-slate-800">
                    Mark this session as completed? Only do this once you have
                    finished charging.
                  </p>
                  <div className="mt-3 flex flex-wrap gap-2">
                    <button
                      type="button"
                      className="cn-btn"
                      disabled={busy}
                      onClick={() => void runAction('complete', false)}
                    >
                      {busy ? 'Completing…' : 'Yes, completed'}
                    </button>
                    <button
                      type="button"
                      className="cn-btn-secondary"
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
                  <p className="text-sm font-medium text-slate-800">
                    Cancel this booking?
                    {actions.isLateCancellation && (
                      <span className="mt-1.5 flex items-start gap-2 font-bold text-red-700">
                        <IconAlert className="w-4 h-4 mt-0.5 shrink-0" />
                        <span>
                          This is within 2 hours of the session start, so it will
                          be recorded as a late cancellation.
                        </span>
                      </span>
                    )}
                  </p>
                  <label className="cn-label mt-3">
                    Reason (optional)
                    <textarea
                      className="cn-input mt-1.5"
                      rows={2}
                      value={reason}
                      onChange={(e) => setReason(e.target.value)}
                      placeholder="e.g. My plans changed"
                    />
                  </label>
                  <div className="mt-3 flex flex-wrap gap-2">
                    <button
                      type="button"
                      className="cn-btn-danger-solid"
                      disabled={busy}
                      onClick={() => void runAction('cancel', true)}
                    >
                      {busy ? 'Cancelling…' : 'Yes, cancel booking'}
                    </button>
                    <button
                      type="button"
                      className="cn-btn-secondary"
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
                  <p className="text-sm font-medium text-slate-800">
                    End this session early? The host will see your reason.
                  </p>
                  <label className="cn-label mt-3">
                    Reason (at least 10 characters)
                    <textarea
                      className="cn-input mt-1.5"
                      rows={2}
                      value={reason}
                      onChange={(e) => setReason(e.target.value)}
                      placeholder="e.g. Charger stopped working mid-session"
                    />
                  </label>
                  <div className="mt-3 flex flex-wrap gap-2">
                    <button
                      type="button"
                      className="cn-btn-danger-solid"
                      disabled={busy || !isValidMandatoryReason(reason)}
                      onClick={() => void runAction('abort', true)}
                    >
                      {busy ? 'Ending…' : 'Yes, end session'}
                    </button>
                    <button
                      type="button"
                      className="cn-btn-secondary"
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
        </div>
      </div>
    </article>
  )
}
