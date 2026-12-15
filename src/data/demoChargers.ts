import type { Charger } from '../types/charger'

/**
 * Phase 2A Demonstration Chargers
 *
 * NOTE: These are typed local demonstration fixtures covering Islamabad and
 * Rawalpindi. Coordinates correspond to realistic public commercial areas, but
 * all charger availability, hardware specifications, and rates are strictly
 * fictional demonstration data. Do NOT use this data for real vehicle navigation.
 */
export const DEMO_CHARGERS: Charger[] = [
  {
    id: 'demo-isb-f6',
    name: '[DEMO] F-6 Markaz Hub',
    area: 'F-6 Markaz',
    city: 'Islamabad',
    lat: 33.7294,
    lng: 73.0917,
    connector: 'Type 2',
    currentType: 'AC',
    powerKw: 22,
    accessType: 'public',
    pricing: {
      rate: 80,
      currency: 'PKR',
      unit: 'kWh',
      parkingFee: 'Free parking for 2 hours during active charging',
      sessionFee: null,
    },
    accessInstructions: 'Located in the underground basement parking near pillar B3. Security guard will validate parking ticket.',
    statusReport: {
      status: 'operational',
      source: 'Host self-report (DEMO)',
      reportedAt: '2026-11-16T20:30:00+05:00', // Fresh report (< 2 hours ago)
    },
    isDemo: true,
  },
  {
    id: 'demo-isb-blue-area',
    name: '[DEMO] Blue Area Fast Charger',
    area: 'Blue Area',
    city: 'Islamabad',
    lat: 33.7196,
    lng: 73.0699,
    connector: 'CCS2',
    currentType: 'DC',
    powerKw: 60,
    accessType: 'public',
    pricing: {
      rate: 110,
      currency: 'PKR',
      unit: 'kWh',
      parkingFee: 'PKR 50/hour public municipal parking',
      sessionFee: 'PKR 150 connection fee (DEMO)',
    },
    accessInstructions: 'Direct street access on Jinnah Avenue service road, opposite commercial bank plaza.',
    statusReport: {
      status: 'operational',
      source: 'Community driver check-in (DEMO)',
      reportedAt: '2026-11-16T21:15:00+05:00', // Fresh report (< 1 hour ago)
    },
    isDemo: true,
  },
  {
    id: 'demo-rwp-saddar',
    name: '[DEMO] Saddar Metro EV Point',
    area: 'Saddar',
    city: 'Rawalpindi',
    lat: 33.599,
    lng: 73.0511,
    connector: 'Type 2',
    currentType: 'AC',
    powerKw: 7.4,
    accessType: 'appointment',
    pricing: {
      rate: 350,
      currency: 'PKR',
      unit: 'hour', // Hourly rate! Distinct from per-kWh
      parkingFee: 'Included in hourly charging rate',
      sessionFee: null,
    },
    accessInstructions: 'Behind Saddar Commercial Center. Pre-booking approval required with plaza supervisor.',
    statusReport: {
      status: 'operational',
      source: 'Host self-report (DEMO)',
      reportedAt: '2026-11-12T09:00:00+05:00', // Stale report (> 4 days ago; evaluates to Unknown)
    },
    isDemo: true,
  },
  {
    id: 'demo-isb-g11',
    name: '[DEMO] G-11 Arcade DC Station',
    area: 'G-11 Markaz',
    city: 'Islamabad',
    lat: 33.6702,
    lng: 73.0034,
    connector: 'CHAdeMO',
    currentType: 'DC',
    powerKw: 50,
    accessType: 'customer-only',
    pricing: {
      rate: 95,
      currency: 'PKR',
      unit: 'kWh',
      parkingFee: 'Free for verified store customers',
      sessionFee: null,
    },
    accessInstructions: 'G-11 shopping mall customer parking lot, aisle 4.',
    statusReport: {
      status: 'degraded',
      source: 'Telemetry status alert (DEMO)',
      reportedAt: '2026-11-16T18:00:00+05:00', // Fresh degraded report (< 4 hours ago)
    },
    isDemo: true,
  },
  {
    id: 'demo-rwp-bahria',
    name: '[DEMO] Bahria Town Phase 4 Hub',
    area: 'Bahria Town Phase 4',
    city: 'Rawalpindi',
    lat: 33.5601,
    lng: 73.1095,
    connector: 'CCS2',
    currentType: 'DC',
    powerKw: 120,
    accessType: 'public',
    pricing: {
      rate: 130,
      currency: 'PKR',
      unit: 'kWh',
      parkingFee: 'Free outdoor parking bay',
      sessionFee: 'PKR 100 connection fee (DEMO)',
    },
    accessInstructions: 'Main civic center boulevard, adjacent to commercial fuel station.',
    statusReport: {
      status: 'operational',
      source: 'Community driver check-in (DEMO)',
      reportedAt: '2026-11-16T21:45:00+05:00', // Fresh report (< 1 hour ago)
    },
    isDemo: true,
  },
  {
    id: 'demo-isb-i8',
    name: '[DEMO] I-8 Community AC Point',
    area: 'I-8 Markaz',
    city: 'Islamabad',
    lat: 33.6782,
    lng: 73.0768,
    connector: 'GB/T',
    currentType: 'AC',
    powerKw: 11,
    accessType: 'appointment',
    pricing: {
      rate: 75,
      currency: 'PKR',
      unit: 'kWh',
      parkingFee: 'Designated street charging slot (free)',
      sessionFee: null,
    },
    accessInstructions: 'Residential community center gate 2. Notify security upon arrival.',
    statusReport: {
      status: 'unknown',
      source: 'Unverified fixture entry (DEMO)',
      reportedAt: null, // Missing timestamp; evaluates to Unknown (Missing timestamp)
    },
    isDemo: true,
  },
]
