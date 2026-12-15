import type {
  AccessType,
  ChargerFilters,
  ConnectorType,
  CurrentType,
} from '../../types/charger'
import { hasActiveFilters } from '../../utils/chargerFilters'

interface ChargerFiltersBarProps {
  filters: ChargerFilters
  onChange: (filters: ChargerFilters) => void
  onReset: () => void
  totalCount: number
  filteredCount: number
  discoveryMode?: 'community' | 'demo'
  onModeChange?: (mode: 'community' | 'demo') => void
  className?: string
}

export default function ChargerFiltersBar({
  filters,
  onChange,
  onReset,
  totalCount,
  filteredCount,
  discoveryMode = 'demo',
  onModeChange,
  className = '',
}: ChargerFiltersBarProps) {
  const active = hasActiveFilters(filters)

  function updateFilter<K extends keyof ChargerFilters>(key: K, value: ChargerFilters[K]) {
    onChange({
      ...filters,
      [key]: value,
    })
  }

  return (
    <div className={`flex flex-col gap-3 bg-white p-3 md:p-4 border-b border-gray-200 ${className}`}>
      {/* Discovery Mode Switcher Tabs */}
      {onModeChange && (
        <div className="flex bg-gray-100 p-1 rounded-xl gap-1 shrink-0">
          <button
            type="button"
            onClick={() => onModeChange('demo')}
            className={`flex-1 py-1.5 px-3 rounded-lg text-xs font-bold transition-all flex items-center justify-center gap-1.5 ${
              discoveryMode === 'demo'
                ? 'bg-white text-gray-900 shadow-xs'
                : 'text-gray-500 hover:text-gray-900'
            }`}
          >
            <span>⚡</span>
            <span>Demo Listings</span>
          </button>
          <button
            type="button"
            onClick={() => onModeChange('community')}
            className={`flex-1 py-1.5 px-3 rounded-lg text-xs font-bold transition-all flex items-center justify-center gap-1.5 ${
              discoveryMode === 'community'
                ? 'bg-green-700 text-white shadow-xs'
                : 'text-gray-500 hover:text-gray-900'
            }`}
          >
            <span>🌐</span>
            <span>Community chargers</span>
          </button>
        </div>
      )}

      {/* Search Bar */}
      <div className="relative">
        <label htmlFor="charger-search" className="sr-only">
          Search chargers by name, area, or city
        </label>
        <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none text-gray-400">
          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth={2}
              d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z"
            />
          </svg>
        </div>
        <input
          id="charger-search"
          type="search"
          value={filters.query}
          onChange={(e) => updateFilter('query', e.target.value)}
          placeholder="Search by name, area (F-6, Blue Area), or city…"
          className="w-full pl-9 pr-8 py-2 text-sm border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-green-600 focus:border-transparent"
        />
        {filters.query && (
          <button
            type="button"
            onClick={() => updateFilter('query', '')}
            className="absolute inset-y-0 right-0 pr-3 flex items-center text-gray-400 hover:text-gray-600"
            aria-label="Clear search query"
          >
            ✕
          </button>
        )}
      </div>

      {/* Filter Select Controls */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
        {/* Connector Filter */}
        <div>
          <label htmlFor="filter-connector" className="block text-xs font-semibold text-gray-600 mb-1">
            Connector
          </label>
          <select
            id="filter-connector"
            value={filters.connector}
            onChange={(e) => updateFilter('connector', e.target.value as ConnectorType | 'all')}
            className="w-full text-xs border border-gray-300 rounded-md p-1.5 bg-white text-gray-800 focus:outline-none focus:ring-2 focus:ring-green-600"
          >
            <option value="all">All Connectors</option>
            <option value="CCS2">CCS2 (DC)</option>
            <option value="Type 2">Type 2 (AC)</option>
            <option value="CHAdeMO">CHAdeMO (DC)</option>
            <option value="GB/T">GB/T</option>
          </select>
        </div>

        {/* Current Type Filter */}
        <div>
          <label htmlFor="filter-current" className="block text-xs font-semibold text-gray-600 mb-1">
            AC / DC
          </label>
          <select
            id="filter-current"
            value={filters.currentType}
            onChange={(e) => updateFilter('currentType', e.target.value as CurrentType | 'all')}
            className="w-full text-xs border border-gray-300 rounded-md p-1.5 bg-white text-gray-800 focus:outline-none focus:ring-2 focus:ring-green-600"
          >
            <option value="all">All Types</option>
            <option value="AC">AC (Level 2)</option>
            <option value="DC">DC Fast</option>
          </select>
        </div>

        {/* Min Power Filter */}
        <div>
          <label htmlFor="filter-power" className="block text-xs font-semibold text-gray-600 mb-1">
            Min Power
          </label>
          <select
            id="filter-power"
            value={filters.minPowerKw}
            onChange={(e) => {
              const val = e.target.value
              updateFilter('minPowerKw', val === 'all' ? 'all' : Number(val))
            }}
            className="w-full text-xs border border-gray-300 rounded-md p-1.5 bg-white text-gray-800 focus:outline-none focus:ring-2 focus:ring-green-600"
          >
            <option value="all">Any Power</option>
            <option value="7">≥ 7 kW</option>
            <option value="22">≥ 22 kW</option>
            <option value="50">≥ 50 kW (Fast)</option>
            <option value="120">≥ 120 kW (Ultra)</option>
          </select>
        </div>

        {/* Access Type Filter */}
        <div>
          <label htmlFor="filter-access" className="block text-xs font-semibold text-gray-600 mb-1">
            Access Type
          </label>
          <select
            id="filter-access"
            value={filters.accessType}
            onChange={(e) => updateFilter('accessType', e.target.value as AccessType | 'all')}
            className="w-full text-xs border border-gray-300 rounded-md p-1.5 bg-white text-gray-800 focus:outline-none focus:ring-2 focus:ring-green-600"
          >
            <option value="all">All Access</option>
            <option value="public">Public</option>
            <option value="customer-only">Customer Only</option>
            <option value="appointment">Appointment</option>
          </select>
        </div>
      </div>

      {/* Filter summary status line */}
      <div className="flex items-center justify-between text-xs text-gray-500 pt-1">
        <span>
          Showing{' '}
          <strong className="text-gray-800 font-semibold">{filteredCount}</strong> of{' '}
          {totalCount} {discoveryMode === 'community' ? 'community' : 'demo'} chargers
        </span>

        {active && (
          <button
            type="button"
            onClick={onReset}
            className="text-green-700 hover:text-green-900 font-semibold hover:underline"
          >
            Reset Filters
          </button>
        )}
      </div>
    </div>
  )
}
