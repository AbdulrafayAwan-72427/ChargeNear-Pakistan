import { useEffect, useState, useCallback } from 'react'
import { Link } from 'react-router-dom'
import { useAuth } from '../contexts/AuthContext'
import { supabase } from '../supabaseClient'
import type { OwnerChargerRow } from '../types/charger'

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

      setSuccessToast(`✓ Listing "${charger.name}" approved and published to Community discovery.`)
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

      setSuccessToast(`✓ Listing "${charger.name}" returned to host for correction with reason provided.`)
      setRejectingId(null)
      setRejectionReason('')
      fetchQueue()
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Return for correction failed')
    } finally {
      setProcessingId(null)
    }
  }

  // ── Render Checking Auth Loading ──────────────────────────────────────────
  if (checkingAuth) {
    return (
      <div className="flex-1 flex items-center justify-center p-6 bg-gray-50">
        <div className="text-center space-y-3">
          <div className="inline-block w-8 h-8 border-3 border-green-600 border-t-transparent rounded-full animate-spin" />
          <p className="text-sm text-gray-500 font-medium">Verifying reviewer permissions...</p>
        </div>
      </div>
    )
  }

  // ── Render 403 Permission Denied State ─────────────────────────────────────
  if (!isAuthorized) {
    return (
      <div className="flex-1 flex items-center justify-center p-6 bg-gray-50">
        <div className="max-w-md w-full bg-white rounded-2xl border border-gray-200 p-8 shadow-sm text-center space-y-4">
          <div className="w-14 h-14 rounded-full bg-red-50 text-red-600 flex items-center justify-center text-2xl mx-auto border border-red-100">
            🛡️
          </div>
          <div className="space-y-1">
            <h1 className="text-xl font-bold text-gray-900">Access Denied: Reviewer Privileges Required</h1>
            <p className="text-xs text-gray-500">Reviewer access required</p>
          </div>
          <p className="text-xs text-gray-600 leading-relaxed">
            Your account (<strong className="font-semibold text-gray-800">{user?.email}</strong>) does not have reviewer authorization. The review queue is restricted to authorized platform reviewers.
          </p>
          <div className="pt-2 flex flex-col sm:flex-row gap-2 justify-center">
            <Link
              to="/my-chargers"
              className="px-4 py-2 bg-green-700 hover:bg-green-800 text-white rounded-xl text-xs font-semibold transition-colors"
            >
              Go to My Chargers
            </Link>
            <Link
              to="/"
              className="px-4 py-2 border border-gray-300 hover:bg-gray-50 text-gray-700 rounded-xl text-xs font-semibold transition-colors"
            >
              Back to Map
            </Link>
          </div>
        </div>
      </div>
    )
  }

  // ── Render Reviewer Queue Interface ───────────────────────────────────────
  return (
    <div className="flex-1 bg-gray-50 py-8 px-4 sm:px-6 lg:px-8">
      <div className="max-w-5xl mx-auto space-y-6">
        {/* Header */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-gray-200">
          <div>
            <div className="flex items-center gap-2.5">
              <span className="text-2xl">🛡️</span>
              <h1 className="text-2xl font-bold text-gray-900">Charger Review Queue</h1>
              <span className="px-2.5 py-0.5 rounded-full text-xs font-bold bg-amber-100 text-amber-800 border border-amber-200">
                {chargers.length} Pending
              </span>
            </div>
            <p className="text-xs text-gray-500 mt-1 max-w-2xl">
              Review community host submissions for listing accuracy and policy compliance. Listing review verifies safety guidelines and descriptive consistency; it does not certify physical electrical equipment condition.
            </p>
          </div>

          <button
            type="button"
            onClick={fetchQueue}
            disabled={loading || Boolean(processingId)}
            className="self-start sm:self-auto px-3.5 py-2 border border-gray-300 rounded-xl text-xs font-semibold text-gray-700 bg-white hover:bg-gray-50 transition-colors shadow-xs flex items-center gap-1.5 shrink-0"
          >
            <span>🔄</span> Reload Queue
          </button>
        </div>

        {/* Global Notifications */}
        {successToast && (
          <div className="bg-emerald-50 border border-emerald-300 text-emerald-900 rounded-xl p-3.5 text-xs font-medium flex items-center gap-2">
            <span>✓</span> {successToast}
          </div>
        )}

        {errorMsg && (
          <div className="bg-red-50 border border-red-300 text-red-900 rounded-xl p-3.5 text-xs font-medium flex items-center gap-2">
            <span>⚠️</span> {errorMsg}
          </div>
        )}

        {/* Loading State */}
        {loading && (
          <div className="space-y-4" aria-busy="true">
            {[1, 2].map((i) => (
              <div key={i} className="bg-white rounded-2xl border border-gray-200 p-6 shadow-xs space-y-4 animate-pulse">
                <div className="h-6 bg-gray-200 rounded w-1/3" />
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                  <div className="h-12 bg-gray-100 rounded" />
                  <div className="h-12 bg-gray-100 rounded" />
                  <div className="h-12 bg-gray-100 rounded" />
                  <div className="h-12 bg-gray-100 rounded" />
                </div>
                <div className="h-16 bg-gray-100 rounded" />
              </div>
            ))}
          </div>
        )}

        {/* Empty State */}
        {!loading && chargers.length === 0 && (
          <div className="bg-white rounded-2xl border border-gray-200 p-12 text-center shadow-xs space-y-3">
            <div className="text-4xl">✨</div>
            <h2 className="text-base font-bold text-gray-900">Review Queue Clear</h2>
            <p className="text-xs text-gray-500 max-w-md mx-auto">
              There are currently no charger listings awaiting review. New submissions from hosts will appear here automatically.
            </p>
          </div>
        )}

        {/* Pending Chargers List */}
        {!loading && chargers.length > 0 && (
          <div className="space-y-6">
            {chargers.map((c) => {
              const isSelfReview = user?.id === c.owner_id
              const isProcessing = processingId === c.id
              const isRejecting = rejectingId === c.id
              const hasConflict = conflictCardId === c.id

              return (
                <div
                  key={c.id}
                  className="bg-white rounded-2xl border border-gray-200 p-5 md:p-6 shadow-xs space-y-5 transition-all hover:border-gray-300"
                >
                  {/* Card Header */}
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-3 border-b border-gray-100">
                    <div className="flex items-center gap-2 flex-wrap">
                      <h2 className="text-base font-bold text-gray-900">{c.name}</h2>
                      <span className="text-[11px] font-mono text-gray-600 bg-gray-100 px-2 py-0.5 rounded border border-gray-200">
                        v{c.version}
                      </span>
                      <span className="text-[11px] font-semibold bg-amber-100 text-amber-800 px-2 py-0.5 rounded-full border border-amber-200">
                        Pending Review
                      </span>
                    </div>

                    <div className="flex items-center gap-3 text-[11px] text-gray-400">
                      <span>Submitted: {new Date(c.updated_at).toLocaleString('en-PK')}</span>
                      <span>·</span>
                      <span className="font-mono text-[10px] text-gray-500">Host: {c.owner_id.slice(0, 8)}...</span>
                    </div>
                  </div>

                  {/* Conflict Notice if this card experienced a concurrency conflict */}
                  {hasConflict && conflictMessage && (
                    <div className="bg-amber-50 border-2 border-amber-500 rounded-xl p-4 text-amber-900 space-y-2">
                      <div className="flex items-center gap-2 font-bold text-xs">
                        <span>⚠️</span> Concurrency Conflict Detected
                      </div>
                      <p className="text-xs text-amber-800 leading-relaxed">
                        {conflictMessage}
                      </p>
                      <button
                        type="button"
                        onClick={fetchQueue}
                        className="px-3 py-1.5 bg-amber-600 text-white rounded-lg text-xs font-semibold hover:bg-amber-700 transition-colors"
                      >
                        Reload Latest Revision
                      </button>
                    </div>
                  )}

                  {/* Explicit Data Separation: Section 1 - Public Listing Details */}
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-bold text-gray-700 uppercase tracking-wider flex items-center gap-1.5">
                        <span>🌐</span> Public Listing Data (Visible on Community Discovery)
                      </span>
                      <span className="text-[11px] text-gray-400">Approximate neighbourhood coordinates</span>
                    </div>

                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs bg-gray-50 p-3.5 rounded-xl border border-gray-100">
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

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs">
                      <div className="bg-gray-50/70 p-2.5 rounded-lg border border-gray-100">
                        <span className="text-gray-400 block text-[10px] uppercase font-bold">Access Type</span>
                        <span className="font-medium text-gray-700 capitalize">{c.access_type}</span>
                      </div>
                      <div className="bg-gray-50/70 p-2.5 rounded-lg border border-gray-100">
                        <span className="text-gray-400 block text-[10px] uppercase font-bold">Approximate Coordinates</span>
                        <span className="font-mono text-gray-700 text-[11px]">
                          [{Number(c.approx_lat).toFixed(4)}, {Number(c.approx_lng).toFixed(4)}]
                        </span>
                      </div>
                      <div className="bg-gray-50/70 p-2.5 rounded-lg border border-gray-100">
                        <span className="text-gray-400 block text-[10px] uppercase font-bold">Equipment Status</span>
                        <span className="font-medium text-gray-700 capitalize">{c.status}</span>
                        <span className="block text-[10px] text-gray-400">(Host self-reported)</span>
                      </div>
                    </div>

                    {c.public_access_instructions && (
                      <div className="text-xs bg-gray-50/70 p-2.5 rounded-lg border border-gray-100">
                        <span className="text-gray-400 block text-[10px] uppercase font-bold mb-0.5">Public Access Instructions</span>
                        <p className="text-gray-700">{c.public_access_instructions}</p>
                      </div>
                    )}
                  </div>

                  {/* Explicit Data Separation: Section 2 - Private Host Information */}
                  <div className="text-xs bg-indigo-50/60 p-4 rounded-xl border border-indigo-100 space-y-2">
                    <div className="font-semibold text-indigo-950 flex items-center justify-between text-[11px]">
                      <span className="flex items-center gap-1.5 uppercase tracking-wider font-bold">
                        <span>🔒</span> Confidential Host Details (Reviewer Audit Only · Hidden from Public)
                      </span>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                      <div>
                        <span className="text-indigo-400 block text-[10px] uppercase font-bold">Exact Street Address</span>
                        <p className="font-semibold text-indigo-900">{c.exact_address}</p>
                      </div>
                      <div>
                        <span className="text-indigo-400 block text-[10px] uppercase font-bold">Exact GPS Coordinates</span>
                        <p className="font-mono text-indigo-900 text-xs">
                          [{Number(c.exact_lat).toFixed(6)}, {Number(c.exact_lng).toFixed(6)}]
                        </p>
                      </div>
                    </div>

                    {c.private_access_instructions && (
                      <div className="pt-1">
                        <span className="text-indigo-400 block text-[10px] uppercase font-bold">Private Host Instructions</span>
                        <p className="text-indigo-800 text-[11px] italic">{c.private_access_instructions}</p>
                      </div>
                    )}
                  </div>

                  {/* Notice */}
                  <p className="text-[11px] text-gray-400 italic">
                    Note: Review ensures listing details comply with guidelines. Listing review does not inspect physical equipment or certify electrical condition.
                  </p>

                  {/* Action Section */}
                  <div className="pt-2 border-t border-gray-100">
                    {/* Self-Review Block Guard */}
                    {isSelfReview ? (
                      <div className="bg-amber-50 border border-amber-200 rounded-xl p-3 text-xs text-amber-900 flex items-center gap-2">
                        <span className="text-base">⚠️</span>
                        <div>
                          <strong className="font-semibold">Self-Review Blocked:</strong> You are the owner of this listing. Platform policy strictly prohibits reviewers from approving or rejecting their own listings. Another authorized reviewer must decide on this submission.
                        </div>
                      </div>
                    ) : (
                      <div className="space-y-3">
                        {/* Action Buttons */}
                        {!isRejecting && (
                          <div className="flex items-center gap-3">
                            <button
                              type="button"
                              onClick={() => handleApprove(c)}
                              disabled={isProcessing}
                              className="px-4 py-2 bg-green-700 hover:bg-green-800 text-white rounded-xl text-xs font-semibold transition-colors disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-1.5 shadow-xs"
                            >
                              {isProcessing ? 'Processing...' : '✓ Approve & Publish'}
                            </button>

                            <button
                              type="button"
                              onClick={() => {
                                setRejectingId(c.id)
                                setRejectionReason('')
                                setErrorMsg(null)
                              }}
                              disabled={isProcessing}
                              className="px-4 py-2 border border-amber-300 text-amber-800 bg-amber-50 hover:bg-amber-100 rounded-xl text-xs font-semibold transition-colors disabled:opacity-50 disabled:cursor-not-allowed shadow-xs"
                            >
                              ↩ Return for Correction
                            </button>
                          </div>
                        )}

                        {/* Inline Return for Correction Form */}
                        {isRejecting && (
                          <div className="bg-amber-50 border border-amber-200 rounded-xl p-4 space-y-3 text-xs">
                            <div className="font-bold text-amber-950 flex items-center gap-1.5">
                              <span>↩</span> Provide Required Rejection Reason
                            </div>
                            <p className="text-[11px] text-amber-800">
                              State clearly what information is missing or needs correction so the host can resolve it (minimum 5 characters).
                            </p>
                            <textarea
                              rows={3}
                              value={rejectionReason}
                              onChange={(e) => setRejectionReason(e.target.value)}
                              placeholder="e.g. Please specify parking bay number and verify approximate neighbourhood coordinates..."
                              className="w-full p-2.5 bg-white border border-amber-300 rounded-lg text-xs outline-none focus:ring-2 focus:ring-amber-500 text-gray-900"
                              disabled={isProcessing}
                            />
                            <div className="flex items-center justify-between">
                              <span className={`text-[11px] ${rejectionReason.trim().length >= 5 ? 'text-green-700 font-medium' : 'text-amber-700'}`}>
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
                                  className="px-3 py-1.5 border border-gray-300 bg-white rounded-lg text-xs font-medium text-gray-700 hover:bg-gray-50"
                                >
                                  Cancel
                                </button>

                                <button
                                  type="button"
                                  onClick={() => handleRejectSubmit(c)}
                                  disabled={isProcessing || rejectionReason.trim().length < 5}
                                  className="px-3.5 py-1.5 bg-amber-700 hover:bg-amber-800 text-white rounded-lg text-xs font-semibold disabled:opacity-50 disabled:cursor-not-allowed"
                                >
                                  {isProcessing ? 'Submitting...' : 'Confirm Return for Correction'}
                                </button>
                              </div>
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
}
