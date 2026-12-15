import { useState, useEffect, useCallback } from 'react'
import { Link } from 'react-router-dom'
import { supabase, isSupabaseConfigured, isTestBackend, backendName } from '../supabaseClient'
import { useAuth } from '../contexts/AuthContext'
import type { OwnerChargerRow, ListingState } from '../types/charger'
import ChargerFormModal from '../components/host/ChargerFormModal'
import AvailabilityModal from '../components/host/AvailabilityModal'
import HostBookingsModal from '../components/host/HostBookingsModal'

export default function MyChargersPage() {
  const { user } = useAuth()
  const [chargers, setChargers] = useState<OwnerChargerRow[]>([])
  const [loading, setLoading] = useState(true)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const [actionLoadingId, setActionLoadingId] = useState<string | null>(null)
  const [refreshTrigger, setRefreshTrigger] = useState(0)

  // Modal states
  const [isFormOpen, setIsFormOpen] = useState(false)
  const [editingCharger, setEditingCharger] = useState<OwnerChargerRow | null>(null)
  const [managingAvailabilityCharger, setManagingAvailabilityCharger] = useState<OwnerChargerRow | null>(null)
  const [managingBookingsChargerId, setManagingBookingsChargerId] = useState<string | null>(null)
  const [isBookingsModalOpen, setIsBookingsModalOpen] = useState(false)

  const triggerRefresh = useCallback(() => {
    setRefreshTrigger((prev) => prev + 1)
  }, [])

  useEffect(() => {
    let isMounted = true

    if (!user || !isSupabaseConfigured) {
      Promise.resolve().then(() => {
        if (isMounted) setLoading(false)
      })
      return
    }

    Promise.resolve().then(() => {
      if (isMounted) {
        setLoading(true)
        setErrorMsg(null)
      }
    })

    const loadData = async () => {
      try {
        const { data, error } = await supabase
          .from('chargers')
          .select('*')
          .order('created_at', { ascending: false })
        if (!isMounted) return
        if (error) {
          setErrorMsg(error.message)
        } else {
          setChargers((data as OwnerChargerRow[]) || [])
        }
      } catch (err: unknown) {
        if (!isMounted) return
        setErrorMsg(err instanceof Error ? err.message : 'Failed to load your chargers')
      } finally {
        if (isMounted) {
          setLoading(false)
        }
      }
    }
    void loadData()

    return () => {
      isMounted = false
    }
  }, [user, refreshTrigger])

  // Submit draft/withdrawn for review
  async function handleSubmitForReview(charger: OwnerChargerRow) {
    if (!confirm(`Submit "${charger.name}" for platform review? Once approved, it will be visible in Community Discovery.`)) {
      return
    }
    setActionLoadingId(charger.id)
    setErrorMsg(null)
    try {
      const { error } = await supabase.rpc('submit_charger_for_review', {
        p_charger_id: charger.id,
        p_expected_version: charger.version,
      })

      if (error) {
        throw new Error(error.message)
      }

      triggerRefresh()
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to submit listing for review')
    } finally {
      setActionLoadingId(null)
    }
  }

  // Withdraw approved/pending listing
  async function handleWithdraw(charger: OwnerChargerRow) {
    if (!confirm(`Are you sure you want to withdraw "${charger.name}"? It will be immediately removed from Community Discovery.`)) {
      return
    }
    setActionLoadingId(charger.id)
    setErrorMsg(null)
    try {
      const { error } = await supabase.rpc('withdraw_charger', {
        p_charger_id: charger.id,
        p_expected_version: charger.version,
      })

      if (error) {
        throw new Error(error.message)
      }

      triggerRefresh()
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to withdraw listing')
    } finally {
      setActionLoadingId(null)
    }
  }

  // Delete draft
  async function handleDeleteDraft(charger: OwnerChargerRow) {
    if (!confirm(`Permanently delete draft "${charger.name}"? This action cannot be undone.`)) {
      return
    }
    setActionLoadingId(charger.id)
    setErrorMsg(null)
    try {
      const { error } = await supabase.rpc('delete_charger_draft', {
        p_charger_id: charger.id,
        p_expected_version: charger.version,
      })

      if (error) {
        throw new Error(error.message)
      }

      triggerRefresh()
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to delete draft')
    } finally {
      setActionLoadingId(null)
    }
  }

  function getStateBadge(state: ListingState) {
    switch (state) {
      case 'approved':
        return (
          <span className="bg-green-100 text-green-800 border border-green-300 font-bold text-xs px-2.5 py-0.5 rounded-full inline-flex items-center gap-1">
            <span className="w-1.5 h-1.5 rounded-full bg-green-600" />
            Approved &amp; Published
          </span>
        )
      case 'pending_review':
        return (
          <span className="bg-amber-100 text-amber-900 border border-amber-300 font-bold text-xs px-2.5 py-0.5 rounded-full inline-flex items-center gap-1">
            <span className="w-1.5 h-1.5 rounded-full bg-amber-600 animate-pulse" />
            Pending Review
          </span>
        )
      case 'withdrawn':
        return (
          <span className="bg-gray-100 text-gray-700 border border-gray-300 font-semibold text-xs px-2.5 py-0.5 rounded-full inline-flex items-center gap-1">
            <span className="w-1.5 h-1.5 rounded-full bg-gray-500" />
            Withdrawn
          </span>
        )
      case 'draft':
      default:
        return (
          <span className="bg-slate-100 text-slate-800 border border-slate-300 font-semibold text-xs px-2.5 py-0.5 rounded-full inline-flex items-center gap-1">
            <span className="w-1.5 h-1.5 rounded-full bg-slate-500" />
            Draft
          </span>
        )
    }
  }

  return (
    <div className="flex-1 bg-gray-50 py-8 px-4 md:px-8">
      <div className="max-w-5xl mx-auto space-y-6">
        {/* Top Breadcrumb & Backend Badge */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-xs text-gray-500">
            <Link to="/dashboard" className="hover:text-gray-900">
              Dashboard
            </Link>
            <span>/</span>
            <span className="text-gray-900 font-medium">My Chargers</span>
          </div>

          {isTestBackend && (
            <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-purple-100 text-purple-900 border border-purple-200 text-xs font-semibold">
              <span>🧪</span>
              <span>Backend: {backendName}</span>
            </div>
          )}
        </div>

        {/* Page Header */}
        <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4 bg-white p-6 rounded-2xl border border-gray-200 shadow-xs">
          <div>
            <h1 className="text-xl md:text-2xl font-bold text-gray-900">My Chargers &amp; Listings</h1>
            <p className="text-xs md:text-sm text-gray-500 mt-1">
              Manage your EV charging locations, submit drafts for review, and control listing status.
            </p>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <button
              onClick={() => {
                setManagingBookingsChargerId(null)
                setIsBookingsModalOpen(true)
              }}
              className="bg-blue-700 hover:bg-blue-800 text-white font-bold text-xs px-4 py-2.5 rounded-xl shadow-xs transition-colors flex items-center gap-1.5"
            >
              <span>📋</span>
              <span>Manage Bookings</span>
            </button>

            <button
              onClick={() => {
                setEditingCharger(null)
                setIsFormOpen(true)
              }}
              className="bg-green-700 hover:bg-green-800 text-white font-bold text-xs px-4 py-2.5 rounded-xl shadow-xs transition-colors flex items-center gap-1.5"
            >
              <span className="text-base leading-none">+</span>
              <span>List a Charger</span>
            </button>
          </div>
        </div>

        {/* Error Alert */}
        {errorMsg && (
          <div className="bg-red-50 border border-red-300 rounded-xl p-4 text-red-900 text-xs flex items-start justify-between gap-2">
            <div>
              <strong className="block font-semibold">Action Failed:</strong>
              {errorMsg}
            </div>
            <button
              onClick={() => setErrorMsg(null)}
              className="text-red-700 font-bold hover:text-red-950 px-1"
            >
              ✕
            </button>
          </div>
        )}

        {/* Listings Content */}
        {loading ? (
          <div className="bg-white rounded-2xl border border-gray-200 p-12 text-center space-y-3">
            <div className="w-8 h-8 border-3 border-green-700/30 border-t-green-700 rounded-full animate-spin mx-auto" />
            <p className="text-xs text-gray-500 font-medium">Loading your listings...</p>
          </div>
        ) : chargers.length === 0 ? (
          <div className="bg-white rounded-2xl border border-gray-200 p-12 text-center space-y-4">
            <div className="w-12 h-12 bg-gray-100 rounded-full flex items-center justify-center mx-auto text-xl text-gray-400">
              ⚡
            </div>
            <div>
              <h3 className="text-sm font-bold text-gray-900">No charger listings yet</h3>
              <p className="text-xs text-gray-500 mt-1 max-w-sm mx-auto">
                Share your charging point with the Islamabad &amp; Rawalpindi EV community.
                Create your first draft to get started.
              </p>
            </div>
            <button
              onClick={() => {
                setEditingCharger(null)
                setIsFormOpen(true)
              }}
              className="bg-green-700 hover:bg-green-800 text-white font-bold text-xs px-4 py-2 rounded-lg transition-colors"
            >
              Create Draft Listing
            </button>
          </div>
        ) : (
          <div className="space-y-4">
            {chargers.map((c) => {
              const isActionRunning = actionLoadingId === c.id

              return (
                <div
                  key={c.id}
                  className="bg-white rounded-2xl border border-gray-200 p-5 md:p-6 shadow-xs space-y-4 transition-all hover:border-gray-300"
                >
                  {/* Top line: Name, state, version */}
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-3 border-b border-gray-100">
                    <div className="flex items-center gap-2 flex-wrap">
                      <h2 className="text-base font-bold text-gray-900">{c.name}</h2>
                      {getStateBadge(c.state)}
                      <span className="text-[11px] font-mono text-gray-400 bg-gray-50 px-1.5 py-0.5 rounded border border-gray-200">
                        v{c.version}
                      </span>
                    </div>

                    <span className="text-[11px] text-gray-400">
                      Updated {new Date(c.updated_at).toLocaleDateString('en-PK', { dateStyle: 'medium' })}
                    </span>
                  </div>

                  {/* Rejection Feedback Banner if present */}
                  {c.state === 'draft' && c.rejection_reason && (
                    <div className="bg-red-50 border border-red-200 rounded-xl p-3.5 text-xs text-red-900 space-y-1">
                      <div className="font-bold flex items-center gap-1.5 text-red-950">
                        <span>💬</span> Reviewer Feedback for Correction:
                      </div>
                      <p className="text-red-800 pl-5 italic">
                        &quot;{c.rejection_reason}&quot;
                      </p>
                      <p className="text-[11px] text-red-700 pl-5">
                        Please update your listing to address this feedback, then submit it for review again.
                      </p>
                    </div>
                  )}

                  {/* Specification details grid */}
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs bg-gray-50 p-3 rounded-xl border border-gray-100">
                    <div>
                      <span className="text-gray-400 block text-[10px] uppercase font-bold">Location</span>
                      <span className="font-semibold text-gray-800">{c.area}, {c.city}</span>
                    </div>
                    <div>
                      <span className="text-gray-400 block text-[10px] uppercase font-bold">Connector</span>
                      <span className="font-semibold text-gray-800">{c.connector} ({c.current_type})</span>
                    </div>
                    <div>
                      <span className="text-gray-400 block text-[10px] uppercase font-bold">Power</span>
                      <span className="font-semibold text-gray-800">{c.power_kw} kW</span>
                    </div>
                    <div>
                      <span className="text-gray-400 block text-[10px] uppercase font-bold">Pricing</span>
                      <span className="font-semibold text-gray-800">{c.pricing_currency} {c.pricing_rate}/{c.pricing_unit}</span>
                    </div>
                  </div>

                  {/* Confidential Private Details Preview (Owner view) */}
                  <div className="text-xs bg-indigo-50/60 p-3 rounded-xl border border-indigo-100 space-y-1">
                    <div className="font-semibold text-indigo-950 flex items-center gap-1.5 text-[11px]">
                      <span>🔒</span> Confidential Host Address (Hidden from public):
                    </div>
                    <p className="text-indigo-900 text-xs pl-4 font-mono">
                      {c.exact_address} · [{Number(c.exact_lat).toFixed(6)}, {Number(c.exact_lng).toFixed(6)}]
                    </p>
                    {c.private_access_instructions && (
                      <p className="text-indigo-800 text-[11px] pl-4 italic">
                        Private instructions: {c.private_access_instructions}
                      </p>
                    )}
                  </div>

                  {/* Action buttons footer */}
                  <div className="pt-2 flex flex-wrap items-center justify-between gap-3">
                    <div className="text-[11px] text-gray-500">
                      {c.state === 'approved' && (
                        <span className="text-green-700 font-medium">
                          ✓ Live on community map (approximate coordinates)
                        </span>
                      )}
                      {c.state === 'pending_review' && (
                        <span className="text-amber-800 font-medium">
                          ⏳ Waiting for reviewer evaluation
                        </span>
                      )}
                      {c.state === 'draft' && (
                        <span className="text-slate-600">
                          Draft not yet submitted
                        </span>
                      )}
                      {c.state === 'withdrawn' && (
                        <span className="text-gray-600">
                          Withdrawn from public discovery
                        </span>
                      )}
                      {c.state !== 'approved' && (
                        <span className="block text-[11px] text-gray-500 italic mt-0.5">
                          Availability scheduling requires listing approval first.
                        </span>
                      )}
                    </div>

                    <div className="flex items-center gap-2 flex-wrap">
                      {/* View Bookings Button (All listings with potential booking history) */}
                      <button
                        onClick={() => {
                          setManagingBookingsChargerId(c.id)
                          setIsBookingsModalOpen(true)
                        }}
                        disabled={isActionRunning}
                        className="px-3.5 py-1.5 bg-blue-50 hover:bg-blue-100 disabled:opacity-50 text-blue-900 border border-blue-200 rounded-lg text-xs font-bold transition-colors shadow-xs flex items-center gap-1.5"
                      >
                        <span>📋</span>
                        <span>Bookings</span>
                      </button>

                      {/* Manage Availability Button (Approved Only) */}
                      {c.state === 'approved' && (
                        <button
                          onClick={() => setManagingAvailabilityCharger(c)}
                          disabled={isActionRunning}
                          className="px-3.5 py-1.5 bg-emerald-700 hover:bg-emerald-800 disabled:opacity-50 text-white rounded-lg text-xs font-bold transition-colors shadow-xs flex items-center gap-1.5"
                        >
                          <span>📅</span>
                          <span>Manage Availability</span>
                        </button>
                      )}

                      {/* Edit Button */}
                      <button
                        onClick={() => {
                          setEditingCharger(c)
                          setIsFormOpen(true)
                        }}
                        disabled={isActionRunning}
                        className="px-3 py-1.5 border border-gray-300 rounded-lg text-xs font-semibold text-gray-700 hover:bg-gray-50 transition-colors"
                      >
                        Edit
                      </button>

                      {/* Submit for Review (Draft or Withdrawn) */}
                      {(c.state === 'draft' || c.state === 'withdrawn') && (
                        <button
                          onClick={() => handleSubmitForReview(c)}
                          disabled={isActionRunning}
                          className="px-3.5 py-1.5 bg-green-700 hover:bg-green-800 disabled:opacity-50 text-white rounded-lg text-xs font-bold transition-colors shadow-xs"
                        >
                          {isActionRunning ? 'Submitting...' : 'Submit for Review'}
                        </button>
                      )}

                      {/* Withdraw Button (Approved or Pending Review) */}
                      {(c.state === 'approved' || c.state === 'pending_review') && (
                        <button
                          onClick={() => handleWithdraw(c)}
                          disabled={isActionRunning}
                          className="px-3 py-1.5 border border-amber-400 bg-amber-50 hover:bg-amber-100 disabled:opacity-50 text-amber-900 rounded-lg text-xs font-semibold transition-colors"
                        >
                          {isActionRunning ? 'Withdrawing...' : 'Withdraw'}
                        </button>
                      )}

                      {/* Delete Draft Button (Draft Only) */}
                      {c.state === 'draft' && (
                        <button
                          onClick={() => handleDeleteDraft(c)}
                          disabled={isActionRunning}
                          className="px-3 py-1.5 text-red-600 hover:text-red-800 hover:bg-red-50 disabled:opacity-50 rounded-lg text-xs font-semibold transition-colors"
                        >
                          Delete Draft
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </div>

      {/* Create / Edit Form Modal with key for reset */}
      <ChargerFormModal
        key={editingCharger?.id ?? (isFormOpen ? 'new-draft' : 'closed')}
        isOpen={isFormOpen}
        onClose={() => {
          setIsFormOpen(false)
          setEditingCharger(null)
        }}
        initialData={editingCharger}
        onSuccess={() => {
          triggerRefresh()
        }}
      />

      {/* Manage Availability Modal */}
      <AvailabilityModal
        key={managingAvailabilityCharger?.id ?? (managingAvailabilityCharger ? 'open' : 'closed')}
        isOpen={Boolean(managingAvailabilityCharger)}
        charger={managingAvailabilityCharger}
        onClose={() => setManagingAvailabilityCharger(null)}
      />

      {/* Host Bookings Management Modal */}
      <HostBookingsModal
        key={user?.id ? `${user.id}:${managingBookingsChargerId || 'all'}` : 'closed'}
        isOpen={isBookingsModalOpen}
        onClose={() => {
          setIsBookingsModalOpen(false)
          setManagingBookingsChargerId(null)
        }}
        initialChargerId={managingBookingsChargerId}
        chargers={chargers}
      />
    </div>
  )
}
