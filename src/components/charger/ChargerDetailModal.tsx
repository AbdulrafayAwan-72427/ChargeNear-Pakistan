import { useEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import { useNavigate } from 'react-router-dom'
import { useAuth } from '../../contexts/AuthContext'
import type { Charger } from '../../types/charger'
import { evaluateStatusFreshness } from '../../utils/chargerFilters'

interface ChargerDetailModalProps {
  charger: Charger | null
  onClose: () => void
  onRequestBooking?: (charger: Charger) => void
}

/** Selector for all tabbable elements within the modal. */
const FOCUSABLE =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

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
      className="fixed inset-0 z-[2000] flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs overflow-y-auto"
      onClick={onClose}
    >
      <div
        ref={dialogRef}
        className="w-full max-w-lg bg-white rounded-2xl shadow-xl border border-gray-200 overflow-hidden my-auto"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="bg-gradient-to-r from-gray-900 to-gray-800 text-white p-4 md:p-5 flex items-start justify-between gap-3">
          <div>
            <div className="flex items-center gap-2 mb-1">
              {charger.isDemo ? (
                <span className="text-xs font-bold uppercase tracking-wider px-2 py-0.5 rounded bg-amber-400 text-amber-950">
                  DEMO LISTING
                </span>
              ) : (
                <span className="text-xs font-bold uppercase tracking-wider px-2 py-0.5 rounded bg-teal-400 text-teal-950">
                  COMMUNITY LISTING
                </span>
              )}
              <span className="text-xs text-gray-300 font-mono">ID: {charger.id.slice(0, 8)}...</span>
            </div>
            <h2 id="detail-title" className="text-lg md:text-xl font-bold">
              {charger.name.replace('[DEMO] ', '')}
            </h2>
            <p className="text-xs text-gray-300 mt-0.5">
              📍 {charger.isApproximateLocation ? 'Approximate neighbourhood: ' : ''}{charger.area}, {charger.city} · [{charger.lat.toFixed(4)}, {charger.lng.toFixed(4)}]
            </p>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="text-gray-400 hover:text-white p-1 rounded-lg text-lg leading-none"
            aria-label="Close details modal"
          >
            ✕
          </button>
        </div>

        {/* Content body */}
        <div className="p-4 md:p-5 space-y-4 text-xs md:text-sm text-gray-700 max-h-[75vh] overflow-y-auto">
          {/* Demo vs Community Notice Banner */}
          {charger.isDemo ? (
            <div className="bg-amber-50 border border-amber-300 rounded-xl p-3 text-amber-900 text-xs">
              <strong className="block font-semibold mb-1">⚠️ Demonstration Data Notice:</strong>
              This is illustrative demonstration data. Do not use this entry to navigate to, rely on,
              or assume live availability or verified equipment safety. Vehicle compatibility is not guaranteed.
            </div>
          ) : (
            <div className="bg-teal-50 border border-teal-300 rounded-xl p-3 text-teal-950 text-xs space-y-1.5">
              <strong className="block font-semibold">🌐 Host-Provided Community Listing:</strong>
              <p>
                <strong>📍 Approximate Location:</strong> Coordinates shown represent an approximate neighbourhood location to protect the host&apos;s privacy.
              </p>
              <p className="text-[11px] text-teal-900 border-t border-teal-200/80 pt-1.5">
                <strong>Safety Notice:</strong> Platform review confirms adherence to basic listing policies; it does not certify electrical installation safety, maintenance standards, or vehicle compatibility. Equipment status indicates hardware condition, separate from booking availability.
              </p>
            </div>
          )}

          {/* Equipment Status & Freshness Section */}
          <div className="border border-gray-200 rounded-xl p-3.5 space-y-2 bg-gray-50/50">
            <h4 className="font-bold text-gray-900 text-xs uppercase tracking-wider">
              Equipment Status &amp; Report Freshness
            </h4>
            <div className="flex items-center gap-2">
              <span
                className={`font-semibold px-2.5 py-1 rounded-full text-xs border ${freshness.badgeBg} ${freshness.badgeText} border-gray-200`}
              >
                {freshness.displayStatus}
              </span>
              {freshness.isStale && (
                <span className="text-[11px] text-amber-700 font-medium">
                  (Report older than 24 hours — degraded to Unknown)
                </span>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs pt-1 border-t border-gray-200/60 text-gray-600">
              <div>
                <span className="text-gray-400 block text-[10px] uppercase font-bold">Source</span>
                <span className="font-medium text-gray-800">{charger.statusReport.source}</span>
              </div>
              <div>
                <span className="text-gray-400 block text-[10px] uppercase font-bold">Reported At</span>
                <span className="font-medium text-gray-800">{reportTimeStr}</span>
              </div>
            </div>
          </div>

          {/* Hardware & Compatibility */}
          <div className="border border-gray-200 rounded-xl p-3.5 space-y-2.5">
            <h4 className="font-bold text-gray-900 text-xs uppercase tracking-wider">
              Hardware Specifications
            </h4>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 text-xs">
              <div>
                <span className="text-gray-400 block text-[10px] uppercase font-bold">Connector</span>
                <span className="font-bold text-gray-900">{charger.connector}</span>
              </div>
              <div>
                <span className="text-gray-400 block text-[10px] uppercase font-bold">Current</span>
                <span className="font-bold text-gray-900">{charger.currentType}</span>
              </div>
              <div>
                <span className="text-gray-400 block text-[10px] uppercase font-bold">Power</span>
                <span className="font-bold text-gray-900">{charger.powerKw} kW</span>
              </div>
              <div>
                <span className="text-gray-400 block text-[10px] uppercase font-bold">Access Type</span>
                <span className="font-bold text-gray-900 capitalize">{charger.accessType}</span>
              </div>
            </div>
          </div>

          {/* Pricing Breakdown */}
          <div className="border border-gray-200 rounded-xl p-3.5 space-y-2">
            <h4 className="font-bold text-gray-900 text-xs uppercase tracking-wider">
              Pricing Details
            </h4>
            <div className="flex items-baseline gap-1">
              <span className="text-lg font-bold text-gray-900">
                {charger.pricing.currency} {charger.pricing.rate}
              </span>
              <span className="text-gray-500 font-medium">per {charger.pricing.unit}</span>
            </div>
            {charger.pricing.unit === 'hour' && (
              <p className="text-xs text-amber-700 bg-amber-50 p-2 rounded border border-amber-200">
                ⚠️ Hourly billing rate: cost depends on parking duration and does not guarantee total kWh delivered.
              </p>
            )}
            {(charger.pricing.parkingFee || charger.pricing.sessionFee) && (
              <div className="space-y-1 pt-1.5 border-t border-gray-100 text-xs text-gray-600">
                {charger.pricing.parkingFee && (
                  <div>
                    <span className="font-semibold text-gray-700">Parking Fee:</span>{' '}
                    {charger.pricing.parkingFee}
                  </div>
                )}
                {charger.pricing.sessionFee && (
                  <div>
                    <span className="font-semibold text-gray-700">Session Fee:</span>{' '}
                    {charger.pricing.sessionFee}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Public Access Instructions */}
          {charger.accessInstructions && (
            <div className="border border-gray-200 rounded-xl p-3.5 space-y-1 bg-gray-50/50">
              <h4 className="font-bold text-gray-900 text-xs uppercase tracking-wider">
                Public Access Notes
              </h4>
              <p className="text-xs text-gray-700 whitespace-pre-line leading-relaxed">
                {charger.accessInstructions}
              </p>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="p-3 bg-gray-50 border-t border-gray-200 flex items-center justify-between gap-2 flex-wrap">
          <div>
            {charger.isDemo ? (
              <span className="text-xs text-amber-800 font-medium flex items-center gap-1">
                <span>⚠️</span> Demo listings cannot be booked
              </span>
            ) : null}
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 border border-gray-300 text-gray-700 bg-white rounded-lg text-xs font-medium hover:bg-gray-100 transition-colors"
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
                  className="px-4 py-2 bg-green-700 text-white rounded-lg text-xs font-semibold hover:bg-green-800 transition-colors flex items-center gap-1.5 shadow-xs"
                >
                  ⚡ Request Booking
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    onClose()
                    navigate(`/signin?redirect=${encodeURIComponent(`/?charger=${charger.id}&book=true`)}`)
                  }}
                  className="px-4 py-2 bg-green-700 text-white rounded-lg text-xs font-semibold hover:bg-green-800 transition-colors flex items-center gap-1.5 shadow-xs"
                >
                  ⚡ Sign in to Request Booking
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
