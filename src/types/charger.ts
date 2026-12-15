// ── Charger Data & Filter Types for Phase 2B ─────────────────────────────────

export type ConnectorType = 'CCS2' | 'Type 2' | 'CHAdeMO' | 'GB/T'
export type CurrentType = 'AC' | 'DC'
export type AccessType = 'public' | 'customer-only' | 'appointment'
export type EquipmentStatus = 'operational' | 'degraded' | 'maintenance' | 'unknown'
export type PricingUnit = 'kWh' | 'hour'
export type ListingState = 'draft' | 'pending_review' | 'approved' | 'withdrawn'

export interface Pricing {
  rate: number
  currency: 'PKR'
  unit: PricingUnit
  parkingFee: string | null
  sessionFee: string | null
}

export interface StatusReport {
  status: EquipmentStatus
  source: string
  /** ISO 8601 string or null when unrecorded */
  reportedAt: string | null
}

export interface Charger {
  id: string
  name: string
  area: string
  city: 'Islamabad' | 'Rawalpindi'
  lat: number
  lng: number
  connector: ConnectorType
  currentType: CurrentType
  powerKw: number
  accessType: AccessType
  pricing: Pricing
  accessInstructions: string
  statusReport: StatusReport
  isDemo: boolean
  isApproximateLocation?: boolean
  updatedAt?: string
}

export interface ChargerFilters {
  query: string
  connector: ConnectorType | 'all'
  currentType: CurrentType | 'all'
  minPowerKw: number | 'all'
  accessType: AccessType | 'all'
}

export interface FreshnessEvaluatedStatus {
  effectiveStatus: EquipmentStatus
  isStale: boolean
  displayStatus: string
  badgeBg: string
  badgeText: string
  reason: string
}

// ── Phase 2B Supabase Database Entity Types ───────────────────────────────────

/** Public sanitized listing from public_chargers view */
export interface PublicChargerRow {
  id: string
  name: string
  city: 'Islamabad' | 'Rawalpindi'
  area: string
  approx_lat: number
  approx_lng: number
  connector: ConnectorType
  current_type: CurrentType
  power_kw: number
  access_type: AccessType
  pricing_currency: 'PKR'
  pricing_rate: number
  pricing_unit: PricingUnit
  parking_fee: string | null
  session_fee: string | null
  public_access_instructions: string
  status: EquipmentStatus
  status_source: string
  status_reported_at: string | null
  updated_at: string
}

/** Full host-owned listing from chargers table */
export interface OwnerChargerRow {
  id: string
  owner_id: string
  version: number
  name: string
  city: 'Islamabad' | 'Rawalpindi'
  area: string
  approx_lat: number
  approx_lng: number
  exact_lat: number
  exact_lng: number
  exact_address: string
  connector: ConnectorType
  current_type: CurrentType
  power_kw: number
  access_type: AccessType
  pricing_currency: 'PKR'
  pricing_rate: number
  pricing_unit: PricingUnit
  parking_fee: string | null
  session_fee: string | null
  public_access_instructions: string
  private_access_instructions: string
  status: EquipmentStatus
  status_source: string
  status_reported_at: string | null
  state: ListingState
  rejection_reason: string | null
  reviewed_by: string | null
  reviewed_at: string | null
  created_at: string
  updated_at: string
}

/** Form state for creating or editing a listing */
export interface ChargerFormValues {
  name: string
  city: 'Islamabad' | 'Rawalpindi'
  area: string
  exact_lat: number
  exact_lng: number
  exact_address: string
  connector: ConnectorType
  current_type: CurrentType
  power_kw: number
  access_type: AccessType
  pricing_rate: number
  pricing_unit: PricingUnit
  parking_fee: string
  session_fee: string
  public_access_instructions: string
  private_access_instructions: string
  status: EquipmentStatus
}

/** Phase 3: Host availability window record from public.charger_availability_windows */
export interface ChargerAvailabilityWindow {
  id: string
  charger_id: string
  start_time: string
  end_time: string
  created_at: string
}

/** Phase 3: Booking lifecycle states */
export type BookingState =
  | 'requested'
  | 'accepted'
  | 'declined'
  | 'cancelled_by_driver'
  | 'cancelled_by_driver_late'
  | 'cancelled_by_host'
  | 'cancelled_after_checkin'
  | 'expired'
  | 'checked_in'
  | 'completed'
  | 'ended_unconfirmed'

/** Phase 3: Booking record from public.bookings */
export interface Booking {
  id: string
  charger_id: string
  charger_version: number
  driver_id: string
  host_id: string
  version: number
  idempotency_key: string
  start_time: string
  end_time: string
  state: BookingState
  pricing_currency: string
  pricing_rate: number
  pricing_unit: PricingUnit
  parking_fee: string | null
  session_fee: string | null
  estimated_total: number | null
  expires_at: string
  cancellation_reason: string | null
  checked_in_at: string | null
  completed_at: string | null
  created_at: string
  updated_at: string
}
