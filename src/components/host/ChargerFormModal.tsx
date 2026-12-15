import { useState } from 'react'
import { createPortal } from 'react-dom'
import { supabase } from '../../supabaseClient'
import type { OwnerChargerRow, ChargerFormValues, ConnectorType, CurrentType, AccessType, EquipmentStatus, PricingUnit } from '../../types/charger'

interface ChargerFormModalProps {
  isOpen: boolean
  onClose: () => void
  initialData?: OwnerChargerRow | null
  onSuccess: () => void
}

const DEFAULT_FORM: ChargerFormValues = {
  name: '',
  city: 'Islamabad',
  area: '',
  exact_lat: 33.7297,
  exact_lng: 73.0746,
  exact_address: '',
  connector: 'Type 2',
  current_type: 'AC',
  power_kw: 22,
  access_type: 'public',
  pricing_rate: 80,
  pricing_unit: 'kWh',
  parking_fee: '',
  session_fee: '',
  public_access_instructions: '',
  private_access_instructions: '',
  status: 'operational',
}

export default function ChargerFormModal({
  isOpen,
  onClose,
  initialData,
  onSuccess,
}: ChargerFormModalProps) {
  const [values, setValues] = useState<ChargerFormValues>(() => {
    if (!initialData) return DEFAULT_FORM
    return {
      name: initialData.name,
      city: initialData.city,
      area: initialData.area,
      exact_lat: Number(initialData.exact_lat),
      exact_lng: Number(initialData.exact_lng),
      exact_address: initialData.exact_address,
      connector: initialData.connector,
      current_type: initialData.current_type,
      power_kw: Number(initialData.power_kw),
      access_type: initialData.access_type,
      pricing_rate: Number(initialData.pricing_rate),
      pricing_unit: initialData.pricing_unit,
      parking_fee: initialData.parking_fee || '',
      session_fee: initialData.session_fee || '',
      public_access_instructions: initialData.public_access_instructions || '',
      private_access_instructions: initialData.private_access_instructions || '',
      status: initialData.status,
    }
  })
  const [loading, setLoading] = useState(false)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const [conflictDetected, setConflictDetected] = useState(false)
  const [currentVersion, setCurrentVersion] = useState<number>(() => initialData?.version ?? 1)

  if (!isOpen) return null

  const isEditing = Boolean(initialData)

  async function handleReloadLatest() {
    if (!initialData) return
    setLoading(true)
    setErrorMsg(null)
    try {
      const { data, error } = await supabase
        .from('chargers')
        .select('*')
        .eq('id', initialData.id)
        .single()

      if (error || !data) {
        throw new Error(error?.message || 'Failed to reload listing')
      }

      const fresh = data as OwnerChargerRow
      setCurrentVersion(fresh.version)
      setConflictDetected(false)
      setErrorMsg(`Listing reloaded to latest version (v${fresh.version}). You may now re-apply your changes.`)
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to reload listing')
    } finally {
      setLoading(false)
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    setLoading(true)
    setErrorMsg(null)
    setConflictDetected(false)

    // Basic client validation
    if (!values.name.trim() || values.name.trim().length < 3) {
      setErrorMsg('Name must be at least 3 characters.')
      setLoading(false)
      return
    }
    if (!values.area.trim()) {
      setErrorMsg('Area / neighborhood is required.')
      setLoading(false)
      return
    }
    if (!values.exact_address.trim() || values.exact_address.trim().length < 5) {
      setErrorMsg('Exact address must be at least 5 characters.')
      setLoading(false)
      return
    }
    if (values.exact_lat < 33.4 || values.exact_lat > 33.9) {
      setErrorMsg('Exact latitude must be between 33.400000 and 33.900000 (Islamabad/Rawalpindi).')
      setLoading(false)
      return
    }
    if (values.exact_lng < 72.8 || values.exact_lng > 73.3) {
      setErrorMsg('Exact longitude must be between 72.800000 and 73.300000 (Islamabad/Rawalpindi).')
      setLoading(false)
      return
    }

    try {
      if (isEditing && initialData) {
        // Update via RPC
        const { data, error } = await supabase.rpc('update_charger', {
          p_charger_id: initialData.id,
          p_expected_version: currentVersion,
          p_name: values.name.trim(),
          p_city: values.city,
          p_area: values.area.trim(),
          p_exact_lat: values.exact_lat,
          p_exact_lng: values.exact_lng,
          p_exact_address: values.exact_address.trim(),
          p_connector: values.connector,
          p_current_type: values.current_type,
          p_power_kw: values.power_kw,
          p_access_type: values.access_type,
          p_pricing_rate: values.pricing_rate,
          p_pricing_unit: values.pricing_unit,
          p_parking_fee: values.parking_fee.trim() || null,
          p_session_fee: values.session_fee.trim() || null,
          p_public_access_instructions: values.public_access_instructions.trim(),
          p_private_access_instructions: values.private_access_instructions.trim(),
          p_status: values.status,
        })

        if (error) {
          if (error.message.includes('Version mismatch')) {
            setConflictDetected(true)
            setErrorMsg(
              'Conflict Detected: This listing has been modified concurrently in another session. Your unsaved edits are preserved below. Please reload the latest version to review changes.'
            )
            return
          }
          throw new Error(error.message)
        }

        const res = data as { demoted?: boolean; state?: string }
        if (res?.demoted) {
          alert('Note: Material changes demoted this listing to Pending Review. It has been temporarily unpublished from Community Discovery until re-approved.')
        }
      } else {
        // Create draft via RPC
        const { error } = await supabase.rpc('create_charger_draft', {
          p_name: values.name.trim(),
          p_city: values.city,
          p_area: values.area.trim(),
          p_exact_lat: values.exact_lat,
          p_exact_lng: values.exact_lng,
          p_exact_address: values.exact_address.trim(),
          p_connector: values.connector,
          p_current_type: values.current_type,
          p_power_kw: values.power_kw,
          p_access_type: values.access_type,
          p_pricing_rate: values.pricing_rate,
          p_pricing_unit: values.pricing_unit,
          p_parking_fee: values.parking_fee.trim() || null,
          p_session_fee: values.session_fee.trim() || null,
          p_public_access_instructions: values.public_access_instructions.trim(),
          p_private_access_instructions: values.private_access_instructions.trim(),
        })

        if (error) {
          throw new Error(error.message)
        }
      }

      onSuccess()
      onClose()
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'An unexpected error occurred')
    } finally {
      setLoading(false)
    }
  }

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="charger-form-title"
      className="fixed inset-0 z-[2000] flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs overflow-y-auto"
    >
      <div
        className="w-full max-w-2xl bg-white rounded-2xl shadow-xl border border-gray-200 overflow-hidden my-auto max-h-[90vh] flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Modal Header */}
        <div className="bg-gray-900 text-white p-4 md:p-5 flex items-start justify-between gap-3 shrink-0">
          <div>
            <h2 id="charger-form-title" className="text-lg md:text-xl font-bold">
              {isEditing ? `Edit Listing: ${initialData?.name}` : 'Create New Charger Draft'}
            </h2>
            <p className="text-xs text-gray-400 mt-0.5">
              {isEditing ? `Version v${currentVersion} · Current state: ${initialData?.state}` : 'New listings start as drafts before review submission'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-gray-400 hover:text-white p-1 rounded-lg text-lg leading-none"
            aria-label="Close modal"
          >
            ✕
          </button>
        </div>

        {/* Scrollable Form Body */}
        <form onSubmit={handleSubmit} className="p-4 md:p-6 overflow-y-auto space-y-6 text-sm flex-1">
          {/* Conflict Alert Banner */}
          {conflictDetected && (
            <div className="bg-amber-50 border-2 border-amber-500 rounded-xl p-4 text-amber-900 space-y-2">
              <div className="flex items-center gap-2 font-bold text-sm">
                <span>⚠️</span> Stale Version Conflict Detected
              </div>
              <p className="text-xs text-amber-800">
                Another user or session saved a newer revision of this listing while you were editing.
                Your unsaved changes are preserved in the form fields below.
              </p>
              <div className="pt-2 flex gap-3">
                <button
                  type="button"
                  onClick={handleReloadLatest}
                  disabled={loading}
                  className="bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold px-3 py-1.5 rounded-lg transition-colors"
                >
                  {loading ? 'Reloading...' : 'Reload Latest Version (v' + (currentVersion + 1) + ')'}
                </button>
              </div>
            </div>
          )}

          {/* General Error Display */}
          {errorMsg && !conflictDetected && (
            <div className="bg-red-50 border border-red-300 rounded-xl p-3 text-red-800 text-xs">
              {errorMsg}
            </div>
          )}

          {/* Approved Listing Material Edit Notice */}
          {isEditing && initialData?.state === 'approved' && (
            <div className="bg-blue-50 border border-blue-200 rounded-xl p-3 text-blue-900 text-xs">
              ℹ️ <strong>Material Edit Notice:</strong> Saving changes to hardware specs, location, or pricing
              will automatically return this listing to <strong>Pending Review</strong> and unpublish it from public discovery until re-approved.
            </div>
          )}

          {/* ════════ SECTION 1: PUBLIC SPECIFICATIONS ════════ */}
          <div className="space-y-4">
            <div className="border-b border-gray-200 pb-2">
              <h3 className="font-bold text-gray-900 text-sm flex items-center gap-1.5">
                <span>🌐</span> Public Specifications
              </h3>
              <p className="text-xs text-gray-500">
                Visible to all users in Community Discovery once approved.
              </p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-semibold text-gray-700 mb-1">
                  Listing Name *
                </label>
                <input
                  type="text"
                  required
                  maxLength={100}
                  value={values.name}
                  onChange={(e) => setValues({ ...values, name: e.target.value })}
                  placeholder="e.g. F-6 Executive Fast Charger"
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-green-600 outline-none text-xs"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-gray-700 mb-1">
                  City *
                </label>
                <select
                  value={values.city}
                  onChange={(e) => setValues({ ...values, city: e.target.value as 'Islamabad' | 'Rawalpindi' })}
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-green-600 outline-none text-xs bg-white"
                >
                  <option value="Islamabad">Islamabad</option>
                  <option value="Rawalpindi">Rawalpindi</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-semibold text-gray-700 mb-1">
                  Area / Neighborhood *
                </label>
                <input
                  type="text"
                  required
                  maxLength={100}
                  value={values.area}
                  onChange={(e) => setValues({ ...values, area: e.target.value })}
                  placeholder="e.g. F-6 Markaz or Bahria Phase 4"
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-green-600 outline-none text-xs"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-gray-700 mb-1">
                  Connector Standard *
                </label>
                <select
                  value={values.connector}
                  onChange={(e) => setValues({ ...values, connector: e.target.value as ConnectorType })}
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-green-600 outline-none text-xs bg-white"
                >
                  <option value="Type 2">Type 2</option>
                  <option value="CCS2">CCS2</option>
                  <option value="CHAdeMO">CHAdeMO</option>
                  <option value="GB/T">GB/T</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-semibold text-gray-700 mb-1">
                  Current Type &amp; Power (kW) *
                </label>
                <div className="flex gap-2">
                  <select
                    value={values.current_type}
                    onChange={(e) => setValues({ ...values, current_type: e.target.value as CurrentType })}
                    className="w-1/3 px-2 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-green-600 outline-none text-xs bg-white"
                  >
                    <option value="AC">AC</option>
                    <option value="DC">DC</option>
                  </select>
                  <input
                    type="number"
                    step="0.1"
                    min="1.0"
                    max="350.0"
                    required
                    value={values.power_kw}
                    onChange={(e) => setValues({ ...values, power_kw: parseFloat(e.target.value) || 0 })}
                    className="w-2/3 px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-green-600 outline-none text-xs"
                    placeholder="kW (1 - 350)"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-gray-700 mb-1">
                  Access Type *
                </label>
                <select
                  value={values.access_type}
                  onChange={(e) => setValues({ ...values, access_type: e.target.value as AccessType })}
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-green-600 outline-none text-xs bg-white"
                >
                  <option value="public">Public</option>
                  <option value="customer-only">Customer Only</option>
                  <option value="appointment">Appointment</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-semibold text-gray-700 mb-1">
                  Charging Rate (PKR) &amp; Unit *
                </label>
                <div className="flex gap-2">
                  <input
                    type="number"
                    step="0.5"
                    min="0"
                    required
                    value={values.pricing_rate}
                    onChange={(e) => setValues({ ...values, pricing_rate: parseFloat(e.target.value) || 0 })}
                    className="w-2/3 px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-green-600 outline-none text-xs"
                    placeholder="Rate"
                  />
                  <select
                    value={values.pricing_unit}
                    onChange={(e) => setValues({ ...values, pricing_unit: e.target.value as PricingUnit })}
                    className="w-1/3 px-2 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-green-600 outline-none text-xs bg-white"
                  >
                    <option value="kWh">per kWh</option>
                    <option value="hour">per hour</option>
                  </select>
                </div>
              </div>

              {isEditing ? (
                <div>
                  <label htmlFor="form-equipment-status" className="block text-xs font-semibold text-gray-700 mb-1">
                    Equipment Status *
                  </label>
                  <select
                    id="form-equipment-status"
                    value={values.status}
                    onChange={(e) => setValues({ ...values, status: e.target.value as EquipmentStatus })}
                    className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-green-600 outline-none text-xs bg-white"
                  >
                    <option value="operational">Operational</option>
                    <option value="degraded">Degraded</option>
                    <option value="maintenance">Maintenance</option>
                    <option value="unknown">Unknown</option>
                  </select>
                </div>
              ) : (
                <div className="bg-gray-50 p-2.5 rounded-lg border border-gray-200">
                  <span className="block text-xs font-semibold text-gray-700 mb-0.5">
                    Equipment Status
                  </span>
                  <div className="flex flex-col gap-1 text-xs text-gray-600">
                    <span className="self-start px-2 py-0.5 rounded-full bg-gray-200 text-gray-700 text-[11px] font-semibold">
                      Unknown
                    </span>
                    <span className="text-[11px] text-gray-500 leading-relaxed">
                      Unknown. Hosts can report equipment status after creating the draft. Listing review does not verify equipment condition.
                    </span>
                  </div>
                </div>
              )}

              <div>
                <label className="block text-xs font-semibold text-gray-700 mb-1">
                  Parking Fee (optional)
                </label>
                <input
                  type="text"
                  value={values.parking_fee}
                  onChange={(e) => setValues({ ...values, parking_fee: e.target.value })}
                  placeholder="e.g. Free for 1 hour, then 100 PKR"
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-green-600 outline-none text-xs"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-gray-700 mb-1">
                  Session Fee (optional)
                </label>
                <input
                  type="text"
                  value={values.session_fee}
                  onChange={(e) => setValues({ ...values, session_fee: e.target.value })}
                  placeholder="e.g. None"
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-green-600 outline-none text-xs"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-gray-700 mb-1">
                Public Access Instructions
              </label>
              <textarea
                rows={2}
                maxLength={300}
                value={values.public_access_instructions}
                onChange={(e) => setValues({ ...values, public_access_instructions: e.target.value })}
                placeholder="e.g. Dedicated EV parking spot near main entrance. Open 24/7."
                className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-green-600 outline-none text-xs"
              />
              <p className="text-[11px] text-amber-700 mt-1">
                ⚠️ <strong>Privacy Warning:</strong> Do NOT put your personal phone number, private house address, or gate pin here. Public instructions are visible to all users.
              </p>
            </div>
          </div>

          {/* ════════ SECTION 2: PRIVATE LOCATION & ACCESS (HOST ONLY) ════════ */}
          <div className="p-4 bg-indigo-50/70 border border-indigo-200 rounded-xl space-y-4">
            <div className="border-b border-indigo-200 pb-2">
              <h3 className="font-bold text-indigo-950 text-sm flex items-center gap-1.5">
                <span>🔒</span> Confidential Host Details
              </h3>
              <p className="text-xs text-indigo-800 mt-0.5">
                Stored privately. Only visible to you and assigned platform reviewers.
                Public map pins display approximate neighbourhood locations generated by the database.
              </p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-semibold text-gray-800 mb-1">
                  Exact Latitude * (33.400000 - 33.900000)
                </label>
                <input
                  type="number"
                  step="0.000001"
                  min="33.400000"
                  max="33.900000"
                  required
                  value={values.exact_lat}
                  onChange={(e) => setValues({ ...values, exact_lat: parseFloat(e.target.value) || 0 })}
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-indigo-600 outline-none text-xs bg-white"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-gray-800 mb-1">
                  Exact Longitude * (72.800000 - 73.300000)
                </label>
                <input
                  type="number"
                  step="0.000001"
                  min="72.800000"
                  max="73.300000"
                  required
                  value={values.exact_lng}
                  onChange={(e) => setValues({ ...values, exact_lng: parseFloat(e.target.value) || 0 })}
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-indigo-600 outline-none text-xs bg-white"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-gray-800 mb-1">
                Exact Physical Address *
              </label>
              <input
                type="text"
                required
                maxLength={300}
                value={values.exact_address}
                onChange={(e) => setValues({ ...values, exact_address: e.target.value })}
                placeholder="e.g. House 42, Street 18, Sector F-6/2"
                className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-indigo-600 outline-none text-xs bg-white"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-gray-800 mb-1">
                Private Access Instructions (Optional)
              </label>
              <textarea
                rows={2}
                maxLength={300}
                value={values.private_access_instructions}
                onChange={(e) => setValues({ ...values, private_access_instructions: e.target.value })}
                placeholder="e.g. Gate code is 9876. Contact Ali at 0300-XXXXXXX if gate is locked."
                className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-indigo-600 outline-none text-xs bg-white"
              />
            </div>
          </div>

          {/* Modal Footer Controls */}
          <div className="pt-4 border-t border-gray-200 flex items-center justify-end gap-3 shrink-0">
            <button
              type="button"
              onClick={onClose}
              disabled={loading}
              className="px-4 py-2 border border-gray-300 rounded-lg text-xs font-medium text-gray-700 hover:bg-gray-50 transition-colors"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={loading || conflictDetected}
              className="px-5 py-2 bg-green-700 hover:bg-green-800 disabled:opacity-50 text-white rounded-lg text-xs font-bold transition-colors flex items-center gap-2"
            >
              {loading ? (
                <>
                  <span className="w-3.5 h-3.5 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                  Saving...
                </>
              ) : isEditing ? (
                'Save Changes'
              ) : (
                'Create Charger Draft'
              )}
            </button>
          </div>
        </form>
      </div>
    </div>,
    document.body
  )
}
