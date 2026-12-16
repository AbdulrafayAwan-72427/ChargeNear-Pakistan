import { useEffect, useRef } from 'react'
import type { Charger } from '../../types/charger'
import ChargerCard from './ChargerCard'
import { IconAlert, IconMap, IconRefresh, IconSearch } from '../ui/icons'

interface ChargerListViewProps {
  chargers: Charger[]
  selectedChargerId: string | null
  onSelect: (charger: Charger) => void
  onViewDetails: (charger: Charger) => void
  onResetFilters: () => void
  onShowResultsOnMap: () => void
  discoveryMode?: 'community' | 'demo'
  isLoading?: boolean
  errorMessage?: string | null
  onRetry?: () => void
  className?: string
}

export default function ChargerListView({
  chargers,
  selectedChargerId,
  onSelect,
  onViewDetails,
  onResetFilters,
  onShowResultsOnMap,
  discoveryMode = 'demo',
  isLoading = false,
  errorMessage = null,
  onRetry,
  className = '',
}: ChargerListViewProps) {
  const cardRefs = useRef<Map<string, HTMLDivElement>>(new Map())

  // Scroll selected card into view smoothly when selected
  useEffect(() => {
    if (selectedChargerId) {
      const el = cardRefs.current.get(selectedChargerId)
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
      }
    }
  }, [selectedChargerId])

  return (
    <div className={`flex flex-col flex-1 min-h-0 bg-[#f4f6f8] ${className}`}>
      {/* Top action bar: Show results on map button */}
      {!isLoading && !errorMessage && chargers.length > 0 && (
        <div className="px-3 py-2 bg-white border-b border-slate-200 flex items-center justify-between gap-2 shrink-0">
          <span className="text-xs text-slate-600 font-medium">
            <span className="cn-num font-semibold text-slate-900">{chargers.length}</span>{' '}
            {discoveryMode === 'community' ? 'community' : 'demo'}{' '}
            {chargers.length === 1 ? 'charger' : 'chargers'} found
          </span>
          <button
            type="button"
            onClick={onShowResultsOnMap}
            className="cn-btn-secondary cn-btn-sm"
          >
            <IconMap className="w-4 h-4" />
            Show results on map
          </button>
        </div>
      )}

      {/* List / Loading / Error / Empty State */}
      <div className="flex-1 min-h-0 overflow-y-auto p-3 space-y-2">
        {isLoading ? (
          <div className="flex flex-col items-center justify-center p-10 text-center bg-white rounded-xl border border-slate-200 my-2 space-y-3">
            <div className="w-8 h-8 border-[3px] border-green-700/30 border-t-green-700 rounded-full animate-spin" />
            <p className="text-xs font-medium text-slate-600">
              Loading approved community chargers from database…
            </p>
          </div>
        ) : errorMessage ? (
          <div className="flex flex-col items-center justify-center p-8 text-center bg-red-50 rounded-xl border border-red-200 my-2 space-y-3">
            <IconAlert className="w-7 h-7 text-red-700" />
            <h4 className="text-sm font-bold text-red-900">
              Failed to load community chargers
            </h4>
            <p className="text-xs text-red-800 max-w-xs">{errorMessage}</p>
            {onRetry && (
              <button
                type="button"
                onClick={onRetry}
                className="cn-btn-danger-solid cn-btn-sm"
              >
                <IconRefresh className="w-4 h-4" />
                Retry Query
              </button>
            )}
          </div>
        ) : chargers.length === 0 ? (
          <div className="flex flex-col items-center justify-center p-8 text-center bg-white rounded-xl border border-dashed border-slate-300 my-2 space-y-2">
            <IconSearch className="w-7 h-7 text-slate-500" />
            <h4 className="text-sm font-bold text-slate-900">
              {discoveryMode === 'community'
                ? 'No approved community chargers found'
                : 'No matching demo chargers found'}
            </h4>
            <p className="text-xs text-slate-600 max-w-xs mb-2">
              {discoveryMode === 'community'
                ? 'No community listings currently match your filter criteria or have received approval. Try broadening your filters.'
                : "We couldn't find any demonstration chargers matching your search criteria."}
            </p>
            <button
              type="button"
              onClick={onResetFilters}
              className="cn-btn cn-btn-sm"
            >
              Reset all filters
            </button>
          </div>
        ) : (
          chargers.map((charger) => (
            <div
              key={charger.id}
              ref={(node) => {
                if (node) cardRefs.current.set(charger.id, node)
                else cardRefs.current.delete(charger.id)
              }}
            >
              <ChargerCard
                charger={charger}
                isSelected={charger.id === selectedChargerId}
                onSelect={onSelect}
                onViewDetails={onViewDetails}
              />
            </div>
          ))
        )}
      </div>
    </div>
  )
}
