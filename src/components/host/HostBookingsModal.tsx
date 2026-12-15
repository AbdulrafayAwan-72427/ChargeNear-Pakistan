import { useState, useEffect, useRef, useCallback, useId, useMemo, type FormEvent } from 'react'
import { createPortal } from 'react-dom'
import { supabase } from '../../supabaseClient'
import { useAuth } from '../../contexts/AuthContext'
import type { Booking, OwnerChargerRow } from '../../types/charger'
import {
  formatPKTDateTime,
  formatPKTEndDateTime,
  formatDuration,
  isSamePKTDate,
} from '../../utils/dateTimeUtils'
import { getHostBookingActions } from '../../utils/hostBookingActions'
import { isValidMandatoryReason } from '../../utils/driverBookingActions'

type HostSessionAction = 'cancel' | 'complete' | 'abort'

interface HostBookingsModalProps {
  isOpen: boolean
  onClose: () => void
  initialChargerId?: string | null
  chargers: OwnerChargerRow[]
}

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

function getBookingBadge(state: string) {
  switch (state) {
    case 'requested':
      return {
        label: '⏳ Awaiting Your Decision',
        badgeClass: 'bg-amber-100 text-amber-900 border-amber-300',
      }
    case 'accepted':
      return {
        label: '✅ Confirmed Reservation',
        badgeClass: 'bg-emerald-100 text-emerald-900 border-emerald-300',
      }
    case 'declined':
      return {
        label: '❌ Declined',
        badgeClass: 'bg-rose-100 text-rose-900 border-rose-300',
      }
    case 'cancelled_by_driver':
    case 'cancelled_by_driver_late':
      return {
        label: '🚫 Cancelled by Driver',
        badgeClass: 'bg-gray-100 text-gray-800 border-gray-300',
      }
    case 'cancelled_by_host':
    case 'cancelled_after_checkin':
      return {
        label: '🚫 Cancelled by Host',
        badgeClass: 'bg-rose-100 text-rose-900 border-rose-300',
      }
    case 'expired':
      return {
        label: '⌛ Request Expired',
        badgeClass: 'bg-orange-100 text-orange-950 border-orange-300',
      }
    case 'checked_in':
      return {
        label: '⚡ Session Active',
        badgeClass: 'bg-blue-100 text-blue-900 border-blue-300',
      }
    case 'completed':
      return {
        label: '🏁 Completed',
        badgeClass: 'bg-green-100 text-green-950 border-green-300',
      }
    case 'ended_unconfirmed':
      return {
        label: '⚠️ Ended Unconfirmed',
        badgeClass: 'bg-slate-100 text-slate-800 border-slate-300',
      }
    default:
      return {
        label: state,
        badgeClass: 'bg-gray-100 text-gray-800 border-gray-300',
      }
  }
}

