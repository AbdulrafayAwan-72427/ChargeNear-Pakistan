import { useState, useEffect, useCallback } from 'react'
import { Link } from 'react-router-dom'
import { supabase, isSupabaseConfigured, isTestBackend, backendName } from '../supabaseClient'
import { useAuth } from '../contexts/AuthContext'
import type { OwnerChargerRow, ListingState } from '../types/charger'
import ChargerFormModal from '../components/host/ChargerFormModal'
import AvailabilityModal from '../components/host/AvailabilityModal'
import HostBookingsModal from '../components/host/HostBookingsModal'
import { IconAlert, IconCalendar, IconCheck, IconClock, IconPlug, IconShield, IconX } from '../components/ui/icons'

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
        return <span className="cn-chip">Approved &amp; Published</span>
      case 'pending_review':
        return <span className="cn-chip cn-chip-amber">Pending Review</span>
      case 'withdrawn':
        return <span className="cn-chip cn-chip-gray">Withdrawn</span>
      case 'draft':
      default:
        return <span className="cn-chip cn-chip-gray">Draft</span>
    }
  }

  // Summary counts derived only from the listings already loaded above.
  const liveCount = chargers.filter((c) => c.state === 'approved').length
  const pendingCount = chargers.filter((c) => c.state === 'pending_review').length

  return (
    <div className="cn-page">
      {/* Breadcrumb */}
      <div className="flex flex-wrap items-center justify-between gap-3 mb-3">
        <div className="flex items-center gap-2 text-[13px] text-slate-600">
          <Link to="/dashboard" className="hover:text-slate-900">
            Dashboard
          </Link>
          <span aria-hidden="true">/</span>
          <span className="text-slate-900 font-medium">My Chargers</span>
        </div>
        {isTestBackend && (
          <span className="cn-chip cn-chip-amber">Test backend: {backendName}</span>
        )}
      </div>

      {/* Page header */}
      <div className="cn-page-head">
        <div>
          <h1>My Chargers &amp; Listings</h1>
          <p>
            Manage your EV charging locations, submit drafts for review, and control listing status.
          </p>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <button
            onClick={() => {
              setManagingBookingsChargerId(null)
              setIsBookingsModalOpen(true)
            }}
            className="cn-btn-secondary"
          >
            <IconCalendar className="w-4 h-4" />
            Manage Bookings
          </button>
          <button
            onClick={() => {
              setEditingCharger(null)
              setIsFormOpen(true)
            }}
            className="cn-btn"
          >
            <IconPlug className="w-4 h-4" />
            Add charger
          </button>
        </div>
      </div>

      {/* Summary strip (from loaded listings only) */}
      {!loading && chargers.length > 0 && (
        <div className="grid grid-cols-3 gap-3 sm:gap-4 mb-5">
          <div className="bg-white border border-slate-200 rounded-xl px-5 py-4">
            <div className="cn-kpi-label">Listings</div>
            <div className="cn-kpi-value">{chargers.length}</div>
          </div>
          <div className="bg-white border border-slate-200 rounded-xl px-5 py-4">
            <div className="cn-kpi-label">Live</div>
            <div className="cn-kpi-value">{liveCount}</div>
          </div>
          <div className="bg-white border border-slate-200 rounded-xl px-5 py-4">
            <div className="cn-kpi-label">Pending review</div>
            <div className="cn-kpi-value">{pendingCount}</div>
          </div>
        </div>
      )}

      {/* Error alert */}
      {errorMsg && (
        <div className="mb-5 bg-red-50 border border-red-300 rounded-xl p-4 text-red-900 text-sm flex items-start justify-between gap-2">
          <div>
            <strong className="block font-semibold">Action Failed:</strong>
            {errorMsg}
          </div>
          <button
            onClick={() => setErrorMsg(null)}
            className="text-red-700 hover:text-red-950 p-1"
            aria-label="Dismiss error"
          >
            <IconX className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Listings content */}
      {loading ? (
        <div className="cn-card py-12 text-center space-y-3">
          <div className="w-8 h-8 border-[3px] border-green-700/30 border-t-green-700 rounded-full animate-spin mx-auto" />
          <p className="text-sm text-slate-600 font-medium">Loading your listings…</p>
        </div>
      ) : chargers.length === 0 ? (
        <div className="cn-card py-12 text-center space-y-4">
          <div className="w-12 h-12 bg-green-50 text-[#15803d] rounded-full flex items-center justify-center mx-auto">
            <IconPlug className="w-6 h-6" />
          </div>
          <div>
            <h3 className="text-[15px] font-semibold text-slate-900">No charger listings yet</h3>
            <p className="text-sm text-slate-600 mt-1 max-w-sm mx-auto">
              Share your charging point with the Islamabad &amp; Rawalpindi EV community.
              Create your first draft to get started.
            </p>
          </div>
          <button
            onClick={() => {
              setEditingCharger(null)
              setIsFormOpen(true)
            }}
            className="cn-btn"
          >
            Create Draft Listing
          </button>
        </div>
      ) : (
        <div className="space-y-4">
          {chargers.map((c) => {
            const isActionRunning = actionLoadingId === c.id

            return (
              <div key={c.id} className="cn-card space-y-4">
                {/* Top line: name, state, version */}
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div className="flex items-center gap-2.5 flex-wrap">
                    <h2 className="text-[15px] font-semibold text-slate-900">{c.name}</h2>
                    {getStateBadge(c.state)}
                    <span className="cn-num text-xs font-mono text-slate-600 bg-slate-50 px-1.5 py-0.5 rounded border border-slate-200">
                      v{c.version}
                    </span>
                  </div>
                  <span className="cn-num text-xs text-slate-500">
                    Updated {new Date(c.updated_at).toLocaleDateString('en-PK', { dateStyle: 'medium' })}
                  </span>
                </div>

                {/* Rejection feedback banner if present */}
                {c.state === 'draft' && c.rejection_reason && (
                  <div className="bg-red-50 border border-red-200 rounded-xl p-4 text-sm text-red-900 space-y-1">
                    <div className="font-bold flex items-center gap-2 text-red-950">
                      <IconAlert className="w-4 h-4" />
                      Reviewer Feedback for Correction:
                    </div>
                    <p className="text-red-800 italic">&quot;{c.rejection_reason}&quot;</p>
                    <p className="text-[13px] text-red-700">
                      Please update your listing to address this feedback, then submit it for review again.
                    </p>
                  </div>
                )}

                {/* Stat strip: divided row */}
                <dl className="grid grid-cols-2 lg:grid-cols-4 rounded-xl border border-slate-200 divide-x divide-slate-200 overflow-hidden">
                  <div className="px-4 py-3">
                    <dt className="cn-kpi-label">Rate</dt>
                    <dd className="cn-num mt-0.5 text-sm font-semibold text-slate-900">
                      {c.pricing_currency} {c.pricing_rate}/{c.pricing_unit}
                    </dd>
                  </div>
                  <div className="px-4 py-3">
                    <dt className="cn-kpi-label">Power</dt>
                    <dd className="cn-num mt-0.5 text-sm font-semibold text-slate-900">{c.power_kw} kW</dd>
                  </div>
                  <div className="px-4 py-3 border-t border-slate-200 lg:border-t-0">
                    <dt className="cn-kpi-label">Connector</dt>
                    <dd className="mt-0.5 text-sm font-semibold text-slate-900">
                      {c.connector} ({c.current_type})
                    </dd>
                  </div>
                  <div className="px-4 py-3 border-t border-slate-200 lg:border-t-0">
                    <dt className="cn-kpi-label">Location</dt>
                    <dd className="mt-0.5 text-sm font-semibold text-slate-900">
                      {c.area}, {c.city}
                    </dd>
                  </div>
                </dl>

                {/* Confidential private details preview (owner view) */}
                <div className="text-sm bg-slate-50 p-4 rounded-xl border border-slate-200 space-y-1">
                  <div className="font-semibold text-slate-900 flex items-center gap-2 text-[13px]">
                    <IconShield className="w-4 h-4 text-slate-600" />
                    Confidential Host Address (Hidden from public):
                  </div>
                  <p className="text-slate-700 font-mono text-[13px] break-words">
                    {c.exact_address} · [{Number(c.exact_lat).toFixed(6)}, {Number(c.exact_lng).toFixed(6)}]
                  </p>
                  {c.private_access_instructions && (
                    <p className="text-slate-600 text-[13px] italic">
                      Private instructions: {c.private_access_instructions}
                    </p>
                  )}
                </div>

                {/* Status note + actions */}
                <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-4">
                  <div className="text-[13px] text-slate-600">
                    {c.state === 'approved' && (
                      <span className="inline-flex items-center gap-1.5 text-green-800 font-medium">
                        <IconCheck className="w-4 h-4" />
                        Live on community map (approximate coordinates)
                      </span>
                    )}
                    {c.state === 'pending_review' && (
                      <span className="inline-flex items-center gap-1.5 text-amber-800 font-medium">
                        <IconClock className="w-4 h-4" />
                        Waiting for reviewer evaluation
                      </span>
                    )}
                    {c.state === 'draft' && <span>Draft not yet submitted</span>}
                    {c.state === 'withdrawn' && <span>Withdrawn from public discovery</span>}
                    {c.state !== 'approved' && (
                      <span className="block text-xs text-slate-500 italic mt-0.5">
                        Availability scheduling requires listing approval first.
                      </span>
                    )}
                  </div>

                  <div className="flex items-center gap-2 flex-wrap">
                    {/* Primary: bookings for this charger */}
                    <button
                      onClick={() => {
                        setManagingBookingsChargerId(c.id)
                        setIsBookingsModalOpen(true)
                      }}
                      disabled={isActionRunning}
                      className="cn-btn cn-btn-sm"
                    >
                      <IconCalendar className="w-4 h-4" />
                      Manage Bookings
                    </button>

                    {/* Manage Availability (approved only) */}
                    {c.state === 'approved' && (
                      <button
                        onClick={() => setManagingAvailabilityCharger(c)}
                        disabled={isActionRunning}
                        className="cn-btn-secondary cn-btn-sm"
                      >
                        Manage Availability
                      </button>
                    )}

                    {/* Edit */}
                    <button
                      onClick={() => {
                        setEditingCharger(c)
                        setIsFormOpen(true)
                      }}
                      disabled={isActionRunning}
                      className="cn-btn-secondary cn-btn-sm"
                    >
                      Edit
                    </button>

                    {/* Submit for Review (draft or withdrawn) */}
                    {(c.state === 'draft' || c.state === 'withdrawn') && (
                      <button
                        onClick={() => handleSubmitForReview(c)}
                        disabled={isActionRunning}
                        className="cn-btn-secondary cn-btn-sm"
                      >
                        {isActionRunning ? 'Submitting…' : 'Submit for Review'}
                      </button>
                    )}

                    {/* Withdraw (approved or pending review) */}
                    {(c.state === 'approved' || c.state === 'pending_review') && (
                      <button
                        onClick={() => handleWithdraw(c)}
                        disabled={isActionRunning}
                        className="cn-btn-secondary cn-btn-sm"
                      >
                        {isActionRunning ? 'Withdrawing…' : 'Withdraw'}
                      </button>
                    )}

                    {/* Delete Draft (draft only), separated as destructive */}
                    {c.state === 'draft' && (
                      <span className="border-l border-slate-200 pl-2 ml-1">
                        <button
                          onClick={() => handleDeleteDraft(c)}
                          disabled={isActionRunning}
                          className="cn-btn-danger cn-btn-sm"
                        >
                          Delete Draft
                        </button>
                      </span>
                    )}
                  </div>
                </div>
              </div>
            )
          })}
        </div>
      )}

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
