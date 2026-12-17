import { useEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import { useNavigate } from 'react-router-dom'
import { useAuth } from '../../contexts/AuthContext'
import type { Charger } from '../../types/charger'
import { evaluateStatusFreshness } from '../../utils/chargerFilters'
import { IconAlert, IconBolt, IconPin, IconShield, IconX } from '../ui/icons'

interface ChargerDetailModalProps {
  charger: Charger | null
  onClose: () => void
  onRequestBooking?: (charger: Charger) => void
}

/** Selector for all tabbable elements within the modal. */
const FOCUSABLE =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'


/** Map the evaluated equipment status onto the shared cn-chip system. */
function freshnessChipClass(effectiveStatus: string, isStale: boolean): string {
  if (effectiveStatus === 'operational') return 'cn-chip'
  if (effectiveStatus === 'maintenance') return 'cn-chip cn-chip-red'
  if (effectiveStatus === 'degraded' && !isStale) return 'cn-chip cn-chip-amber'
  return 'cn-chip cn-chip-gray'
}

export default function ChargerDetailModal({
  charger,
  onClose,
  onRequestBooking,
}: ChargerDetailModalProps) {
  const { user } = useAuth()
  const navigate = useNavigate()
  const dialogRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<Element | null>(null)

  // Store the element that opened the modal; restore focus on close.
  useEffect(() => {
    if (charger) {
      triggerRef.current = document.activeElement
    } else {
      if (triggerRef.current instanceof HTMLElement) {
        triggerRef.current.focus()
      }
      triggerRef.current = null
    }
  }, [charger])

  // Mark background inert while modal is open so background controls cannot receive focus.
  useEffect(() => {
    if (!charger) return

    const rootEl = document.getElementById('root')
    if (rootEl) {
      rootEl.setAttribute('inert', '')
    }

    return () => {
      if (rootEl) {
        rootEl.removeAttribute('inert')
      }
    }
  }, [charger])

  // Move focus into the dialog when it opens.
  useEffect(() => {
    if (charger && dialogRef.current) {
      const focusable = dialogRef.current.querySelectorAll<HTMLElement>(FOCUSABLE)
      const first = focusable[0]
      if (first) {
        requestAnimationFrame(() => first.focus())
      }
    }
  }, [charger])

  // Escape key + Tab/Shift-Tab focus trap.
  useEffect(() => {
    if (!charger) return

    function handleKeyDown(e: globalThis.KeyboardEvent) {
      if (e.key === 'Escape') {
        onClose()
        return
      }

      if (e.key === 'Tab' && dialogRef.current) {
        const focusable = Array.from(
          dialogRef.current.querySelectorAll<HTMLElement>(FOCUSABLE),
        ).filter((el) => !el.closest('[disabled]') && el.offsetParent !== null)

        if (focusable.length === 0) return

        const first = focusable[0]
        const last = focusable[focusable.length - 1]

        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault()
          last.focus()
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault()
          first.focus()
        }
      }
    }

    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [charger, onClose])

  if (!charger) return null

  const freshness = evaluateStatusFreshness(charger.statusReport)
  const reportTimeStr = charger.statusReport.reportedAt
    ? new Date(charger.statusReport.reportedAt).toLocaleString('en-PK', {
        dateStyle: 'medium',
        timeStyle: 'short',
      })
    : 'Not recorded'

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="detail-title"
      className="fixed inset-0 z-[2000] flex items-center justify-center p-4 bg-black/60 overflow-y-auto"
      onClick={onClose}
    >
      <div
        ref={dialogRef}
        className="w-full max-w-lg bg-white rounded-xl shadow-xl border border-slate-200 overflow-hidden my-auto"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="bg-white border-b border-slate-200 p-4 md:p-5 flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2 mb-1.5 flex-wrap">
              {charger.isDemo ? (
                <span className="cn-chip cn-chip-amber">Demo listing</span>
              ) : (
                <span className="cn-chip">Community listing</span>
              )}
              <span className="text-xs text-slate-500 font-mono">ID: {charger.id.slice(0, 8)}…</span>
            </div>
            <h2 id="detail-title" className="text-lg md:text-xl font-semibold text-slate-900 leading-tight">
              {charger.name.replace('[DEMO] ', '')}
            </h2>
            <p className="text-xs text-slate-600 mt-1 flex items-center gap-1">
              <IconPin className="w-3.5 h-3.5 shrink-0 text-slate-500" />
              <span>
                {charger.isApproximateLocation ? 'Approximate neighbourhood: ' : ''}{charger.area}, {charger.city} · <span className="cn-num">[{charger.lat.toFixed(4)}, {charger.lng.toFixed(4)}]</span>
              </span>
            </p>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="cn-btn-ghost cn-btn-sm shrink-0"
            aria-label="Close details modal"
          >
            <IconX className="w-5 h-5" />
          </button>
        </div>

        {/* Content body */}
        <div className="p-4 md:p-5 space-y-3.5 text-xs md:text-sm text-slate-700 max-h-[75vh] overflow-y-auto">
          {/* Demo vs Community Notice Banner */}
          {charger.isDemo ? (
            <div className="bg-amber-50 border border-amber-300 rounded-xl p-3 text-amber-900 text-xs">
              <strong className="flex items-center gap-1.5 font-semibold mb-1">
                <IconAlert className="w-4 h-4 shrink-0" />
                Demonstration Data Notice:
              </strong>
              This is illustrative demonstration data. Do not use this entry to navigate to, rely on,
              or assume live availability or verified equipment safety. Vehicle compatibility is not guaranteed.
            </div>
          ) : (
            <div className="bg-[#f0fdf4] border border-green-200 rounded-xl p-3 text-slate-800 text-xs space-y-1.5">
              <strong className="flex items-center gap-1.5 font-semibold text-green-950">
                <IconShield className="w-4 h-4 shrink-0" />
                Host-Provided Community Listing:
              </strong>
              <p>
                <strong>Approximate Location:</strong> Coordinates shown represent an approximate neighbourhood location to protect the host&apos;s privacy.
              </p>
              <p className="text-xs text-slate-600 border-t border-green-200 pt-1.5">
                <strong>Safety Notice:</strong> Platform review confirms adherence to basic listing policies; it does not certify electrical installation safety, maintenance standards, or vehicle compatibility. Equipment status indicates hardware condition, separate from booking availability.
              </p>
            </div>
          )}

          {/* Equipment Status & Freshness Section */}
          <div className="border border-slate-200 rounded-xl p-3.5 space-y-2 bg-[#f8fafc]">
            <h4 className="cn-kpi-label">
              Equipment Status &amp; Report Freshness
            </h4>
            <div className="flex items-center gap-2 flex-wrap">
              <span
                className={freshnessChipClass(freshness.effectiveStatus, freshness.isStale)}
                title={freshness.reason}
              >
                {freshness.effectiveStatus === 'unknown'
                  ? 'Status unknown'
                  : freshness.displayStatus}
              </span>
              {freshness.isStale && (
                <span className="text-xs text-slate-500 font-medium">
                  Report is older than 24 hours
                </span>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs pt-2 border-t border-slate-200">
              <div>
                <span className="cn-kpi-label block">Source</span>
                <span className="font-medium text-slate-800">{charger.statusReport.source}</span>
              </div>
              <div>
                <span className="cn-kpi-label block">Reported at</span>
                <span className="font-medium text-slate-800">{reportTimeStr}</span>
              </div>
            </div>
          </div>

          {/* Hardware & Compatibility */}
          <div className="border border-slate-200 rounded-xl p-3.5 space-y-2.5">
            <h4 className="cn-kpi-label">
              Hardware Specifications
            </h4>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs">
              <div>
                <span className="cn-kpi-label block">Connector</span>
                <span className="font-semibold text-slate-900">{charger.connector}</span>
              </div>
              <div>
                <span className="cn-kpi-label block">Current</span>
                <span className="font-semibold text-slate-900">{charger.currentType}</span>
              </div>
              <div>
                <span className="cn-kpi-label block">Power</span>
                <span className="cn-num font-semibold text-slate-900">{charger.powerKw} kW</span>
              </div>
              <div>
                <span className="cn-kpi-label block">Access type</span>
                <span className="font-semibold text-slate-900 capitalize">{charger.accessType}</span>
              </div>
            </div>
          </div>

          {/* Pricing Breakdown */}
          <div className="border border-slate-200 rounded-xl p-3.5 space-y-2">
            <h4 className="cn-kpi-label">
              Pricing Details
            </h4>
            <div className="flex items-baseline gap-1.5">
              <span className="cn-num text-lg font-semibold text-slate-900">
                {charger.pricing.currency} {charger.pricing.rate}
              </span>
              <span className="text-slate-600 font-medium">per {charger.pricing.unit}</span>
            </div>
            {charger.pricing.unit === 'hour' && (
              <p className="text-xs text-amber-900 bg-amber-50 p-2 rounded-lg border border-amber-200 flex items-start gap-1.5">
                <IconAlert className="w-4 h-4 shrink-0 mt-px" />
                <span>Hourly billing rate: cost depends on parking duration and does not guarantee total kWh delivered.</span>
              </p>
            )}
            {(charger.pricing.parkingFee || charger.pricing.sessionFee) && (
              <div className="space-y-1 pt-1.5 border-t border-slate-100 text-xs text-slate-600">
                {charger.pricing.parkingFee && (
                  <div>
                    <span className="font-semibold text-slate-800">Parking Fee:</span>{' '}
                    {charger.pricing.parkingFee}
                  </div>
                )}
                {charger.pricing.sessionFee && (
                  <div>
                    <span className="font-semibold text-slate-800">Session Fee:</span>{' '}
                    {charger.pricing.sessionFee}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Public Access Instructions */}
          {charger.accessInstructions && (
            <div className="border border-slate-200 rounded-xl p-3.5 space-y-1 bg-[#f8fafc]">
              <h4 className="cn-kpi-label">
                Public Access Notes
              </h4>
              <p className="text-xs text-slate-700 whitespace-pre-line leading-relaxed">
                {charger.accessInstructions}
              </p>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="p-3.5 bg-[#f8fafc] border-t border-slate-200 flex items-center justify-between gap-2 flex-wrap">
          <div>
            {charger.isDemo ? (
              <span className="text-xs text-amber-800 font-medium flex items-center gap-1.5">
                <IconAlert className="w-4 h-4 shrink-0" />
                Demo listings cannot be booked
              </span>
            ) : null}
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="cn-btn-secondary cn-btn-sm"
            >
              Close Details
            </button>

            {!charger.isDemo && (
              user ? (
                <button
                  type="button"
                  onClick={() => {
                    if (onRequestBooking) {
                      onRequestBooking(charger)
                    }
                  }}
                  className="cn-btn cn-btn-sm"
                >
                  <IconBolt className="w-3.5 h-3.5" />
                  Request Booking
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    onClose()
                    navigate(`/signin?redirect=${encodeURIComponent(`/?charger=${charger.id}&book=true`)}`)
                  }}
                  className="cn-btn cn-btn-sm"
                >
                  <IconBolt className="w-3.5 h-3.5" />
                  Sign in to Request Booking
                </button>
              )
            )}
          </div>
        </div>
      </div>
    </div>,
    document.body
  )
}
