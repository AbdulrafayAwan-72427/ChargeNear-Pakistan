import type { Charger, PublicChargerRow } from '../types/charger'

/**
 * Maps a public_chargers row to the app's Charger format.
 * Ensures approximate coordinates are used and labels as non-demo community listing.
 */
export function mapPublicRowToCharger(row: PublicChargerRow): Charger {
  return {
    id: row.id,
    name: row.name,
    area: row.area,
    city: row.city,
    lat: Number(row.approx_lat),
    lng: Number(row.approx_lng),
    connector: row.connector,
    currentType: row.current_type,
    powerKw: Number(row.power_kw),
    accessType: row.access_type,
    pricing: {
      rate: Number(row.pricing_rate),
      currency: row.pricing_currency,
      unit: row.pricing_unit,
      parkingFee: row.parking_fee || null,
      sessionFee: row.session_fee || null,
    },
    accessInstructions: row.public_access_instructions || '',
    statusReport: {
      status: row.status,
      source: row.status_source,
      reportedAt: row.status_reported_at,
    },
    isDemo: false,
    isApproximateLocation: true,
    updatedAt: row.updated_at,
  }
}
