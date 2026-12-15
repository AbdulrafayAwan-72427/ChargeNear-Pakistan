import type {
  Charger,
  ChargerFilters,
  FreshnessEvaluatedStatus,
  StatusReport,
} from '../types/charger'

/**
 * Phase 2A Documented Demo Freshness Rule:
 * Any status report without a valid reportedAt timestamp, or with a timestamp
 * older than 24 hours (86,400,000 ms) relative to evaluation time, is considered
 * STALE. Stale status automatically falls back to 'unknown' with an explicit explanation.
 */
export const DEMO_FRESHNESS_MAX_AGE_MS = 24 * 60 * 60 * 1000 // 24 hours

export function getDefaultFilters(): ChargerFilters {
  return {
    query: '',
    connector: 'all',
    currentType: 'all',
    minPowerKw: 'all',
    accessType: 'all',
  }
}

export function hasActiveFilters(filters: ChargerFilters): boolean {
  return (
    filters.query.trim().length > 0 ||
    filters.connector !== 'all' ||
    filters.currentType !== 'all' ||
    filters.minPowerKw !== 'all' ||
    filters.accessType !== 'all'
  )
}

/**
 * Evaluates equipment status freshness dynamically against the evaluation time.
 * Missing or stale timestamps degrade to 'unknown' under the 24h demo rule.
 */
export function evaluateStatusFreshness(
  report: StatusReport,
  now: Date = new Date(),
): FreshnessEvaluatedStatus {
  if (!report.reportedAt) {
    return {
      effectiveStatus: 'unknown',
      isStale: true,
      displayStatus: 'Unknown (Missing timestamp)',
      badgeBg: 'bg-gray-100',
      badgeText: 'text-gray-700',
      reason: 'No report timestamp was recorded for this demonstration fixture.',
    }
  }

  const reportTime = new Date(report.reportedAt).getTime()
  if (Number.isNaN(reportTime)) {
    return {
      effectiveStatus: 'unknown',
      isStale: true,
      displayStatus: 'Unknown (Invalid timestamp)',
      badgeBg: 'bg-gray-100',
      badgeText: 'text-gray-700',
      reason: 'The timestamp recorded for this demonstration fixture could not be parsed.',
    }
  }

  const ageMs = now.getTime() - reportTime
  if (ageMs > DEMO_FRESHNESS_MAX_AGE_MS || ageMs < 0) {
    const hoursAgo = Math.max(0, Math.round(ageMs / (60 * 60 * 1000)))
    return {
      effectiveStatus: 'unknown',
      isStale: true,
      displayStatus: 'Unknown (Stale report)',
      badgeBg: 'bg-amber-100',
      badgeText: 'text-amber-800',
      reason: `Last reported ${hoursAgo} hours ago (>24h freshness limit). Status cannot be verified.`,
    }
  }

  switch (report.status) {
    case 'operational':
      return {
        effectiveStatus: 'operational',
        isStale: false,
        displayStatus: 'Operational',
        badgeBg: 'bg-green-100',
        badgeText: 'text-green-800',
        reason: 'Reported operational within the last 24 hours.',
      }
    case 'degraded':
      return {
        effectiveStatus: 'degraded',
        isStale: false,
        displayStatus: 'Degraded power',
        badgeBg: 'bg-amber-100',
        badgeText: 'text-amber-800',
        reason: 'Reported running at lower charging capacity or single port.',
      }
    case 'maintenance':
      return {
        effectiveStatus: 'maintenance',
        isStale: false,
        displayStatus: 'Under maintenance',
        badgeBg: 'bg-red-100',
        badgeText: 'text-red-800',
        reason: 'Reported offline for scheduled maintenance.',
      }
    case 'unknown':
    default:
      return {
        effectiveStatus: 'unknown',
        isStale: false,
        displayStatus: 'Unknown',
        badgeBg: 'bg-gray-100',
        badgeText: 'text-gray-700',
        reason: 'Reported status is unverified or unknown.',
      }
  }
}

/**
 * Filters chargers using strict AND logic across all specified filter criteria.
 * Search query matches charger name, area, or city (case-insensitive, whitespace-trimmed).
 */
export function filterChargers(chargers: Charger[], filters: ChargerFilters): Charger[] {
  const rawQuery = filters.query.trim().toLowerCase()
  // Collapse multiple whitespace characters into single spaces
  const normalizedQuery = rawQuery.replace(/\s+/g, ' ')
  const tokens = normalizedQuery.length > 0 ? normalizedQuery.split(' ') : []

  return chargers.filter((charger) => {
    // 1. Query search: matches name, area, or city.
    // Handles multi-word queries with arbitrary whitespace.
    if (tokens.length > 0) {
      const searchTarget = `${charger.name} ${charger.area} ${charger.city}`.toLowerCase()
      const allTokensMatch = tokens.every((token) => searchTarget.includes(token))
      if (!allTokensMatch) {
        return false
      }
    }

    // 2. Connector filter
    if (filters.connector !== 'all' && charger.connector !== filters.connector) {
      return false
    }

    // 3. Current type (AC/DC) filter
    if (filters.currentType !== 'all' && charger.currentType !== filters.currentType) {
      return false
    }

    // 4. Minimum power filter
    if (filters.minPowerKw !== 'all' && charger.powerKw < filters.minPowerKw) {
      return false
    }

    // 5. Access type filter
    if (filters.accessType !== 'all' && charger.accessType !== filters.accessType) {
      return false
    }

    return true
  })
}
