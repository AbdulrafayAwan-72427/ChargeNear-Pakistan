import { useId } from 'react'
import type {
  AccessType,
  ChargerFilters,
  ConnectorType,
  CurrentType,
} from '../../types/charger'
import { hasActiveFilters } from '../../utils/chargerFilters'
import { IconBolt, IconSearch, IconShield, IconX } from '../ui/icons'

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

const CONNECTOR_OPTIONS: { value: ConnectorType | 'all'; label: string }[] = [
  { value: 'all', label: 'All connectors' },
  { value: 'CCS2', label: 'CCS2' },
  { value: 'Type 2', label: 'Type 2' },
  { value: 'CHAdeMO', label: 'CHAdeMO' },
  { value: 'GB/T', label: 'GB/T' },
]

const CURRENT_OPTIONS: { value: CurrentType; label: string }[] = [
  { value: 'AC', label: 'AC' },
  { value: 'DC', label: 'DC fast' },
]

function filterChipClass(isActive: boolean): string {
  return `inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-semibold whitespace-nowrap transition-colors cursor-pointer ${
    isActive
      ? 'bg-green-700 border-green-700 text-white'
      : 'bg-white border-slate-300 text-slate-600 hover:border-slate-400 hover:text-slate-900'
  }`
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
  // This bar is rendered twice (mobile panel + desktop sidebar), so ids
  // must be unique per instance for the labels to point at the right field.
  const uid = useId()
  const searchId = `${uid}-charger-search`
  const powerId = `${uid}-filter-power`
  const accessId = `${uid}-filter-access`

  function updateFilter<K extends keyof ChargerFilters>(key: K, value: ChargerFilters[K]) {
    onChange({
      ...filters,
      [key]: value,
    })
  }

  return (
    <div className={`flex flex-col gap-2.5 bg-white p-3 border-b border-slate-200 ${className}`}>
      {/* Discovery Mode Switcher Tabs */}
      {onModeChange && (
        <div className="flex bg-slate-100 border border-slate-200 p-1 rounded-[10px] gap-1 shrink-0">
          <button
            type="button"
            onClick={() => onModeChange('demo')}
            aria-pressed={discoveryMode === 'demo'}
            className={`flex-1 py-1.5 px-3 rounded-lg text-xs font-bold transition-colors flex items-center justify-center gap-1.5 cursor-pointer ${
              discoveryMode === 'demo'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <IconBolt className="w-3.5 h-3.5" />
            <span>Demo Listings</span>
          </button>
          <button
            type="button"
            onClick={() => onModeChange('community')}
            aria-pressed={discoveryMode === 'community'}
            className={`flex-1 py-1.5 px-3 rounded-lg text-xs font-bold transition-colors flex items-center justify-center gap-1.5 cursor-pointer ${
              discoveryMode === 'community'
                ? 'bg-green-700 text-white shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <IconShield className="w-4 h-4" />
            <span>Community chargers</span>
          </button>
        </div>
      )}

      {/* Search Bar */}
      <div className="relative">
        <label htmlFor={searchId} className="sr-only">
          Search chargers by name, area, or city
        </label>
        <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none text-slate-500">
          <IconSearch className="w-4 h-4" />
        </div>
        <input
          id={searchId}
          type="search"
          value={filters.query}
          onChange={(e) => updateFilter('query', e.target.value)}
          placeholder="Search by name, area (F-6, Blue Area), or city…"
          className="cn-input"
          style={{ paddingLeft: 36, paddingRight: 34, paddingTop: 8, paddingBottom: 8 }}
        />
        {filters.query && (
          <button
            type="button"
            onClick={() => updateFilter('query', '')}
            className="absolute inset-y-0 right-0 pr-2.5 flex items-center text-slate-500 hover:text-slate-800 cursor-pointer"
            aria-label="Clear search query"
          >
            <IconX className="w-4 h-4" />
          </button>
        )}
      </div>

      {/* Connector + AC/DC filter chips (same filter state as before) */}
      <div
        className="flex items-center gap-1.5 flex-wrap"
        role="group"
        aria-label="Filter by connector and current type"
      >
        {CONNECTOR_OPTIONS.map((option) => (
          <button
            key={option.value}
            type="button"
            aria-pressed={filters.connector === option.value}
            onClick={() => updateFilter('connector', option.value)}
            className={filterChipClass(filters.connector === option.value)}
          >
            {option.label}
          </button>
        ))}
        <span aria-hidden="true" className="w-px h-5 bg-slate-200 mx-0.5" />
        {CURRENT_OPTIONS.map((option) => {
          const isActive = filters.currentType === option.value
          return (
            <button
              key={option.value}
              type="button"
              aria-pressed={isActive}
              // Clicking the active AC/DC chip again clears it back to all types.
              onClick={() => updateFilter('currentType', isActive ? 'all' : option.value)}
              className={filterChipClass(isActive)}
            >
              {option.label}
            </button>
          )
        })}
      </div>

      {/* Remaining compact selects: min power + access type */}
      <div className="grid grid-cols-2 gap-2">
        <div>
          <label htmlFor={powerId} className="cn-kpi-label block mb-1">
            Min Power
          </label>
          <select
            id={powerId}
            value={filters.minPowerKw}
            onChange={(e) => {
              const val = e.target.value
              updateFilter('minPowerKw', val === 'all' ? 'all' : Number(val))
            }}
            className="cn-input"
            style={{ padding: '7px 10px', fontSize: 12.5 }}
          >
            <option value="all">Any Power</option>
            <option value="7">≥ 7 kW</option>
            <option value="22">≥ 22 kW</option>
            <option value="50">≥ 50 kW (Fast)</option>
            <option value="120">≥ 120 kW (Ultra)</option>
          </select>
        </div>

        <div>
          <label htmlFor={accessId} className="cn-kpi-label block mb-1">
            Access Type
          </label>
          <select
            id={accessId}
            value={filters.accessType}
            onChange={(e) => updateFilter('accessType', e.target.value as AccessType | 'all')}
            className="cn-input"
            style={{ padding: '7px 10px', fontSize: 12.5 }}
          >
            <option value="all">All Access</option>
            <option value="public">Public</option>
            <option value="customer-only">Customer Only</option>
            <option value="appointment">Appointment</option>
          </select>
        </div>
      </div>

      {/* Filter summary status line */}
      <div className="flex items-center justify-between gap-2 text-xs text-slate-600">
        <span>
          Showing{' '}
          <strong className="cn-num text-slate-900 font-semibold">{filteredCount}</strong> of{' '}
          <span className="cn-num">{totalCount}</span>{' '}
          {discoveryMode === 'community' ? 'community' : 'demo'} chargers
        </span>

        {active && (
          <button
            type="button"
            onClick={onReset}
            className="text-green-800 hover:text-green-900 font-semibold hover:underline cursor-pointer shrink-0"
          >
            Reset Filters
          </button>
        )}
      </div>
    </div>
  )
}
