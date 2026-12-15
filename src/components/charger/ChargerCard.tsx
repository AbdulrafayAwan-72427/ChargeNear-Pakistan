import type { KeyboardEvent } from 'react'
import type { Charger } from '../../types/charger'
import { evaluateStatusFreshness } from '../../utils/chargerFilters'

interface ChargerCardProps {
  charger: Charger
  isSelected: boolean
  onSelect: (charger: Charger) => void
  onViewDetails: (charger: Charger) => void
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
      className={`p-3.5 rounded-xl border transition-all text-left cursor-pointer flex flex-col gap-2.5 outline-none focus-visible:ring-2 focus-visible:ring-green-600 ${
        isSelected
          ? 'bg-green-50/70 border-green-500 shadow-sm ring-1 ring-green-500'
          : 'bg-white border-gray-200 hover:border-gray-300 hover:shadow-xs'
      }`}
    >
      {/* Top row: Name & Status badge */}
      <div className="flex items-start justify-between gap-2">
        <div>
          <div className="flex items-center gap-1.5 flex-wrap">
            {charger.isDemo ? (
              <span className="text-xs font-bold uppercase tracking-wider px-1.5 py-0.5 rounded bg-amber-100 text-amber-900 border border-amber-300">
                DEMO
              </span>
            ) : (
              <span className="text-xs font-bold uppercase tracking-wider px-1.5 py-0.5 rounded bg-teal-50 text-teal-800 border border-teal-300 flex items-center gap-1">
                <span>🌐</span> COMMUNITY
              </span>
            )}
            <h3 className="text-sm font-bold text-gray-900 leading-snug">
              {charger.name.replace('[DEMO] ', '')}
            </h3>
          </div>
          <p className="text-xs text-gray-500 mt-0.5">
            📍 {charger.isApproximateLocation ? 'Approx. ' : ''}{charger.area}, {charger.city}
          </p>
        </div>

        {/* Dynamic Freshness Status Badge */}
        <span
          className={`shrink-0 text-xs font-medium px-2 py-0.5 rounded-full border ${freshness.badgeBg} ${freshness.badgeText} border-gray-200`}
          title={freshness.reason}
        >
          {freshness.displayStatus}
        </span>
      </div>

      {/* Hardware & Spec Badges */}
      <div className="flex items-center gap-1.5 flex-wrap text-xs">
        <span className="bg-gray-100 text-gray-800 font-semibold px-2 py-0.5 rounded">
          {charger.connector}
        </span>
        <span className="bg-blue-50 text-blue-800 font-medium px-2 py-0.5 rounded border border-blue-200">
          {charger.currentType} · {charger.powerKw} kW
        </span>
        <span className="bg-purple-50 text-purple-800 capitalize font-medium px-2 py-0.5 rounded border border-purple-200">
          {charger.accessType}
        </span>
        {!charger.isDemo && (
          <span className="text-[10px] text-gray-400 font-medium">
            (Host self-reported)
          </span>
        )}
      </div>

      {/* Pricing info */}
      <div className="pt-2 border-t border-gray-100 flex items-center justify-between text-xs">
        <div>
          <span className="font-bold text-sm text-gray-900">
            {charger.pricing.currency} {charger.pricing.rate}
          </span>
          <span className="text-gray-500">/{charger.pricing.unit}</span>
          {charger.pricing.unit === 'hour' && (
            <span className="block text-[10px] text-amber-700 font-medium">
              (Hourly rate — not equivalent to kWh)
            </span>
          )}
        </div>

        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation()
            onViewDetails(charger)
          }}
          className="text-xs font-semibold text-green-700 hover:text-green-800 hover:underline px-2 py-1 rounded bg-green-50 hover:bg-green-100 border border-green-200 transition-colors"
        >
          Details →
        </button>
      </div>
    </div>
  )
}
