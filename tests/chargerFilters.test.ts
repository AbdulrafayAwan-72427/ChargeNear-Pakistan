import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { DEMO_CHARGERS } from '../src/data/demoChargers.ts'
import {
  filterChargers,
  evaluateStatusFreshness,
  getDefaultFilters,
  hasActiveFilters,
} from '../src/utils/chargerFilters.ts'
import type { ChargerFilters, StatusReport } from '../src/types/charger.ts'

describe('Charger Filtering Logic', () => {
  test('Search with mixed case and leading/trailing whitespace matches name, area, or city', () => {
    // Mixed case and spaces around Islamabad
    const filters1: ChargerFilters = {
      ...getDefaultFilters(),
      query: '   IsLaMaBaD   ',
    }
    const results1 = filterChargers(DEMO_CHARGERS, filters1)
    assert.equal(results1.length, 4)
    results1.forEach((c) => assert.equal(c.city, 'Islamabad'))

    // Search by area with whitespace
    const filters2: ChargerFilters = {
      ...getDefaultFilters(),
      query: '  bLuE  aReA ',
    }
    const results2 = filterChargers(DEMO_CHARGERS, filters2)
    assert.equal(results2.length, 1)
    assert.equal(results2[0].id, 'demo-isb-blue-area')

    // Search by city Rawalpindi
    const filters3: ChargerFilters = {
      ...getDefaultFilters(),
      query: 'RAWALPINDI',
    }
    const results3 = filterChargers(DEMO_CHARGERS, filters3)
    assert.equal(results3.length, 2)
    results3.forEach((c) => assert.equal(c.city, 'Rawalpindi'))
  })

  test('Combined filters use strict AND logic', () => {
    // Filter: DC + CCS2 + minPower 100 kW
    const filters: ChargerFilters = {
      ...getDefaultFilters(),
      currentType: 'DC',
      connector: 'CCS2',
      minPowerKw: 100,
    }
    const results = filterChargers(DEMO_CHARGERS, filters)
    assert.equal(results.length, 1)
    assert.equal(results[0].id, 'demo-rwp-bahria')
    assert.equal(results[0].powerKw, 120)
    assert.equal(results[0].connector, 'CCS2')
    assert.equal(results[0].currentType, 'DC')
  })

  test('Combined filters: AC + Type 2 + Public', () => {
    const filters: ChargerFilters = {
      ...getDefaultFilters(),
      currentType: 'AC',
      connector: 'Type 2',
      accessType: 'public',
    }
    const results = filterChargers(DEMO_CHARGERS, filters)
    assert.equal(results.length, 1)
    assert.equal(results[0].id, 'demo-isb-f6')
  })

  test('Zero results when contradictory or unmatched criteria are combined', () => {
    // AC with CCS2 connector does not exist in dataset
    const filters: ChargerFilters = {
      ...getDefaultFilters(),
      currentType: 'AC',
      connector: 'CCS2',
    }
    const results = filterChargers(DEMO_CHARGERS, filters)
    assert.equal(results.length, 0)

    // Unmatched search term
    const filtersSearch: ChargerFilters = {
      ...getDefaultFilters(),
      query: 'Peshawar NonExistent Station',
    }
    const resultsSearch = filterChargers(DEMO_CHARGERS, filtersSearch)
    assert.equal(resultsSearch.length, 0)
  })

  test('Reset returns all demo chargers', () => {
    const defaultFilters = getDefaultFilters()
    assert.equal(hasActiveFilters(defaultFilters), false)
    const allResults = filterChargers(DEMO_CHARGERS, defaultFilters)
    assert.equal(allResults.length, DEMO_CHARGERS.length)
  })
})

describe('Demo Freshness Evaluation Rule (24-hour limit)', () => {
  const fixedNow = new Date('2026-11-16T22:00:00+05:00')

  test('Fresh report within 24 hours retains reported status', () => {
    const freshReport: StatusReport = {
      status: 'operational',
      source: 'Host report',
      reportedAt: '2026-11-16T20:00:00+05:00', // 2 hours ago
    }
    const evaluated = evaluateStatusFreshness(freshReport, fixedNow)
    assert.equal(evaluated.effectiveStatus, 'operational')
    assert.equal(evaluated.isStale, false)
    assert.equal(evaluated.displayStatus, 'Operational')
  })

  test('Stale report older than 24 hours degrades to Unknown', () => {
    const staleReport: StatusReport = {
      status: 'operational',
      source: 'Host report',
      reportedAt: '2026-11-14T10:00:00+05:00', // ~60 hours ago
    }
    const evaluated = evaluateStatusFreshness(staleReport, fixedNow)
    assert.equal(evaluated.effectiveStatus, 'unknown')
    assert.equal(evaluated.isStale, true)
    assert.match(evaluated.displayStatus, /Unknown/i)
    assert.match(evaluated.reason, />24h freshness limit/)
  })

  test('Missing timestamp degrades to Unknown', () => {
    const missingReport: StatusReport = {
      status: 'operational',
      source: 'Unverified report',
      reportedAt: null,
    }
    const evaluated = evaluateStatusFreshness(missingReport, fixedNow)
    assert.equal(evaluated.effectiveStatus, 'unknown')
    assert.equal(evaluated.isStale, true)
    assert.equal(evaluated.displayStatus, 'Unknown (Missing timestamp)')
  })

  test('Unparseable timestamp degrades to Unknown', () => {
    const badReport: StatusReport = {
      status: 'operational',
      source: 'Corrupted source',
      reportedAt: 'invalid-date-string',
    }
    const evaluated = evaluateStatusFreshness(badReport, fixedNow)
    assert.equal(evaluated.effectiveStatus, 'unknown')
    assert.equal(evaluated.isStale, true)
    assert.equal(evaluated.displayStatus, 'Unknown (Invalid timestamp)')
  })
})
