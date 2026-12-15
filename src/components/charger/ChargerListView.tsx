import { useEffect, useRef } from 'react'
import type { Charger } from '../../types/charger'
import ChargerCard from './ChargerCard'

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
    <div className={`flex flex-col flex-1 min-h-0 bg-gray-50/50 ${className}`}>
      {/* Top action bar: Show results on map button */}
      {!isLoading && !errorMessage && chargers.length > 0 && (
        <div className="p-2.5 bg-white border-b border-gray-200 flex items-center justify-between gap-2 shrink-0">
          <span className="text-xs text-gray-600 font-medium">
            {chargers.length} {discoveryMode === 'community' ? 'community' : 'demo'}{' '}
            {chargers.length === 1 ? 'charger' : 'chargers'} found
          </span>
          <button
            type="button"
            onClick={onShowResultsOnMap}
            className="text-xs font-semibold text-green-700 bg-green-50 hover:bg-green-100 border border-green-200 px-3 py-1.5 rounded-lg transition-colors flex items-center gap-1.5"
          >
            🗺️ Show results on map
          </button>
        </div>
      )}

      {/* List / Loading / Error / Empty State */}
      <div className="flex-1 overflow-y-auto p-3 space-y-2.5">
        {isLoading ? (
          <div className="flex flex-col items-center justify-center p-12 text-center bg-white rounded-xl border border-gray-200 my-4 space-y-3">
            <div className="w-8 h-8 border-3 border-green-700/30 border-t-green-700 rounded-full animate-spin" />
            <p className="text-xs font-medium text-gray-600">
              Loading approved community chargers from database...
            </p>
          </div>
        ) : errorMessage ? (
          <div className="flex flex-col items-center justify-center p-8 text-center bg-red-50 rounded-xl border border-red-200 my-4 space-y-3">
            <span className="text-2xl">⚠️</span>
            <h4 className="text-sm font-bold text-red-900">
              Failed to load community chargers
            </h4>
            <p className="text-xs text-red-700 max-w-xs">{errorMessage}</p>
            {onRetry && (
              <button
                type="button"
                onClick={onRetry}
                className="text-xs font-semibold bg-red-700 hover:bg-red-800 text-white px-4 py-2 rounded-lg transition-colors shadow-xs"
              >
                Retry Query
              </button>
            )}
          </div>
        ) : chargers.length === 0 ? (
          <div className="flex flex-col items-center justify-center p-8 text-center bg-white rounded-xl border border-dashed border-gray-300 my-4 space-y-2">
            <span className="text-3xl mb-1">🔍</span>
            <h4 className="text-sm font-bold text-gray-800">
              {discoveryMode === 'community'
                ? 'No approved community chargers found'
                : 'No matching demo chargers found'}
            </h4>
            <p className="text-xs text-gray-500 max-w-xs mb-3">
              {discoveryMode === 'community'
                ? 'No community listings currently match your filter criteria or have received approval. Try broadening your filters.'
                : "We couldn't find any demonstration chargers matching your search criteria."}
            </p>
            <button
              type="button"
              onClick={onResetFilters}
              className="text-xs font-semibold bg-green-700 hover:bg-green-800 text-white px-4 py-2 rounded-lg transition-colors"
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