export default function HostBookingsModal({
  isOpen,
  onClose,
  initialChargerId = null,
  chargers,
}: HostBookingsModalProps) {
  const { user } = useAuth()
  const titleId = useId()
  const descId = useId()

  const dialogRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<Element | null>(null)
  const prevInertRef = useRef<boolean | null>(null)
  const rafFocusRef = useRef<number | null>(null)
  const isMountedRef = useRef<boolean>(true)
  const modalSessionRef = useRef<number>(0)
  const fetchSeqRef = useRef<number>(0)
  const mutationSeqRef = useRef<number>(0)
  const isActionRunningRef = useRef<boolean>(false)

  // Data states
  const [bookings, setBookings] = useState<Booking[]>([])
  const [loading, setLoading] = useState(true)
  const [fetchError, setFetchError] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [actionSuccess, setActionSuccess] = useState<string | null>(null)

  // Filters
  const [selectedChargerFilter, setSelectedChargerFilter] = useState<string>('all')
  const [statusFilter, setStatusFilter] = useState<'all' | 'pending' | 'confirmed' | 'past'>('all')

  // Interactive action modals / prompts
  const [confirmAcceptBooking, setConfirmAcceptBooking] = useState<Booking | null>(null)
  const [declineBooking, setDeclineBooking] = useState<Booking | null>(null)
  const [declineReason, setDeclineReason] = useState<string>('')
  // Phase 3 Step 5: host session controls (cancel / complete / abort)
  const [hostActionBooking, setHostActionBooking] = useState<Booking | null>(null)
  const [hostAction, setHostAction] = useState<HostSessionAction | null>(null)
  const [hostActionReason, setHostActionReason] = useState<string>('')
  const [activeActionId, setActiveActionId] = useState<string | null>(null)

  const [currentTimeMs, setCurrentTimeMs] = useState(0)

  // Lookup map for charger names
  const chargerNameMap = useMemo(() => {
    const map = new Map<string, string>()
    for (const c of chargers) {
      map.set(c.id, c.name)
    }
    return map
  }, [chargers])

  // Helper to check operation currency
  const isOperationCurrent = useCallback(
    (opSessionId: number) => {
      return (
        isMountedRef.current &&
        isOpen &&
        modalSessionRef.current === opSessionId
      )
    },
    [isOpen]
  )

  // Reset / initialize state on open or user switch (render-phase reset)
  const [prevModalKey, setPrevModalKey] = useState<string | null>(null)
  const currentModalKey = isOpen && user ? `${user.id}:${initialChargerId || 'all'}` : null

  if (currentModalKey !== prevModalKey) {
    setPrevModalKey(currentModalKey)
    if (currentModalKey !== null) {
      setBookings([])
      setLoading(true)
      setFetchError(null)
      setActionError(null)
      setActionSuccess(null)
      setConfirmAcceptBooking(null)
      setDeclineBooking(null)
      setDeclineReason('')
      setHostActionBooking(null)
      setHostAction(null)
      setHostActionReason('')
      setActiveActionId(null)
      setSelectedChargerFilter(initialChargerId || 'all')
      setStatusFilter('all')
    } else {
      // Clear private data on close or user sign-out
      setBookings([])
      setLoading(false)
    }
  }

  // Manage component lifecycle & focus
  useEffect(() => {
    isMountedRef.current = true
    return () => {
      isMountedRef.current = false
      modalSessionRef.current += 1
      isActionRunningRef.current = false
      if (rafFocusRef.current !== null) {
        cancelAnimationFrame(rafFocusRef.current)
        rafFocusRef.current = null
      }
    }
  }, [])



  // Modal session increment, background inert handling, and cleanup invalidation
  useEffect(() => {
    if (!isOpen || !user) return

    modalSessionRef.current += 1
    isActionRunningRef.current = false
    triggerRef.current = document.activeElement

    const rootEl = document.getElementById('root')
    if (rootEl) {
      prevInertRef.current = rootEl.hasAttribute('inert')
      rootEl.setAttribute('inert', '')
    }

    rafFocusRef.current = requestAnimationFrame(() => {
      rafFocusRef.current = null
      if (dialogRef.current) {
        const focusable = dialogRef.current.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)
        if (focusable.length > 0) {
          focusable[0].focus()
        } else {
          dialogRef.current.focus()
        }
      }
    })

    return () => {
      modalSessionRef.current += 1
      isActionRunningRef.current = false
      if (rafFocusRef.current !== null) {
        cancelAnimationFrame(rafFocusRef.current)
        rafFocusRef.current = null
      }
      if (rootEl) {
        if (prevInertRef.current) {
          rootEl.setAttribute('inert', '')
        } else {
          rootEl.removeAttribute('inert')
        }
      }
      if (triggerRef.current instanceof HTMLElement) {
        triggerRef.current.focus()
      }
      triggerRef.current = null
    }
  }, [isOpen, user])

  // Fetch host bookings using authenticated Supabase client (strictly filtered by current user's host_id)
  const fetchBookings = useCallback(async () => {
    if (!isOpen || !user) return

    fetchSeqRef.current += 1
    const currentSeq = fetchSeqRef.current
    const currentSession = modalSessionRef.current

    setLoading(true)
    setFetchError(null)

    try {
      // Query bookings table where host_id = current user's ID
      // Include charger columns to display charger name even if listing state changed
      const { data, error } = await supabase
        .from('bookings')
        .select('*')
        .eq('host_id', user.id)
        .order('created_at', { ascending: false })

      if (!isOperationCurrent(currentSession) || fetchSeqRef.current !== currentSeq) {
        return
      }

      if (error) {
        setFetchError(error.message)
        setBookings([])
      } else {
        setBookings((data as Booking[]) || [])
        setCurrentTimeMs(Date.now())
      }
    } catch (err: unknown) {
      if (!isOperationCurrent(currentSession) || fetchSeqRef.current !== currentSeq) {
        return
      }
      setFetchError(err instanceof Error ? err.message : 'Failed to load booking requests.')
      setBookings([])
    } finally {
      if (isOperationCurrent(currentSession) && fetchSeqRef.current === currentSeq) {
        setLoading(false)
      }
    }
  }, [isOpen, isOperationCurrent, user])

  useEffect(() => {
    if (isOpen && user) {
      // oxlint-disable-next-line react/set-state-in-effect
      void fetchBookings()
    }
  }, [isOpen, user, fetchBookings])

  // Keep time-based host controls (cancel window, 15-minute completion
  // rule) accurate while the modal stays open.
  useEffect(() => {
    if (!isOpen) return
    const timer = window.setInterval(() => setCurrentTimeMs(Date.now()), 30_000)
    return () => window.clearInterval(timer)
  }, [isOpen])

  // Keyboard navigation: Escape to dismiss dialog or sub-prompts, Tab focus trap
  useEffect(() => {
    if (!isOpen) return

    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        if (confirmAcceptBooking) {
          setConfirmAcceptBooking(null)
          return
        }
        if (declineBooking) {
          setDeclineBooking(null)
          setDeclineReason('')
          return
        }
        if (hostActionBooking) {
          setHostActionBooking(null)
          setHostAction(null)
          setHostActionReason('')
          return
        }
        onClose()
        return
      }

      if (e.key === 'Tab' && dialogRef.current) {
        const focusable = Array.from(
          dialogRef.current.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)
        ).filter((el) => !el.closest('[disabled]') && el.offsetParent !== null)

        if (focusable.length === 0) return

        const first = focusable[0]
        const last = focusable[focusable.length - 1]

        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault()
          last.focus()
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault()
          first.focus()
        }
      }
    }

    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [isOpen, onClose, confirmAcceptBooking, declineBooking, hostActionBooking])

  // Core mutation: Respond to booking (accept or decline)
  async function handleRespond(booking: Booking, decision: 'accept' | 'decline', reason?: string | null) {
    if (isActionRunningRef.current || !user) return

    const opSessionId = modalSessionRef.current
    mutationSeqRef.current += 1
    const currentOpId = mutationSeqRef.current

    isActionRunningRef.current = true
    setActiveActionId(booking.id)
    setActionError(null)
    setActionSuccess(null)

    try {
      const { data: rpcRes, error: rpcErr } = await supabase.rpc('respond_to_booking', {
        p_booking_id: booking.id,
        p_expected_version: booking.version,
        p_decision: decision,
        p_reason: reason ? reason.trim() : null,
      })

      if (!isOperationCurrent(opSessionId) || mutationSeqRef.current !== currentOpId) {
        return
      }

      // Handle Supabase error responses (exceptions thrown by Postgres)
      if (rpcErr) {
        let explanation = rpcErr.message
        if (rpcErr.message.includes('Version mismatch')) {
          explanation = 'Version conflict: This booking was modified concurrently by another session. Bookings have been refreshed with the latest data.'
        } else if (rpcErr.message.includes('no longer approved')) {
          explanation = 'Cannot accept: This charger listing is no longer approved. Only approved listings can accept bookings.'
        } else if (rpcErr.message.includes('Listing terms were modified')) {
          explanation = 'Listing terms modified: The pricing or specs were changed after this request was submitted. Stale requests cannot be accepted.'
        } else if (rpcErr.message.includes('Availability window')) {
          explanation = 'Availability window modified: The availability slot covering this request was modified or deleted.'
        } else if (rpcErr.message.includes('exclusion')) {
          explanation = 'Schedule conflict: This timeslot overlaps with an already confirmed reservation.'
        }

        setActionError(explanation)
        // Automatically reload latest server state
        void fetchBookings()
        setConfirmAcceptBooking(null)
        setDeclineBooking(null)
        setDeclineReason('')
        return
      }

      const res = rpcRes as {
        success: boolean
        error?: string
        message?: string
        state: string
        version: number
      }

      // Handle structured success: false outcomes (e.g. expiration)
      if (!res.success) {
        if (res.error === 'expired') {
          setActionError(
            `Failed to accept: This booking request expired before your response. The request state has been updated to 'expired'.`
          )
        } else {
          setActionError(res.message || 'Operation could not be completed.')
        }

        // Server updated state = 'expired'; reload bookings to reflect authoritative state
        void fetchBookings()
        setConfirmAcceptBooking(null)
        setDeclineBooking(null)
        setDeclineReason('')
        return
      }

      // Server-authoritative confirmation: Show success feedback and refresh affected bookings
      if (decision === 'accept') {
        setActionSuccess(
          `Booking #${booking.id.slice(0, 8)} accepted! Competing pending requests for this timeslot have been automatically declined.`
        )
      } else {
        setActionSuccess(`Booking #${booking.id.slice(0, 8)} declined.`)
      }

      // Close confirmation dialogs
      setConfirmAcceptBooking(null)
      setDeclineBooking(null)
      setDeclineReason('')

      // Reload bookings to reflect new state and auto-declined competing requests
      void fetchBookings()
    } catch (err: unknown) {
      if (!isOperationCurrent(opSessionId) || mutationSeqRef.current !== currentOpId) {
        return
      }
      setActionError(err instanceof Error ? err.message : 'Network error responding to booking.')
      void fetchBookings()
    } finally {
      if (isOperationCurrent(opSessionId) && mutationSeqRef.current === currentOpId) {
        isActionRunningRef.current = false
        setActiveActionId(null)
      }
    }
  }


  // Phase 3 Step 5 mutation: host session controls.
  // cancel_booking (host flow, mandatory reason), complete_booking and
  // abort_booking_after_checkin (mandatory reason) — all version-checked
  // RPCs; the backend stays authoritative.
  async function handleHostAction(
    booking: Booking,
    action: HostSessionAction,
    reason?: string,
  ) {
    if (isActionRunningRef.current || !user) return

    if (
      (action === 'cancel' || action === 'abort') &&
      !isValidMandatoryReason(reason ?? '')
    ) {
      setActionError('Please give a reason of at least 10 characters.')
      return
    }

    const opSessionId = modalSessionRef.current
    mutationSeqRef.current += 1
    const currentOpId = mutationSeqRef.current

    isActionRunningRef.current = true
    setActiveActionId(booking.id)
    setActionError(null)
    setActionSuccess(null)

    const rpcByAction = {
      cancel: 'cancel_booking',
      complete: 'complete_booking',
      abort: 'abort_booking_after_checkin',
    } as const

    try {
      const params: Record<string, unknown> = {
        p_booking_id: booking.id,
        p_expected_version: booking.version,
      }
      if (action === 'cancel' || action === 'abort') {
        params.p_reason = (reason ?? '').trim()
      }

      const { data: rpcRes, error: rpcErr } = await supabase.rpc(
        rpcByAction[action],
        params,
      )

      if (!isOperationCurrent(opSessionId) || mutationSeqRef.current !== currentOpId) {
        return
      }

      if (rpcErr) {
        setActionError(
          rpcErr.message.includes('Version mismatch')
            ? 'Version conflict: This booking was modified concurrently (the driver may have acted). Bookings have been refreshed with the latest data.'
            : rpcErr.message,
        )
        void fetchBookings()
        setHostActionBooking(null)
        setHostAction(null)
        setHostActionReason('')
        return
      }

      const res = rpcRes as { success: boolean; message?: string; state: string }
      if (!res.success) {
        setActionError(res.message || 'Operation could not be completed.')
        void fetchBookings()
        setHostActionBooking(null)
        setHostAction(null)
        setHostActionReason('')
        return
      }

      const successByAction: Record<HostSessionAction, string> = {
        cancel: `Booking #${booking.id.slice(0, 8)} cancelled. The driver can see your reason.`,
        complete: `Session #${booking.id.slice(0, 8)} marked as completed. 🏁`,
        abort: `Session #${booking.id.slice(0, 8)} ended early. The driver can see your reason.`,
      }
      setActionSuccess(successByAction[action])
      setHostActionBooking(null)
      setHostAction(null)
      setHostActionReason('')
      void fetchBookings()
    } catch (err: unknown) {
      if (!isOperationCurrent(opSessionId) || mutationSeqRef.current !== currentOpId) {
        return
      }
      setActionError(
        err instanceof Error ? err.message : 'Network error updating booking.',
      )
      void fetchBookings()
    } finally {
      if (isOperationCurrent(opSessionId) && mutationSeqRef.current === currentOpId) {
        isActionRunningRef.current = false
        setActiveActionId(null)
      }
    }
  }

  function openHostAction(booking: Booking, action: HostSessionAction) {
    setHostActionBooking(booking)
    setHostAction(action)
    setHostActionReason('')
    setConfirmAcceptBooking(null)
    setDeclineBooking(null)
    setActionError(null)
  }

  // Filtered booking dataset
  const filteredBookings = bookings.filter((b) => {
    // Charger filter
    if (selectedChargerFilter !== 'all' && b.charger_id !== selectedChargerFilter) {
      return false
    }

    // Status filter
    if (statusFilter === 'pending') {
      return b.state === 'requested'
    }
    if (statusFilter === 'confirmed') {
      return b.state === 'accepted' || b.state === 'checked_in'
    }
    if (statusFilter === 'past') {
      return (
        b.state === 'declined' ||
        b.state === 'expired' ||
        b.state === 'completed' ||
        b.state === 'cancelled_by_driver' ||
        b.state === 'cancelled_by_driver_late' ||
        b.state === 'cancelled_by_host' ||
        b.state === 'cancelled_after_checkin' ||
        b.state === 'ended_unconfirmed'
      )
    }

    return true
  })

  // Pending count for quick badge
  const pendingCount = bookings.filter((b) => b.state === 'requested').length

  if (!isOpen) return null

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/60 backdrop-blur-xs overflow-y-auto"
      role="presentation"
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descId}
        className="w-full max-w-3xl bg-white rounded-2xl shadow-2xl border border-gray-200 overflow-hidden flex flex-col max-h-[92vh] my-auto outline-hidden"
      >
        {/* Header */}
        <div className="flex items-start justify-between p-4 sm:p-5 border-b border-gray-200 bg-gray-50/70">
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <h2 id={titleId} className="text-lg sm:text-xl font-bold text-gray-900">
                Host Booking Management
              </h2>
              {pendingCount > 0 && (
                <span className="bg-amber-100 text-amber-900 border border-amber-300 text-xs font-bold px-2 py-0.5 rounded-full">
                  {pendingCount} Pending Decision
                </span>
              )}
            </div>
            <p id={descId} className="text-xs text-gray-500 mt-1">
              Review and manage booking requests across your chargers with server-authoritative locking.
            </p>
          </div>

          <div className="flex items-center gap-1.5 ml-2">
            <button
              onClick={() => void fetchBookings()}
              disabled={loading || activeActionId !== null}
              className="p-2 text-gray-500 hover:text-gray-800 hover:bg-gray-200/60 rounded-lg text-xs font-semibold transition-colors disabled:opacity-40"
              title="Refresh bookings"
              aria-label="Refresh bookings"
            >
              <span className={`inline-block ${loading ? 'animate-spin' : ''}`}>↻</span>
            </button>
            <button
              onClick={onClose}
              disabled={activeActionId !== null}
              className="p-2 text-gray-400 hover:text-gray-700 hover:bg-gray-200/60 rounded-lg text-base leading-none transition-colors disabled:opacity-40"
              aria-label="Close modal"
            >
              ✕
            </button>
          </div>
        </div>

        {/* Global Feedback Banners */}
        {actionError && (
          <div className="bg-red-50 border-b border-red-200 p-3.5 text-xs text-red-900 flex items-start justify-between gap-2">
            <div className="flex items-start gap-2">
              <span className="text-red-600 font-bold">⚠️</span>
              <div>
                <strong className="block font-semibold">Action Outcome:</strong>
                {actionError}
              </div>
            </div>
            <button
              onClick={() => setActionError(null)}
              className="text-red-700 hover:text-red-950 font-bold px-1"
            >
              ✕
            </button>
          </div>
        )}

        {actionSuccess && (
          <div className="bg-emerald-50 border-b border-emerald-200 p-3.5 text-xs text-emerald-900 flex items-start justify-between gap-2">
            <div className="flex items-start gap-2">
              <span className="text-emerald-600 font-bold">✓</span>
              <div>
                <strong className="block font-semibold">Success:</strong>
                {actionSuccess}
              </div>
            </div>
            <button
              onClick={() => setActionSuccess(null)}
              className="text-emerald-700 hover:text-emerald-950 font-bold px-1"
            >
              ✕
            </button>
          </div>
        )}

        {/* Filters Bar */}
        <div className="p-3 sm:px-5 border-b border-gray-100 bg-white flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-2.5 text-xs">
          <div className="flex items-center gap-2 flex-wrap">
            <label htmlFor="charger-filter" className="font-semibold text-gray-700 whitespace-nowrap">
              Charger:
            </label>
            <select
              id="charger-filter"
              value={selectedChargerFilter}
              onChange={(e) => setSelectedChargerFilter(e.target.value)}
              className="border border-gray-300 rounded-lg px-2.5 py-1 text-xs bg-white text-gray-800 focus:outline-hidden focus:ring-2 focus:ring-green-600"
            >
              <option value="all">All Chargers ({bookings.length})</option>
              {chargers.map((c) => {
                const count = bookings.filter((b) => b.charger_id === c.id).length
                return (
                  <option key={c.id} value={c.id}>
                    {c.name} ({count})
                  </option>
                )
              })}
            </select>
          </div>

          {/* Status Tabs */}
          <div className="flex items-center gap-1 bg-gray-100 p-1 rounded-lg self-start sm:self-auto overflow-x-auto max-w-full">
            <button
              onClick={() => setStatusFilter('all')}
              className={`px-2.5 py-1 rounded-md font-semibold text-[11px] transition-colors whitespace-nowrap ${
                statusFilter === 'all'
                  ? 'bg-white text-gray-900 shadow-xs'
                  : 'text-gray-600 hover:text-gray-900'
              }`}
            >
              All ({bookings.length})
            </button>
            <button
              onClick={() => setStatusFilter('pending')}
              className={`px-2.5 py-1 rounded-md font-semibold text-[11px] transition-colors whitespace-nowrap ${
                statusFilter === 'pending'
                  ? 'bg-white text-amber-900 shadow-xs'
                  : 'text-gray-600 hover:text-gray-900'
              }`}
            >
              Pending ({pendingCount})
            </button>
            <button
              onClick={() => setStatusFilter('confirmed')}
              className={`px-2.5 py-1 rounded-md font-semibold text-[11px] transition-colors whitespace-nowrap ${
                statusFilter === 'confirmed'
                  ? 'bg-white text-emerald-900 shadow-xs'
                  : 'text-gray-600 hover:text-gray-900'
              }`}
            >
              Confirmed
            </button>
            <button
              onClick={() => setStatusFilter('past')}
              className={`px-2.5 py-1 rounded-md font-semibold text-[11px] transition-colors whitespace-nowrap ${
                statusFilter === 'past'
                  ? 'bg-white text-gray-900 shadow-xs'
                  : 'text-gray-600 hover:text-gray-900'
              }`}
            >
              Past / Cancelled
            </button>
          </div>
        </div>

        {/* Content Body */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-4">
          {loading ? (
            <div className="py-16 text-center space-y-3">
              <div className="w-8 h-8 border-3 border-green-700/30 border-t-green-700 rounded-full animate-spin mx-auto" />
              <p className="text-xs text-gray-500 font-medium">Loading booking requests...</p>
            </div>
          ) : fetchError ? (
            <div className="py-12 text-center space-y-3">
              <div className="w-10 h-10 bg-red-100 rounded-full flex items-center justify-center text-red-600 font-bold mx-auto">
                ⚠️
              </div>
              <p className="text-xs text-red-800 font-semibold">{fetchError}</p>
              <button
                onClick={() => void fetchBookings()}
                className="px-3.5 py-1.5 bg-gray-900 hover:bg-gray-800 text-white rounded-lg text-xs font-semibold transition-colors"
              >
                Retry
              </button>
            </div>
          ) : filteredBookings.length === 0 ? (
            <div className="py-14 text-center space-y-3">
              <div className="w-12 h-12 bg-gray-100 rounded-full flex items-center justify-center mx-auto text-xl text-gray-400">
                📋
              </div>
              <h3 className="text-sm font-bold text-gray-800">No booking requests found</h3>
              <p className="text-xs text-gray-500 max-w-sm mx-auto">
                {selectedChargerFilter !== 'all'
                  ? 'No booking records match the selected charger and status filter.'
                  : 'When drivers submit booking requests for your published availability windows, they will appear here.'}
              </p>
            </div>
          ) : (
            filteredBookings.map((b) => {
              const isOvernight = !isSamePKTDate(b.start_time, b.end_time)
              const badge = getBookingBadge(b.state)
              const isPending = b.state === 'requested'
              const hostActions = getHostBookingActions(
                b,
                currentTimeMs,
              )
              const isExpiredTiming = currentTimeMs > 0 && new Date(b.expires_at).getTime() <= currentTimeMs
              const isActionRunning = activeActionId === b.id

              const chargerName =
                chargerNameMap.get(b.charger_id) || 'Community Wallbox'

              return (
                <div
                  key={b.id}
                  className="bg-white border border-gray-200 rounded-xl p-4 sm:p-5 shadow-xs space-y-3 hover:border-gray-300 transition-colors"
                >
                  {/* Top Line: Charger Name, Booking Ref, Badge, Version */}
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-2.5 border-b border-gray-100">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-bold text-sm text-gray-900">{chargerName}</span>
                      <span className="font-mono text-xs text-gray-500 bg-gray-100 px-2 py-0.5 rounded border border-gray-200">
                        #{b.id.slice(0, 8)}
                      </span>
                      <span className="text-[11px] font-mono text-gray-400">v{b.version}</span>
                    </div>

                    <div className="flex items-center gap-2">
                      <span
                        className={`text-[11px] font-bold px-2.5 py-0.5 rounded-full border ${badge.badgeClass}`}
                      >
                        {badge.label}
                      </span>
                    </div>
                  </div>

                  {/* Schedule & Duration */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs bg-gray-50/70 p-3 rounded-lg border border-gray-100">
                    <div>
                      <span className="text-gray-400 block text-[10px] uppercase font-bold">
                        Scheduled Session (PKT)
                      </span>
                      <span className="font-semibold text-gray-900">
                        {formatPKTDateTime(b.start_time)} –{' '}
                        {formatPKTEndDateTime(b.start_time, b.end_time)}
                      </span>
                      {isOvernight && (
                        <span className="inline-block mt-0.5 text-[11px] text-indigo-700 font-medium">
                          🌙 Overnight session (crosses midnight)
                        </span>
                      )}
                    </div>

                    <div>
                      <span className="text-gray-400 block text-[10px] uppercase font-bold">
                        Duration &amp; Pricing
                      </span>
                      <span className="font-semibold text-gray-900">
                        {formatDuration(b.start_time, b.end_time)} · {b.pricing_currency} {b.pricing_rate}/{b.pricing_unit}
                      </span>
                      <span className="block text-gray-600 text-[11px] mt-0.5">
                        Estimated Total:{' '}
                        {b.estimated_total !== null && b.estimated_total !== undefined ? (
                          <strong className="text-green-800">
                            {b.pricing_currency} {Number(b.estimated_total).toFixed(2)}
                          </strong>
                        ) : (
                          <span className="text-amber-800 italic" title="Energy-based charging or unmetered duration">
                            Total unavailable
                          </span>
                        )}
                      </span>
                    </div>
                  </div>

                  {/* Expiry Banner for Requested State */}
                  {isPending && (
                    <div
                      className={`text-xs p-2.5 rounded-lg border flex items-center justify-between gap-2 ${
                        isExpiredTiming
                          ? 'bg-orange-50 border-orange-200 text-orange-950'
                          : 'bg-amber-50 border-amber-200 text-amber-950'
                      }`}
                    >
                      <div className="flex items-center gap-1.5">
                        <span>⌛</span>
                        <span>
                          <strong>Request Expiry:</strong> {formatPKTDateTime(b.expires_at)}
                        </span>
                      </div>
                      {isExpiredTiming && (
                        <span className="text-[11px] font-bold text-orange-800">
                          (Window passed · responding updates to expired)
                        </span>
                      )}
                    </div>
                  )}

                  {/* Cancellation Reason if present */}
                  {b.cancellation_reason && (
                    <div className="text-xs bg-rose-50 border border-rose-200 p-2.5 rounded-lg text-rose-900">
                      <strong>Decline/Cancellation Note:</strong> &ldquo;{b.cancellation_reason}&rdquo;
                    </div>
                  )}

                  {/* Action Buttons for Eligible Requested Bookings */}
                  {isPending && (
                    <div className="pt-2 flex items-center justify-end gap-2 border-t border-gray-100">
                      <button
                        onClick={() => {
                          setDeclineBooking(b)
                          setDeclineReason('')
                          setConfirmAcceptBooking(null)
                        }}
                        disabled={isActionRunning}
                        className="px-3 py-1.5 text-xs font-semibold text-rose-700 bg-rose-50 hover:bg-rose-100 border border-rose-200 rounded-lg transition-colors disabled:opacity-50"
                      >
                        Decline...
                      </button>

                      <button
                        onClick={() => {
                          setConfirmAcceptBooking(b)
                          setDeclineBooking(null)
                        }}
                        disabled={isActionRunning}
                        className="px-4 py-1.5 text-xs font-bold text-white bg-green-700 hover:bg-green-800 rounded-lg shadow-xs transition-colors disabled:opacity-50 flex items-center gap-1.5"
                      >
                        <span>✓</span>
                        <span>Accept Request</span>
                      </button>
                    </div>
                  )}

                  {/* Phase 3 Step 5: Host session controls */}
                  {b.state === 'checked_in' && (
                    <div className="text-xs bg-blue-50 border border-blue-200 p-2.5 rounded-lg text-blue-950">
                      ⚡ <strong>Driver checked in</strong>
                      {b.checked_in_at
                        ? ` at ${formatPKTDateTime(b.checked_in_at)}`
                        : ''}
                      . Complete the session when charging finishes, or end
                      it early with a reason.
                    </div>
                  )}
                  {hostActions.cancelHint && b.state === 'accepted' && (
                    <p className="text-xs text-gray-500">{hostActions.cancelHint}</p>
                  )}
                  {hostActions.completeHint && b.state === 'checked_in' && (
                    <p className="text-xs text-gray-500">{hostActions.completeHint}</p>
                  )}
                  {(hostActions.canCancel ||
                    hostActions.canComplete ||
                    hostActions.canAbort) && (
                    <div className="pt-2 flex flex-wrap items-center justify-end gap-2 border-t border-gray-100">
                      {hostActions.canComplete && (
                        <button
                          onClick={() => openHostAction(b, 'complete')}
                          disabled={isActionRunning}
                          className="px-4 py-1.5 text-xs font-bold text-white bg-green-700 hover:bg-green-800 rounded-lg shadow-xs transition-colors disabled:opacity-50"
                        >
                          🏁 Complete Session
                        </button>
                      )}
                      {hostActions.canCancel && (
                        <button
                          onClick={() => openHostAction(b, 'cancel')}
                          disabled={isActionRunning}
                          className="px-3 py-1.5 text-xs font-semibold text-rose-700 bg-rose-50 hover:bg-rose-100 border border-rose-200 rounded-lg transition-colors disabled:opacity-50"
                        >
                          Cancel Booking...
                        </button>
                      )}
                      {hostActions.canAbort && (
                        <button
                          onClick={() => openHostAction(b, 'abort')}
                          disabled={isActionRunning}
                          className="px-3 py-1.5 text-xs font-semibold text-rose-700 bg-rose-50 hover:bg-rose-100 border border-rose-200 rounded-lg transition-colors disabled:opacity-50"
                        >
                          End Session Early...
                        </button>
                      )}
                    </div>
                  )}
                </div>
              )
            })
          )}
        </div>

        {/* Confirmation Modal: Accept Request */}
        {confirmAcceptBooking && (
          <div
            className="fixed inset-0 z-60 flex items-center justify-center p-4 bg-black/50"
            role="presentation"
          >
            <div
              className="w-full max-w-md bg-white rounded-xl p-5 shadow-2xl border border-gray-200 space-y-4"
              role="alertdialog"
              aria-labelledby="confirm-accept-title"
              aria-describedby="confirm-accept-desc"
            >
              <div className="flex items-center gap-2">
                <span className="w-8 h-8 rounded-full bg-emerald-100 text-emerald-800 flex items-center justify-center font-bold text-sm">
                  ✓
                </span>
                <h3 id="confirm-accept-title" className="font-bold text-base text-gray-900">
                  Confirm Booking Acceptance
                </h3>
              </div>

              <div id="confirm-accept-desc" className="text-xs text-gray-600 space-y-2">
                <p>
                  You are confirming the booking reservation for{' '}
                  <strong className="text-gray-900">
                    {chargerNameMap.get(confirmAcceptBooking.charger_id) || 'this charger'}
                  </strong>
                  .
                </p>

                <div className="bg-gray-50 p-2.5 rounded-lg border border-gray-200 space-y-1">
                  <div>
                    <strong>Timeslot (PKT):</strong>{' '}
                    {formatPKTDateTime(confirmAcceptBooking.start_time)} –{' '}
                    {formatPKTEndDateTime(confirmAcceptBooking.start_time, confirmAcceptBooking.end_time)}
                  </div>
                  <div>
                    <strong>Duration:</strong>{' '}
                    {formatDuration(confirmAcceptBooking.start_time, confirmAcceptBooking.end_time)}
                  </div>
                </div>

                <p className="text-amber-800 bg-amber-50 p-2 rounded border border-amber-200 text-[11px]">
                  ⚠️ Accepting will confirm this reservation and{' '}
                  <strong>automatically decline any other pending requests</strong> that overlap this timeslot.
                </p>
              </div>

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-gray-100">
                <button
                  onClick={() => setConfirmAcceptBooking(null)}
                  disabled={activeActionId !== null}
                  className="px-3 py-1.5 border border-gray-300 rounded-lg text-xs font-semibold text-gray-700 hover:bg-gray-50 transition-colors disabled:opacity-50"
                >
                  Cancel
                </button>
                <button
                  onClick={() => void handleRespond(confirmAcceptBooking, 'accept')}
                  disabled={activeActionId !== null}
                  className="px-4 py-1.5 bg-green-700 hover:bg-green-800 text-white rounded-lg text-xs font-bold transition-colors disabled:opacity-50 flex items-center gap-1.5 shadow-xs"
                >
                  {activeActionId === confirmAcceptBooking.id ? (
                    <>
                      <span className="w-3.5 h-3.5 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                      <span>Accepting...</span>
                    </>
                  ) : (
                    <span>Confirm Acceptance</span>
                  )}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Decline Prompt Modal */}
        {declineBooking && (
          <div
            className="fixed inset-0 z-60 flex items-center justify-center p-4 bg-black/50"
            role="presentation"
          >
            <div
              className="w-full max-w-md bg-white rounded-xl p-5 shadow-2xl border border-gray-200 space-y-4"
              role="alertdialog"
              aria-labelledby="decline-title"
              aria-describedby="decline-desc"
            >
              <div className="flex items-center gap-2">
                <span className="w-8 h-8 rounded-full bg-rose-100 text-rose-800 flex items-center justify-center font-bold text-sm">
                  ✕
                </span>
                <h3 id="decline-title" className="font-bold text-base text-gray-900">
                  Decline Booking Request
                </h3>
              </div>

              <form
                onSubmit={(e: FormEvent) => {
                  e.preventDefault()
                  void handleRespond(declineBooking, 'decline', declineReason)
                }}
                className="space-y-3"
              >
                <p id="decline-desc" className="text-xs text-gray-600">
                  Decline request #{declineBooking.id.slice(0, 8)} for{' '}
                  <strong className="text-gray-900">
                    {chargerNameMap.get(declineBooking.charger_id) || 'this charger'}
                  </strong>
                  .
                </p>

                <div>
                  <label htmlFor="decline-reason" className="block text-xs font-semibold text-gray-700 mb-1">
                    Decline Reason (Optional)
                  </label>
                  <textarea
                    id="decline-reason"
                    rows={2}
                    value={declineReason}
                    onChange={(e) => setDeclineReason(e.target.value)}
                    placeholder="e.g. Host unavailable at this time, charger undergoing maintenance"
                    maxLength={200}
                    className="w-full text-xs p-2.5 border border-gray-300 rounded-lg focus:outline-hidden focus:ring-2 focus:ring-rose-500 bg-white"
                  />
                  <span className="text-[10px] text-gray-400 block text-right mt-0.5">
                    {declineReason.length}/200 characters
                  </span>
                </div>

                <div className="flex items-center justify-end gap-2 pt-2 border-t border-gray-100">
                  <button
                    type="button"
                    onClick={() => {
                      setDeclineBooking(null)
                      setDeclineReason('')
                    }}
                    disabled={activeActionId !== null}
                    className="px-3 py-1.5 border border-gray-300 rounded-lg text-xs font-semibold text-gray-700 hover:bg-gray-50 transition-colors disabled:opacity-50"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={activeActionId !== null}
                    className="px-4 py-1.5 bg-rose-700 hover:bg-rose-800 text-white rounded-lg text-xs font-bold transition-colors disabled:opacity-50 flex items-center gap-1.5 shadow-xs"
                  >
                    {activeActionId === declineBooking.id ? (
                      <>
                        <span className="w-3.5 h-3.5 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                        <span>Declining...</span>
                      </>
                    ) : (
                      <span>Decline Request</span>
                    )}
                  </button>
                </div>
              </form>
            </div>
          </div>
        )}


        {/* Phase 3 Step 5 Prompt Modal: host cancel / complete / abort */}
        {hostActionBooking && hostAction && (
          <div
            className="fixed inset-0 z-60 flex items-center justify-center p-4 bg-black/50"
            role="presentation"
          >
            <div
              className="w-full max-w-md bg-white rounded-xl p-5 shadow-2xl border border-gray-200 space-y-4"
              role="alertdialog"
              aria-labelledby="host-action-title"
              aria-describedby="host-action-desc"
            >
              <div className="flex items-center gap-2">
                <span
                  className={`w-8 h-8 rounded-full flex items-center justify-center font-bold text-sm ${
                    hostAction === 'complete'
                      ? 'bg-emerald-100 text-emerald-800'
                      : 'bg-rose-100 text-rose-800'
                  }`}
                >
                  {hostAction === 'complete' ? '🏁' : '✕'}
                </span>
                <h3 id="host-action-title" className="font-bold text-base text-gray-900">
                  {hostAction === 'cancel' && 'Cancel Confirmed Booking'}
                  {hostAction === 'complete' && 'Complete Charging Session'}
                  {hostAction === 'abort' && 'End Session Early'}
                </h3>
              </div>

              <form
                onSubmit={(e: FormEvent) => {
                  e.preventDefault()
                  void handleHostAction(hostActionBooking, hostAction, hostActionReason)
                }}
                className="space-y-3"
              >
                <p id="host-action-desc" className="text-xs text-gray-600">
                  {hostAction === 'cancel' && (
                    <>
                      Cancel booking #{hostActionBooking.id.slice(0, 8)} for{' '}
                      <strong className="text-gray-900">
                        {chargerNameMap.get(hostActionBooking.charger_id) || 'this charger'}
                      </strong>
                      ? The driver will see your reason. This cannot be undone.
                    </>
                  )}
                  {hostAction === 'complete' && (
                    <>
                      Mark session #{hostActionBooking.id.slice(0, 8)} as
                      completed? Only do this once the driver has finished
                      charging.
                    </>
                  )}
                  {hostAction === 'abort' && (
                    <>
                      End session #{hostActionBooking.id.slice(0, 8)} early?
                      The driver will see your reason.
                    </>
                  )}
                </p>

                <div className="bg-gray-50 p-2.5 rounded-lg border border-gray-200 text-xs space-y-1">
                  <div>
                    <strong>Timeslot (PKT):</strong>{' '}
                    {formatPKTDateTime(hostActionBooking.start_time)} –{' '}
                    {formatPKTEndDateTime(
                      hostActionBooking.start_time,
                      hostActionBooking.end_time,
                    )}
                  </div>
                  <div>
                    <strong>Duration:</strong>{' '}
                    {formatDuration(
                      hostActionBooking.start_time,
                      hostActionBooking.end_time,
                    )}
                  </div>
                </div>

                {(hostAction === 'cancel' || hostAction === 'abort') && (
                  <div>
                    <label
                      htmlFor="host-action-reason"
                      className="block text-xs font-semibold text-gray-700 mb-1"
                    >
                      Reason (required, at least 10 characters)
                    </label>
                    <textarea
                      id="host-action-reason"
                      rows={2}
                      value={hostActionReason}
                      onChange={(e) => setHostActionReason(e.target.value)}
                      placeholder={
                        hostAction === 'cancel'
                          ? 'e.g. Charger needs urgent maintenance that day'
                          : 'e.g. Power outage at the premises, session cannot continue'
                      }
                      maxLength={200}
                      className="w-full text-xs p-2.5 border border-gray-300 rounded-lg focus:outline-hidden focus:ring-2 focus:ring-rose-500 bg-white"
                    />
                    <span className="text-[10px] text-gray-400 block text-right mt-0.5">
                      {hostActionReason.trim().length}/10 minimum ·{' '}
                      {hostActionReason.length}/200 characters
                    </span>
                  </div>
                )}

                <div className="flex items-center justify-end gap-2 pt-2 border-t border-gray-100">
                  <button
                    type="button"
                    onClick={() => {
                      setHostActionBooking(null)
                      setHostAction(null)
                      setHostActionReason('')
                    }}
                    disabled={activeActionId !== null}
                    className="px-3 py-1.5 border border-gray-300 rounded-lg text-xs font-semibold text-gray-700 hover:bg-gray-50 transition-colors disabled:opacity-50"
                  >
                    Back
                  </button>
                  <button
                    type="submit"
                    disabled={
                      activeActionId !== null ||
                      ((hostAction === 'cancel' || hostAction === 'abort') &&
                        !isValidMandatoryReason(hostActionReason))
                    }
                    className={`px-4 py-1.5 text-white rounded-lg text-xs font-bold transition-colors disabled:opacity-50 flex items-center gap-1.5 shadow-xs ${
                      hostAction === 'complete'
                        ? 'bg-green-700 hover:bg-green-800'
                        : 'bg-rose-700 hover:bg-rose-800'
                    }`}
                  >
                    {activeActionId === hostActionBooking.id ? (
                      <>
                        <span className="w-3.5 h-3.5 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                        <span>Working...</span>
                      </>
                    ) : (
                      <span>
                        {hostAction === 'cancel' && 'Yes, Cancel Booking'}
                        {hostAction === 'complete' && 'Yes, Completed'}
                        {hostAction === 'abort' && 'Yes, End Session'}
                      </span>
                    )}
                  </button>
                </div>
              </form>
            </div>
          </div>
        )}

        {/* Footer */}
        <div className="p-3 sm:px-5 bg-gray-50 border-t border-gray-200 flex items-center justify-between text-xs text-gray-500">
          <span>
            {filteredBookings.length} {filteredBookings.length === 1 ? 'booking' : 'bookings'} displayed
          </span>
          <button
            onClick={onClose}
            className="px-4 py-1.5 bg-gray-200 hover:bg-gray-300 text-gray-800 rounded-lg font-semibold transition-colors text-xs"
          >
            Close
          </button>
        </div>
      </div>
    </div>,
    document.body
  )
}
