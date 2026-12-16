import { Fragment, useEffect, useState, useCallback } from 'react'
import { Link } from 'react-router-dom'
import { useAuth } from '../contexts/AuthContext'
import { supabase } from '../supabaseClient'
import type { OwnerChargerRow } from '../types/charger'
import { IconAlert, IconCheck, IconEye, IconEyeOff, IconRefresh, IconShield } from '../components/ui/icons'

export default function ReviewQueuePage() {
  const { user } = useAuth()

  // Authorization & Queue State
  const [checkingAuth, setCheckingAuth] = useState(true)
  const [isAuthorized, setIsAuthorized] = useState(false)
  const [chargers, setChargers] = useState<OwnerChargerRow[]>([])
  const [loading, setLoading] = useState(true)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)

  // Per-card action state
  const [processingId, setProcessingId] = useState<string | null>(null)
  const [conflictCardId, setConflictCardId] = useState<string | null>(null)
  const [conflictMessage, setConflictMessage] = useState<string | null>(null)
  const [rejectingId, setRejectingId] = useState<string | null>(null)
  const [rejectionReason, setRejectionReason] = useState('')
  const [successToast, setSuccessToast] = useState<string | null>(null)
  // Which queue row is expanded to show full listing detail (visual only)
  const [expandedId, setExpandedId] = useState<string | null>(null)

  // 1. Authoritative Role Verification
  useEffect(() => {
    let active = true

    async function checkRole() {
      if (!user) {
        if (active) {
          setIsAuthorized(false)
          setCheckingAuth(false)
        }
        return
      }

      try {
        const { data, error } = await supabase
          .from('user_roles')
          .select('role')
          .maybeSingle()

        if (active) {
          if (!error && data && (data.role === 'reviewer' || data.role === 'admin')) {
            setIsAuthorized(true)
          } else {
            setIsAuthorized(false)
          }
          setCheckingAuth(false)
        }
      } catch {
        if (active) {
          setIsAuthorized(false)
          setCheckingAuth(false)
        }
      }
    }

    checkRole()
    return () => {
      active = false
    }
  }, [user])

  // 2. Fetch Pending Review Queue (Only executed if authorized)
  const fetchQueue = useCallback(async () => {
    if (!isAuthorized) return
    setLoading(true)
    setErrorMsg(null)
    setConflictCardId(null)
    setConflictMessage(null)

    try {
      const { data, error } = await supabase
        .from('chargers')
        .select('*')
        .eq('state', 'pending_review')
        .order('created_at', { ascending: true })

      if (error) {
        throw new Error(error.message)
      }

      setChargers(data || [])
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to load review queue')
    } finally {
      setLoading(false)
    }
  }, [isAuthorized])

  useEffect(() => {
    if (isAuthorized) {
      Promise.resolve().then(() => {
        fetchQueue()
      })
    }
  }, [isAuthorized, fetchQueue])

  // Clear toast after timeout
  useEffect(() => {
    if (successToast) {
      const t = setTimeout(() => setSuccessToast(null), 4000)
      return () => clearTimeout(t)
    }
  }, [successToast])

  // 3. Approve Action
  async function handleApprove(charger: OwnerChargerRow) {
    if (processingId) return
    setProcessingId(charger.id)
    setErrorMsg(null)
    setConflictCardId(null)
    setConflictMessage(null)

    try {
      const { error } = await supabase.rpc('review_charger_submission', {
        p_charger_id: charger.id,
        p_expected_version: charger.version,
        p_decision: 'approve',
      })

      if (error) {
        const msg = error.message
        if (msg.includes('Version mismatch') || msg.includes('modified after review')) {
          setConflictCardId(charger.id)
          setConflictMessage(
            `Stale Review Conflict: The host modified this listing while review was in progress (expected v${charger.version}). Reload the queue to review the latest revision.`
          )
          return
        }
        throw new Error(msg)
      }

      setSuccessToast(`Listing "${charger.name}" approved and published to Community discovery.`)
      fetchQueue()
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Approval failed')
    } finally {
      setProcessingId(null)
    }
  }

  // 4. Return for Correction (Reject) Action
  async function handleRejectSubmit(charger: OwnerChargerRow) {
    const trimmed = rejectionReason.trim()
    if (trimmed.length < 5) {
      setErrorMsg('A rejection reason of at least 5 characters is required.')
      return
    }

    if (processingId) return
    setProcessingId(charger.id)
    setErrorMsg(null)
    setConflictCardId(null)
    setConflictMessage(null)

    try {
      const { error } = await supabase.rpc('review_charger_submission', {
        p_charger_id: charger.id,
        p_expected_version: charger.version,
        p_decision: 'reject',
        p_rejection_reason: trimmed,
      })

      if (error) {
        const msg = error.message
        if (msg.includes('Version mismatch') || msg.includes('modified after review')) {
          setConflictCardId(charger.id)
          setConflictMessage(
            `Stale Review Conflict: The host modified this listing while review was in progress (expected v${charger.version}). Reload the queue to review the latest revision.`
          )
          return
        }
        throw new Error(msg)
      }

      setSuccessToast(`Listing "${charger.name}" returned to host for correction with reason provided.`)
      setRejectingId(null)
      setRejectionReason('')
      fetchQueue()
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Return for correction failed')
    } finally {
      setProcessingId(null)
    }
  }

  // KPI counts from the queue data already loaded (pending_review only;
  // approved listings are not fetched on this page).
  const selfReviewCount = chargers.filter((c) => user?.id === c.owner_id).length

  // Render Checking Auth Loading 
  if (checkingAuth) {
    return (
      <div className="cn-page">
        <div className="cn-card py-12 text-center space-y-3">
          <div className="inline-block w-8 h-8 border-[3px] border-green-700 border-t-transparent rounded-full animate-spin" />
          <p className="text-sm text-slate-600 font-medium">Verifying reviewer permissions…</p>
        </div>
      </div>
    )
  }

  // Render 403 Permission Denied State 
  if (!isAuthorized) {
    return (
      <div className="cn-page">
        <div className="cn-card max-w-md mx-auto text-center space-y-4 py-8">
          <div className="w-14 h-14 rounded-full bg-red-50 text-red-700 flex items-center justify-center mx-auto border border-red-100">
            <IconShield className="w-7 h-7" />
          </div>
          <div className="space-y-1">
            <h1 className="text-xl font-bold text-slate-900">Access Denied: Reviewer Privileges Required</h1>
            <p className="text-[13px] text-slate-600">Reviewer access required</p>
          </div>
          <p className="text-sm text-slate-700 leading-relaxed">
            Your account (<strong className="font-semibold text-slate-900">{user?.email}</strong>) does not have reviewer authorization. The review queue is restricted to authorized platform reviewers.
          </p>
          <div className="pt-2 flex flex-col sm:flex-row gap-2 justify-center">
            <Link to="/my-chargers" className="cn-btn">
              Go to My Chargers
            </Link>
            <Link to="/" className="cn-btn-secondary">
              Back to Map
            </Link>
          </div>
        </div>
      </div>
    )
  }

  // Render Reviewer Queue Interface 
  return (
    <div className="cn-page">
      {/* Header */}
      <div className="cn-page-head">
        <div>
          <div className="flex items-center gap-2.5 flex-wrap">
            <h1>Charger Review Queue</h1>
            <span className="cn-chip cn-chip-amber">{chargers.length} Pending</span>
          </div>
          <p className="max-w-2xl">
            Review community host submissions for listing accuracy and policy compliance. Listing review verifies safety guidelines and descriptive consistency; it does not certify physical electrical equipment condition.
          </p>
        </div>
        <button
          type="button"
          onClick={fetchQueue}
          disabled={loading || Boolean(processingId)}
          className="cn-btn-secondary shrink-0"
        >
          <IconRefresh className="w-4 h-4" />
          Reload Queue
        </button>
      </div>

      {/* KPI cards (queue data already loaded) */}
      <div className="grid grid-cols-3 gap-3 sm:gap-4 mb-5">
        <div className="bg-white border border-slate-200 rounded-xl px-5 py-4">
          <div className="cn-kpi-label">Pending review</div>
          <div className="cn-kpi-value">{chargers.length}</div>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl px-5 py-4">
          <div className="cn-kpi-label">Total in queue</div>
          <div className="cn-kpi-value">{chargers.length}</div>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl px-5 py-4">
          <div className="cn-kpi-label">Self-review blocked</div>
          <div className="cn-kpi-value">{selfReviewCount}</div>
        </div>
      </div>

      {/* Global notifications */}
      {successToast && (
        <div role="status" className="mb-4 bg-green-50 border border-green-300 text-green-900 rounded-xl px-4 py-3 text-sm font-medium flex items-center gap-2">
          <IconCheck className="w-4 h-4 shrink-0" /> {successToast}
        </div>
      )}
      {errorMsg && (
        <div role="alert" className="mb-4 bg-red-50 border border-red-300 text-red-900 rounded-xl px-4 py-3 text-sm font-medium flex items-center gap-2">
          <IconAlert className="w-4 h-4 shrink-0" /> {errorMsg}
        </div>
      )}

      {/* Loading state */}
      {loading && (
        <div className="space-y-4" aria-busy="true">
          {[1, 2].map((i) => (
            <div key={i} className="cn-card space-y-4 animate-pulse">
              <div className="h-6 bg-slate-200 rounded w-1/3" />
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div className="h-12 bg-slate-100 rounded" />
                <div className="h-12 bg-slate-100 rounded" />
                <div className="h-12 bg-slate-100 rounded" />
                <div className="h-12 bg-slate-100 rounded" />
              </div>
              <div className="h-16 bg-slate-100 rounded" />
            </div>
          ))}
        </div>
      )}

      {/* Empty state */}
      {!loading && chargers.length === 0 && (
        <div className="cn-card py-12 text-center space-y-3">
          <div className="w-12 h-12 mx-auto rounded-full bg-green-50 text-[#15803d] flex items-center justify-center">
            <IconCheck className="w-6 h-6" />
          </div>
          <h2 className="text-[15px] font-bold text-slate-900">Review Queue Clear</h2>
          <p className="text-sm text-slate-600 max-w-md mx-auto">
            There are currently no charger listings awaiting review. New submissions from hosts will appear here automatically.
          </p>
        </div>
      )}

      {/* Pending chargers table */}
      {!loading && chargers.length > 0 && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
          <table className="w-full min-w-[820px] text-sm">
            <thead>
              <tr className="border-b border-slate-200 text-left">
                <th scope="col" className="cn-kpi-label px-5 py-3.5">Listing</th>
                <th scope="col" className="cn-kpi-label px-4 py-3.5">Location</th>
                <th scope="col" className="cn-kpi-label px-4 py-3.5">Connector / Power</th>
                <th scope="col" className="cn-kpi-label px-4 py-3.5">Rate</th>
                <th scope="col" className="cn-kpi-label px-4 py-3.5">Submitted</th>
                <th scope="col" className="cn-kpi-label px-4 py-3.5">Status</th>
                <th scope="col" className="cn-kpi-label px-5 py-3.5 text-right">Detail</th>
              </tr>
            </thead>
            <tbody>
              {chargers.map((c) => {
                const isSelfReview = user?.id === c.owner_id
                const isProcessing = processingId === c.id
                const isRejecting = rejectingId === c.id
                const hasConflict = conflictCardId === c.id
                const isExpanded = expandedId === c.id

                return (
                  <Fragment key={c.id}>
                    <tr className="border-b border-slate-100 align-middle">
                      <td className="px-5 py-4">
                        <div className="font-bold text-slate-900">{c.name}</div>
                        <div className="cn-num mt-0.5 text-xs text-slate-500">
                          v{c.version} · Host {c.owner_id.slice(0, 8)}…
                        </div>
                      </td>
                      <td className="px-4 py-4 text-slate-700">{c.area}, {c.city}</td>
                      <td className="cn-num px-4 py-4 text-slate-700">
                        {c.connector} ({c.current_type}) · {c.power_kw} kW
                      </td>
                      <td className="cn-num px-4 py-4 text-slate-700">
                        {c.pricing_currency} {c.pricing_rate}/{c.pricing_unit}
                      </td>
                      <td className="cn-num px-4 py-4 text-slate-600">
                        {new Date(c.updated_at).toLocaleString('en-PK')}
                      </td>
                      <td className="px-4 py-4">
                        <span className="cn-chip cn-chip-amber">Pending Review</span>
                      </td>
                      <td className="px-5 py-4 text-right">
                        <button
                          type="button"
                          onClick={() => setExpandedId(isExpanded ? null : c.id)}
                          aria-expanded={isExpanded}
                          className="cn-btn-secondary cn-btn-sm"
                        >
                          {isExpanded ? (
                            <IconEyeOff className="w-4 h-4" />
                          ) : (
                            <IconEye className="w-4 h-4" />
                          )}
                          {isExpanded ? 'Hide' : 'View'}
                        </button>
                      </td>
                    </tr>

                    {isExpanded && (
                      <tr key={`${c.id}-detail`} className="border-b border-slate-100 bg-slate-50/60">
                        <td colSpan={7} className="px-5 py-5">
                          <div className="space-y-5">
                            {/* Conflict notice */}
                            {hasConflict && conflictMessage && (
                              <div className="bg-amber-50 border-2 border-amber-500 rounded-xl p-4 text-amber-900 space-y-2">
                                <div className="flex items-center gap-2 font-bold text-sm">
                                  <IconAlert className="w-4 h-4" /> Concurrency Conflict Detected
                                </div>
                                <p className="text-sm text-amber-800 leading-relaxed">{conflictMessage}</p>
                                <button
                                  type="button"
                                  onClick={fetchQueue}
                                  className="cn-btn-secondary cn-btn-sm"
                                >
                                  Reload Latest Revision
                                </button>
                              </div>
                            )}

                            {/* Public listing details */}
                            <div className="space-y-2">
                              <div className="flex items-center justify-between gap-2 flex-wrap">
                                <span className="text-[13px] font-bold text-slate-700 uppercase tracking-wider">
                                  Public Listing Data (Visible on Community Discovery)
                                </span>
                                <span className="text-xs text-slate-500">Approximate neighbourhood coordinates</span>
                              </div>
                              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-sm bg-white p-4 rounded-xl border border-slate-200">
                                <div>
                                  <span className="cn-kpi-label block">Location</span>
                                  <span className="font-semibold text-slate-900">{c.area}, {c.city}</span>
                                </div>
                                <div>
                                  <span className="cn-kpi-label block">Connector</span>
                                  <span className="font-semibold text-slate-900">{c.connector} ({c.current_type})</span>
                                </div>
                                <div>
                                  <span className="cn-kpi-label block">Power</span>
                                  <span className="cn-num font-semibold text-slate-900">{c.power_kw} kW</span>
                                </div>
                                <div>
                                  <span className="cn-kpi-label block">Pricing</span>
                                  <span className="cn-num font-semibold text-slate-900">{c.pricing_currency} {c.pricing_rate}/{c.pricing_unit}</span>
                                </div>
                              </div>
                              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-sm">
                                <div className="bg-white p-3 rounded-xl border border-slate-200">
                                  <span className="cn-kpi-label block">Access Type</span>
                                  <span className="font-medium text-slate-700 capitalize">{c.access_type}</span>
                                </div>
                                <div className="bg-white p-3 rounded-xl border border-slate-200">
                                  <span className="cn-kpi-label block">Approximate Coordinates</span>
                                  <span className="cn-num font-mono text-slate-700 text-[13px]">
                                    [{Number(c.approx_lat).toFixed(4)}, {Number(c.approx_lng).toFixed(4)}]
                                  </span>
                                </div>
                                <div className="bg-white p-3 rounded-xl border border-slate-200">
                                  <span className="cn-kpi-label block">Equipment Status</span>
                                  <span className="font-medium text-slate-700 capitalize">{c.status}</span>
                                  <span className="block text-xs text-slate-500">(Host self-reported)</span>
                                </div>
                              </div>
                              {c.public_access_instructions && (
                                <div className="text-sm bg-white p-3 rounded-xl border border-slate-200">
                                  <span className="cn-kpi-label block mb-0.5">Public Access Instructions</span>
                                  <p className="text-slate-700">{c.public_access_instructions}</p>
                                </div>
                              )}
                            </div>

                            {/* Private host information */}
                            <div className="text-sm bg-white p-4 rounded-xl border border-slate-300 space-y-2">
                              <div className="font-bold text-slate-900 flex items-center gap-2 text-[13px] uppercase tracking-wider">
                                <IconShield className="w-4 h-4 text-slate-600" />
                                Confidential Host Details (Reviewer Audit Only · Hidden from Public)
                              </div>
                              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                                <div>
                                  <span className="cn-kpi-label block">Exact Street Address</span>
                                  <p className="font-semibold text-slate-900">{c.exact_address}</p>
                                </div>
                                <div>
                                  <span className="cn-kpi-label block">Exact GPS Coordinates</span>
                                  <p className="cn-num font-mono text-slate-900">
                                    [{Number(c.exact_lat).toFixed(6)}, {Number(c.exact_lng).toFixed(6)}]
                                  </p>
                                </div>
                              </div>
                              {c.private_access_instructions && (
                                <div className="pt-1">
                                  <span className="cn-kpi-label block">Private Host Instructions</span>
                                  <p className="text-slate-700 italic">{c.private_access_instructions}</p>
                                </div>
                              )}
                            </div>

                            <p className="text-xs text-slate-600 italic">
                              Note: Review ensures listing details comply with guidelines. Listing review does not inspect physical equipment or certify electrical condition.
                            </p>

                            {/* Actions */}
                            <div className="border-t border-slate-200 pt-4">
                              {isSelfReview ? (
                                <div className="bg-amber-50 border border-amber-200 rounded-xl p-4 text-sm text-amber-900 flex items-start gap-2">
                                  <IconAlert className="w-4 h-4 mt-0.5 shrink-0" />
                                  <div>
                                    <strong className="font-semibold">Self-Review Blocked:</strong> You are the owner of this listing. Platform policy strictly prohibits reviewers from approving or rejecting their own listings. Another authorized reviewer must decide on this submission.
                                  </div>
                                </div>
                              ) : (
                                <div className="space-y-3">
                                  {!isRejecting && (
                                    <div className="flex flex-wrap items-center gap-2">
                                      <button
                                        type="button"
                                        onClick={() => handleApprove(c)}
                                        disabled={isProcessing}
                                        className="cn-btn"
                                      >
                                        <IconCheck className="w-4 h-4" />
                                        {isProcessing ? 'Processing…' : 'Approve & Publish'}
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setRejectingId(c.id)
                                          setRejectionReason('')
                                          setErrorMsg(null)
                                        }}
                                        disabled={isProcessing}
                                        className="cn-btn-secondary"
                                      >
                                        Return for Correction
                                      </button>
                                    </div>
                                  )}

                                  {isRejecting && (
                                    <div className="bg-amber-50 border border-amber-200 rounded-xl p-4 space-y-3 text-sm">
                                      <div className="font-bold text-amber-950">
                                        Provide Required Rejection Reason
                                      </div>
                                      <p className="text-[13px] text-amber-800">
                                        State clearly what information is missing or needs correction so the host can resolve it (minimum 5 characters).
                                      </p>
                                      <textarea
                                        rows={3}
                                        value={rejectionReason}
                                        onChange={(e) => setRejectionReason(e.target.value)}
                                        placeholder="e.g. Please specify parking bay number and verify approximate neighbourhood coordinates…"
                                        className="cn-input"
                                        disabled={isProcessing}
                                      />
                                      <div className="flex items-center justify-between gap-2 flex-wrap">
                                        <span className={`cn-num text-xs ${rejectionReason.trim().length >= 5 ? 'text-green-800 font-medium' : 'text-amber-800'}`}>
                                          {rejectionReason.trim().length} / 5 characters minimum
                                        </span>
                                        <div className="flex items-center gap-2">
                                          <button
                                            type="button"
                                            onClick={() => {
                                              setRejectingId(null)
                                              setRejectionReason('')
                                            }}
                                            disabled={isProcessing}
                                            className="cn-btn-secondary cn-btn-sm"
                                          >
                                            Cancel
                                          </button>
                                          <button
                                            type="button"
                                            onClick={() => handleRejectSubmit(c)}
                                            disabled={isProcessing || rejectionReason.trim().length < 5}
                                            className="cn-btn-danger-solid cn-btn-sm"
                                          >
                                            {isProcessing ? 'Submitting…' : 'Confirm Return for Correction'}
                                          </button>
                                        </div>
                                      </div>
                                    </div>
                                  )}
                                </div>
                              )}
                            </div>
                          </div>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
