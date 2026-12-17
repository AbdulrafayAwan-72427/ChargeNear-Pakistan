import type { KeyboardEvent } from 'react'
import type { Charger } from '../../types/charger'
import { evaluateStatusFreshness } from '../../utils/chargerFilters'
import { IconPin } from '../ui/icons'

interface ChargerCardProps {
  charger: Charger
  isSelected: boolean
  onSelect: (charger: Charger) => void
  onViewDetails: (charger: Charger) => void
}

/** Map the evaluated equipment status onto the shared cn-chip system. */
function freshnessChipClass(effectiveStatus: string, isStale: boolean): string {
  if (effectiveStatus === 'operational') return 'cn-chip'
  if (effectiveStatus === 'maintenance') return 'cn-chip cn-chip-red'
  if (effectiveStatus === 'degraded' && !isStale) return 'cn-chip cn-chip-amber'
  return 'cn-chip cn-chip-gray'
}

export default function ChargerCard({
  charger,
  isSelected,
  onSelect,
  onViewDetails,
}: ChargerCardProps) {
  const freshness = evaluateStatusFreshness(charger.statusReport)

  function handleKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      onSelect(charger)
    }
  }

  return (
    <div
      role="button"
      tabIndex={0}
      aria-pressed={isSelected}
      onClick={() => onSelect(charger)}
      onKeyDown={handleKeyDown}
      className={`p-3.5 rounded-xl border text-left cursor-pointer transition-colors ${
        isSelected
          ? 'bg-[#f0fdf4] border-green-600 ring-1 ring-green-600'
          : 'bg-white border-slate-200 hover:border-slate-300'
      }`}
    >
      {/* Top row: name + meta on the left, price right-aligned */}
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="text-sm font-semibold text-slate-900 leading-snug">
            {charger.name.replace('[DEMO] ', '')}
          </h3>
          <p className="text-xs text-slate-600 mt-0.5 flex items-center gap-1">
            <IconPin className="w-3.5 h-3.5 shrink-0 text-slate-500" />
            <span>
              {charger.isApproximateLocation ? 'Approx. ' : ''}
              {charger.area}, {charger.city}
            </span>
          </p>
          <p className="text-xs text-slate-600 mt-1">
            {charger.connector} · {charger.currentType} ·{' '}
            <span className="cn-num">{charger.powerKw} kW</span> ·{' '}
            <span className="capitalize">{charger.accessType}</span>
            {!charger.isDemo && (
              <span className="text-slate-500"> (host self-reported)</span>
            )}
          </p>
        </div>

        <div className="shrink-0 text-right">
          <span className="cn-num font-semibold text-base text-slate-900">
            {charger.pricing.currency} {charger.pricing.rate}
          </span>
          <span className="block text-xs text-slate-500">per {charger.pricing.unit}</span>
          {charger.pricing.unit === 'hour' && (
            <span className="block text-xs text-amber-700 font-medium mt-0.5">
              Hourly rate — not equivalent to kWh
            </span>
          )}
        </div>
      </div>

      {/* Bottom row: listing + status chips, details action */}
      <div className="mt-2.5 pt-2.5 border-t border-slate-100 flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 flex-wrap min-w-0">
          {!charger.isDemo && <span className="cn-chip">Community</span>}
          {freshness.effectiveStatus === 'unknown' ? (
            <span
              className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500"
              title={freshness.reason}
            >
              <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-slate-400" />
              Status unknown
            </span>
          ) : (
            <span
              className={freshnessChipClass(freshness.effectiveStatus, freshness.isStale)}
              title={freshness.reason}
            >
              {freshness.displayStatus}
            </span>
          )}
        </div>

        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation()
            onViewDetails(charger)
          }}
          className="cn-btn-secondary cn-btn-sm shrink-0"
        >
          Details
        </button>
      </div>
    </div>
  )
}
