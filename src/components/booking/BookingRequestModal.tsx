import { useState, useEffect, useRef, useCallback, type FormEvent } from 'react'
import { createPortal } from 'react-dom'
import { useAuth } from '../../contexts/AuthContext'
import { supabase, isSupabaseConfigured } from '../../supabaseClient'
import type { Charger, ChargerAvailabilityWindow, Booking } from '../../types/charger'
import {
  formatPKTDateTime,
  formatPKTEndDateTime,
  formatDuration,
  isSamePKTDate,
  pktLocalInputToUtcIso,
  utcIsoToPktLocalInput,
  getDefaultBookingTimesPKT,
  getWindowStatus,
} from '../../utils/dateTimeUtils.ts'
import {
  type SelectedTimes,
  type UnresolvedBookingRequest,
  computeSafeWindowStart,
  getUnresolvedRequest,
  getLatestUnresolvedRequest,
  saveUnresolvedRequest,
  clearUnresolvedRequest,
  validateAndPrepareBookingSubmission,
  validateFetchedBooking,
  getBookingStateConfig,
} from '../../utils/bookingUtils.ts'

interface BookingRequestModalProps {
  isOpen: boolean
  charger: Charger | null
  onClose: () => void
  onSuccess?: (booking: Booking, isReplay: boolean) => void
}

interface ConfirmedLocationDisclosure {
  exact_lat: number
  exact_lng: number
  exact_address: string
  public_access_instructions: string
  disclosure_valid_until: string
}

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

export default function BookingRequestModal({
  isOpen,
  charger,
  onClose,
  onSuccess,
}: BookingRequestModalProps) {
  const { user } = useAuth()
  const dialogRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<Element | null>(null)
  const prevInertRef = useRef<boolean | null>(null)
  const rafFocusRef = useRef<number | null>(null)
  const isMountedRef = useRef<boolean>(true)
  const modalSessionRef = useRef<number>(0)
  const fetchSeqRef = useRef<number>(0)
  const activeChargerIdRef = useRef<string | null>(null)
  const mutationSeqRef = useRef<number>(0)
  const activeSubmitOpIdRef = useRef<number | null>(null)
  const isSubmittingRef = useRef<boolean>(false)
  const activeRecoveryRef = useRef<UnresolvedBookingRequest | null>(null)

  // Availability windows state
  const [windows, setWindows] = useState<ChargerAvailabilityWindow[]>([])
  const [loadingWindows, setLoadingWindows] = useState(true)
  const [windowsError, setWindowsError] = useState<string | null>(null)

  // Form input state: store selected start and end together in a single snapshot
  const [selectedTimes, setSelectedTimes] = useState<SelectedTimes>(() => getDefaultBookingTimesPKT())
  const [formError, setFormError] = useState<string | null>(null)
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [activeRecovery, setActiveRecovery] = useState<UnresolvedBookingRequest | null>(null)

  // Result state
  const [submittedBooking, setSubmittedBooking] = useState<Booking | null>(null)
  const [confirmedLocation, setConfirmedLocation] = useState<ConfirmedLocationDisclosure | null>(null)
  const [isReplay, setIsReplay] = useState(false)
  const [canRetry, setCanRetry] = useState(false)

  // Discovered unresolved request scoped to the current user and charger
  const discoveredUnresolved =
    isOpen && charger && user
      ? getLatestUnresolvedRequest(user.id, charger.id)
      : null

  // Helper to verify whether an asynchronous operation still belongs to the current session & charger
  const isOperationCurrent = useCallback(
    (opSessionId: number, opChargerId: string) => {
      return (
        isMountedRef.current &&
        isOpen &&
        activeChargerIdRef.current === opChargerId &&
        modalSessionRef.current === opSessionId
      )
    },
    [isOpen]
  )

  // Reset state synchronously during render when modal opens or charger/user changes
  const [prevModalKey, setPrevModalKey] = useState<string | null>(null)
  const currentModalKey = isOpen && charger ? `${charger.id}:${user?.id ?? 'anon'}` : null

  if (currentModalKey !== prevModalKey) {
    setPrevModalKey(currentModalKey)
    if (currentModalKey !== null) {
      setWindows([])
      setWindowsError(null)
      setFormError(null)
      setSubmittedBooking(null)
      setConfirmedLocation(null)
      setIsReplay(false)
      setCanRetry(false)
      setLoadingWindows(true)
      setIsSubmitting(false)
      setActiveRecovery(null)

      const defaults = getDefaultBookingTimesPKT()
      setSelectedTimes({ startLocal: defaults.startLocal, endLocal: defaults.endLocal })
    }
  }

  // Manage component lifecycle & focus
  useEffect(() => {
    isMountedRef.current = true
    return () => {
      isMountedRef.current = false
      modalSessionRef.current += 1
      activeChargerIdRef.current = null
      activeSubmitOpIdRef.current = null
      isSubmittingRef.current = false
      activeRecoveryRef.current = null
      if (rafFocusRef.current !== null) {
        cancelAnimationFrame(rafFocusRef.current)
        rafFocusRef.current = null
      }
    }
  }, [])

  useEffect(() => {
    activeRecoveryRef.current = activeRecovery
  }, [activeRecovery])

  // Fetch verified confidential location details via get_booking_location RPC for accepted/checked_in bookings
  useEffect(() => {
    if (!submittedBooking || !user) {
      setConfirmedLocation(null)
      return
    }

    if (submittedBooking.state === 'accepted' || submittedBooking.state === 'checked_in') {
      let isCancelled = false
      async function fetchLocation() {
        try {
          const { data, error } = await supabase.rpc('get_booking_location', {
            p_booking_id: submittedBooking!.id,
          })
          if (!isCancelled && !error && data && Array.isArray(data) && data.length > 0) {
            setConfirmedLocation(data[0] as ConfirmedLocationDisclosure)
          }
        } catch {
          // Non-critical location fetch failure: fallback handled in UI
        }
      }
      void fetchLocation()
      return () => {
        isCancelled = true
      }
    } else {
      setConfirmedLocation(null)
    }
  }, [submittedBooking, user])

  // Modal session increment, background inert handling, and cleanup invalidation
  useEffect(() => {
    if (!isOpen || !charger) return

    modalSessionRef.current += 1
    activeChargerIdRef.current = charger.id
    activeSubmitOpIdRef.current = null
    isSubmittingRef.current = false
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
      // Invalidate session on close so pending async operations cannot update UI or invoke onSuccess
      modalSessionRef.current += 1
      activeChargerIdRef.current = null
      activeSubmitOpIdRef.current = null
      isSubmittingRef.current = false
      activeRecoveryRef.current = null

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
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, charger?.id, user?.id])

  // Fetch host availability windows for the current charger
  const fetchWindows = useCallback(async () => {
    if (!charger || !isOpen) return

    fetchSeqRef.current += 1
    const currentSeq = fetchSeqRef.current
    const currentSession = modalSessionRef.current
    const currentChargerId = charger.id
    const currentUserId = user?.id

    setLoadingWindows(true)
    setWindowsError(null)

    try {
      const nowIso = new Date().toISOString()
      const { data, error } = await supabase
        .from('charger_availability_windows')
        .select('*')
        .eq('charger_id', currentChargerId)
        .gte('end_time', nowIso)
        .order('start_time', { ascending: true })

      if (!isOperationCurrent(currentSession, currentChargerId) || fetchSeqRef.current !== currentSeq) {
        return
      }

      if (error) {
        setWindowsError(error.message)
        setWindows([])
      } else {
        const rows = (data as ChargerAvailabilityWindow[]) || []
        setWindows(rows)

        // Store selected start/end together: update from current selection snapshot with zero side effects
        setSelectedTimes((currentTimes) => {
          const curStartUtc = pktLocalInputToUtcIso(currentTimes.startLocal)
          const curEndUtc = pktLocalInputToUtcIso(currentTimes.endLocal)

          // 1. Strictly preserve unresolved recovery selections during refresh
          const isRecoverySelected = Boolean(
            activeRecoveryRef.current ||
            (currentUserId && curStartUtc && curEndUtc && getUnresolvedRequest(currentUserId, currentChargerId, curStartUtc, curEndUtc))
          )

          if (isRecoverySelected) {
            return currentTimes
          }

          // 2. Preserve valid user selection if covered by new rows
          const curStartMs = curStartUtc ? new Date(curStartUtc).getTime() : NaN
          const curEndMs = curEndUtc ? new Date(curEndUtc).getTime() : NaN
          const isCovered =
            !isNaN(curStartMs) &&
            !isNaN(curEndMs) &&
            curEndMs - curStartMs >= 30 * 60 * 1000 &&
            curEndMs - curStartMs <= 8 * 60 * 60 * 1000 &&
            curStartMs >= Date.now() + 35 * 60 * 1000 &&
            rows.some((w) => {
              const wStart = new Date(w.start_time).getTime()
              const wEnd = new Date(w.end_time).getTime()
              return wStart <= curStartMs && wEnd >= curEndMs
            })

          if (isCovered) {
            return currentTimes
          }

          // 3. Otherwise propose from first available safe window
          for (const win of rows) {
            const safe = computeSafeWindowStart(win.start_time, win.end_time)
            if (safe) {
              return { startLocal: safe.startLocal, endLocal: safe.endLocal }
            }
          }

          return currentTimes
        })
      }
    } catch (err: unknown) {
      if (!isOperationCurrent(currentSession, currentChargerId) || fetchSeqRef.current !== currentSeq) {
        return
      }
      setWindowsError(err instanceof Error ? err.message : 'Failed to load availability windows')
      setWindows([])
    } finally {
      if (isOperationCurrent(currentSession, currentChargerId) && fetchSeqRef.current === currentSeq) {
        setLoadingWindows(false)
      }
    }
  }, [charger, isOpen, isOperationCurrent, user])

  useEffect(() => {
    if (isOpen && charger) {
      // oxlint-disable-next-line react/set-state-in-effect
      void fetchWindows()
    }
  }, [isOpen, charger, fetchWindows])

  // Keyboard navigation: Escape to dismiss, Tab focus trap
  useEffect(() => {
    if (!isOpen) return

    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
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
  }, [isOpen, onClose])

  // Quick-select a window from the published schedule
  function handleSelectWindow(win: ChargerAvailabilityWindow) {
    const safeTimes = computeSafeWindowStart(win.start_time, win.end_time)
    if (!safeTimes) {
      setFormError(
        'This window does not have enough remaining duration for a 30-minute booking with the required 35-minute lead time.'
      )
      return
    }

    setSelectedTimes({ startLocal: safeTimes.startLocal, endLocal: safeTimes.endLocal })
    setActiveRecovery(null)
    activeRecoveryRef.current = null
    setFormError(null)
  }

  // Core submission & recovery execution
  async function executeBookingSubmission(
    startUtc: string | null,
    endUtc: string | null,
    recoveryTarget: UnresolvedBookingRequest | null
  ) {
    if (isSubmittingRef.current || !charger) return

    const opSessionId = modalSessionRef.current
    const opChargerId = charger.id

    // Validate and prepare submission parameters via strict production helper (fail closed on any exception)
    let validation
    try {
      validation = validateAndPrepareBookingSubmission({
        userId: user?.id,
        chargerId: charger.id,
        startUtc,
        endUtc,
        recoveryTarget,
        windows,
      })
    } catch (valErr: unknown) {
      setFormError(valErr instanceof Error ? valErr.message : 'Unable to validate booking request.')
      setCanRetry(false)
      return
    }

    if (!validation.success) {
      setFormError(validation.error || 'Unable to submit booking request.')
      if (validation.isMismatch) {
        // Strict fail closed: retain unresolved record in storage, alert user to reconcile selection
        setCanRetry(false)
      }
      return
    }

    const idempotencyKey = validation.idempotencyKey!
    const userId = user!.id

    // Persist durably BEFORE any fresh RPC; fail closed if browser storage write fails
    const persistBeforeRpc = saveUnresolvedRequest({
      userId,
      chargerId: charger.id,
      startUtc: startUtc!,
      endUtc: endUtc!,
      idempotencyKey,
      bookingId: validation.bookingId,
      createdAt: recoveryTarget?.createdAt || Date.now(),
    })

    if (!persistBeforeRpc.success) {
      setFormError(
        persistBeforeRpc.error ||
          'Unable to durably save booking request state. Submission aborted to prevent duplicate booking.'
      )
      setCanRetry(false)
      return
    }

    // Synchronously acquire lock & assign operation ID
    mutationSeqRef.current += 1
    const mutationOpId = mutationSeqRef.current
    activeSubmitOpIdRef.current = mutationOpId
    isSubmittingRef.current = true
    setIsSubmitting(true)
    setFormError(null)

    try {
      let bookingId = validation.bookingId
      let isReplay = Boolean(recoveryTarget?.bookingId || validation.bookingId)

      // If we don't already have a booking ID from previous partial success, call RPC
      if (!bookingId) {
        const { data: rpcRes, error: rpcErr } = await supabase.rpc('request_booking', {
          p_charger_id: charger.id,
          p_start_time: startUtc,
          p_end_time: endUtc,
          p_idempotency_key: idempotencyKey,
        })

        if (!isOperationCurrent(opSessionId, opChargerId)) return

        if (rpcErr) {
          setFormError(rpcErr.message)
          setCanRetry(true)
          return
        }

        const res = rpcRes as {
          success: boolean
          id: string
          state: string
          idempotent_replay: boolean
          version: number
        }

        if (!res || !res.id) {
          setFormError('Unexpected server response: booking ID missing.')
          setCanRetry(true)
          return
        }

        bookingId = res.id
        isReplay = Boolean(res.idempotent_replay)

        // Update unresolved store with confirmed bookingId so any retry directly recovers
        const persistPostRpc = saveUnresolvedRequest({
          userId,
          chargerId: charger.id,
          startUtc: startUtc!,
          endUtc: endUtc!,
          idempotencyKey,
          bookingId,
          createdAt: recoveryTarget?.createdAt || Date.now(),
        })
        if (!persistPostRpc.success) {
          setFormError(
            `Request registered on server (ID: ${bookingId.slice(0, 8)}), but browser storage update failed: ${
              persistPostRpc.error || 'Storage write error'
            }.`
          )
          setCanRetry(false)
          return
        }
      }

      // Query the created booking record from public.bookings (driver RLS permitted)
      const { data: bookingData, error: bookingFetchErr } = await supabase
        .from('bookings')
        .select('*')
        .eq('id', bookingId)
        .single()

      if (!isOperationCurrent(opSessionId, opChargerId)) return

      if (bookingFetchErr || !bookingData) {
        // Successful RPC followed by failed details fetch: handle as recovery of existing request
        setFormError(
          `Request registered on server (ID: ${bookingId.slice(0, 8)}), but failed to load booking details: ${
            bookingFetchErr?.message || 'Network error'
          }. Click Retry to recover.`
        )
        setCanRetry(true)
        return
      }

      const booking = bookingData as Booking

      // Rigorously validate fetched record before display or clearing storage
      const fetchValidation = validateFetchedBooking({
        booking,
        expectedUserId: userId,
        expectedChargerId: charger.id,
        expectedIdempotencyKey: idempotencyKey,
        expectedStartUtc: startUtc!,
        expectedEndUtc: endUtc!,
      })

      if (!fetchValidation.valid) {
        setFormError(
          `Booking record validation failed: ${fetchValidation.error}. Unresolved request retained in storage.`
        )
        setCanRetry(false)
        return
      }

      setSubmittedBooking(booking)
      setIsReplay(isReplay)
      setCanRetry(false)
      setActiveRecovery(null)
      activeRecoveryRef.current = null

      // Once booking is loaded and verified, clear from unresolved store
      clearUnresolvedRequest(userId, charger.id, startUtc!, endUtc!)

      onSuccess?.(booking, isReplay)
    } catch (err: unknown) {
      if (!isOperationCurrent(opSessionId, opChargerId)) return
      setFormError(err instanceof Error ? err.message : 'Failed to submit booking request')
      setCanRetry(true)
    } finally {
      if (activeSubmitOpIdRef.current === mutationOpId) {
        isSubmittingRef.current = false
        if (isMountedRef.current) {
          setIsSubmitting(false)
        }
      }
    }
  }

  // Handle booking form submission
  async function handleSubmitBooking(e: FormEvent) {
    e.preventDefault()
    const startUtc = pktLocalInputToUtcIso(selectedTimes.startLocal)
    const endUtc = pktLocalInputToUtcIso(selectedTimes.endLocal)
    await executeBookingSubmission(startUtc, endUtc, activeRecovery)
  }

  // Handle "Recover previous request" action from the discovery banner
  async function handleApplyRecovery(req: UnresolvedBookingRequest) {
    const startUtcStr = typeof req.startUtc === 'string' ? req.startUtc : ''
    const endUtcStr = typeof req.endUtc === 'string' ? req.endUtc : ''
    const startLocal = utcIsoToPktLocalInput(startUtcStr)
    const endLocal = utcIsoToPktLocalInput(endUtcStr)
    setSelectedTimes({ startLocal, endLocal })
    setActiveRecovery(req)
    activeRecoveryRef.current = req
    setFormError(null)
    await executeBookingSubmission(startUtcStr, endUtcStr, req)
  }

  if (!isOpen || !charger) return null

  // Format pricing preview in request form
  const startUtc = pktLocalInputToUtcIso(selectedTimes.startLocal)
  const endUtc = pktLocalInputToUtcIso(selectedTimes.endLocal)
  const durationStr = startUtc && endUtc ? formatDuration(startUtc, endUtc) : ''
  const isOvernight = startUtc && endUtc ? !isSamePKTDate(startUtc, endUtc) : false
  const isUnresolvedSlot = Boolean(
    activeRecovery ||
    (user && startUtc && endUtc && getUnresolvedRequest(user.id, charger.id, startUtc, endUtc))
  )

  // Safe pricing estimate preview
  let estimatedCostStr = 'Total unavailable'
  let estimatedCostExplanation =
    charger.pricing.unit === 'kWh'
      ? 'Energy-based rate: Estimated total is unavailable in advance because electricity consumption depends on your vehicle charging session.'
      : 'Pricing depends on hourly rates and applicable fees.'

  if (charger.pricing.unit === 'hour' && startUtc && endUtc) {
    const sMs = new Date(startUtc).getTime()
    const eMs = new Date(endUtc).getTime()
    if (!isNaN(sMs) && !isNaN(eMs) && eMs > sMs) {
      const durHours = (eMs - sMs) / (3600 * 1000)
      const rateNum = Number(charger.pricing.rate)
      const parseFee = (feeStr: string | null | undefined): number | null => {
        if (!feeStr || !feeStr.trim() || feeStr.trim().toLowerCase() === 'free') return 0
        const m = feeStr.trim().match(/^[0-9]+(\.[0-9]{1,2})?$/)
        return m ? parseFloat(feeStr.trim()) : null
      }

      const sessionFeeNum = parseFee(charger.pricing.sessionFee)
      const parkingFeeNum = parseFee(charger.pricing.parkingFee)

      if (sessionFeeNum !== null && parkingFeeNum !== null && !isNaN(rateNum)) {
        const est = Math.round((rateNum * durHours + sessionFeeNum + parkingFeeNum) * 100) / 100
        estimatedCostStr = `${charger.pricing.currency} ${est.toFixed(2)}`
        estimatedCostExplanation = `Calculated as: ${charger.pricing.currency} ${rateNum}/hr × ${durHours.toFixed(
          2
        )} hrs + session/parking fees.`
      } else {
        estimatedCostExplanation =
          'Hourly listing with variable fee terms; final pricing terms are confirmed by the host.'
      }
    }
  }

  // Button disability calculation:
  // Recovery remains available even when availability is empty or unavailable!
  const isSubmitDisabled =
    isSubmitting ||
    !user ||
    (!isUnresolvedSlot && (loadingWindows || windows.length === 0))

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="booking-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        className="bg-white rounded-2xl shadow-2xl max-w-lg w-full overflow-hidden border border-gray-100 flex flex-col focus:outline-none"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="bg-gradient-to-r from-teal-900 via-gray-900 to-gray-900 text-white p-4 sm:p-5 flex items-start justify-between gap-3">
          <div>
            <div className="flex items-center gap-2 mb-1 flex-wrap">
              <span className="text-[11px] font-bold uppercase tracking-wider px-2 py-0.5 rounded bg-teal-400 text-teal-950">
                Community Charger
              </span>
              <span className="text-xs text-gray-300 font-mono">
                ID: {charger.id.slice(0, 8)}...
              </span>
            </div>
            <h2 id="booking-modal-title" className="text-lg sm:text-xl font-bold leading-tight">
              {submittedBooking
                ? submittedBooking.state === 'requested'
                  ? 'Booking Request Submitted'
                  : 'Booking Reservation Details'
                : `Request Booking: ${charger.name}`}
            </h2>
            <p className="text-xs text-teal-100 mt-1">
              📍 Approximate neighbourhood: {charger.area}, {charger.city}
            </p>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="text-gray-400 hover:text-white p-1 rounded-lg text-lg leading-none transition-colors"
            aria-label="Close booking modal"
          >
            ✕
          </button>
        </div>

        {/* Modal Body */}
        <div className="p-4 sm:p-5 space-y-4 max-h-[78vh] overflow-y-auto text-xs sm:text-sm text-gray-700">
          {!isSupabaseConfigured ? (
            <div className="bg-amber-50 border border-amber-300 rounded-xl p-4 text-amber-900 text-xs">
              <h3 className="font-bold mb-1">Configuration Required</h3>
              <p>Database is not configured for community bookings.</p>
            </div>
          ) : submittedBooking ? (
            /* ── VIEW B: SUCCESS / SUBMITTED DETAILS ─────────────────────────────── */
            <div className="space-y-4">
              {/* Status Banner */}
              {(() => {
                const stateConfig = getBookingStateConfig(submittedBooking.state)
                return (
                  <div className={`border rounded-xl p-3.5 space-y-1.5 ${stateConfig.bannerClass}`}>
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 font-bold text-sm">
                        <span className="text-base">{stateConfig.icon}</span>
                        <span>{stateConfig.title}</span>
                      </div>
                      <span className={`text-[10px] uppercase font-bold tracking-wider px-2 py-0.5 rounded ${stateConfig.badgeClass}`}>
                        State: {submittedBooking.state}
                      </span>
                    </div>
                    {isReplay && (
                      <p className="text-[11px] font-medium opacity-90">
                        ℹ️ Idempotent replay: Your previous booking request was returned unchanged.
                      </p>
                    )}
                    <p className="text-xs pt-1 border-t border-black/10 leading-relaxed">
                      {stateConfig.description}
                    </p>
                  </div>
                )
              })()}

              {/* Scheduled Session Times */}
              <div className="border border-gray-200 rounded-xl p-3.5 space-y-2 bg-gray-50/60">
                <h3 className="font-bold text-gray-900 text-xs uppercase tracking-wider flex items-center justify-between">
                  <span>Scheduled Session (Pakistan Time)</span>
                  <span className="text-green-700 font-semibold normal-case">
                    Duration: {formatDuration(submittedBooking.start_time, submittedBooking.end_time)}
                  </span>
                </h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                  <div className="bg-white p-2.5 rounded-lg border border-gray-200">
                    <span className="text-gray-500 block text-[10px] uppercase font-bold">Start Time</span>
                    <span className="font-bold text-gray-900 text-sm">
                      {formatPKTDateTime(submittedBooking.start_time)}
                    </span>
                  </div>
                  <div className="bg-white p-2.5 rounded-lg border border-gray-200">
                    <span className="text-gray-500 block text-[10px] uppercase font-bold">End Time</span>
                    <span className="font-bold text-gray-900 text-sm">
                      {formatPKTEndDateTime(submittedBooking.start_time, submittedBooking.end_time)}
                    </span>
                  </div>
                </div>
                {!isSamePKTDate(submittedBooking.start_time, submittedBooking.end_time) && (
                  <div className="text-[11px] text-indigo-700 bg-indigo-50 border border-indigo-200 rounded p-2 flex items-center gap-1.5">
                    <span>🌙</span>
                    <span>Overnight session: session spans across multiple calendar days in Pakistan Time.</span>
                  </div>
                )}
              </div>

              {/* Server Expiry Deadline - strictly scoped to pending requested state */}
              {submittedBooking.state === 'requested' && (
                <div className="border border-red-200 bg-red-50/60 rounded-xl p-3.5 space-y-1">
                  <span className="text-red-800 text-[10px] uppercase font-bold tracking-wider block">
                    Request Expiry Deadline
                  </span>
                  <p className="font-bold text-red-950 text-sm">
                    {formatPKTDateTime(submittedBooking.expires_at)}
                  </p>
                  <p className="text-[11px] text-red-800 leading-snug">
                    If the host does not accept or decline before this deadline, the request will automatically expire.
                  </p>
                </div>
              )}

              {/* Pricing Snapshot */}
              <div className="border border-gray-200 rounded-xl p-3.5 space-y-2">
                <h3 className="font-bold text-gray-900 text-xs uppercase tracking-wider">
                  Pricing Terms &amp; Snapshot
                </h3>
                <div className="flex items-baseline justify-between border-b border-gray-100 pb-2">
                  <span className="text-xs text-gray-600">Base Rate:</span>
                  <span className="font-bold text-gray-900">
                    {submittedBooking.pricing_currency} {submittedBooking.pricing_rate} per {submittedBooking.pricing_unit}
                  </span>
                </div>
                {(submittedBooking.session_fee || submittedBooking.parking_fee) && (
                  <div className="grid grid-cols-2 gap-2 text-xs text-gray-600 border-b border-gray-100 pb-2">
                    <div>
                      <span className="text-gray-400 block text-[10px]">Session Fee</span>
                      <span className="font-medium text-gray-800">{submittedBooking.session_fee || 'None'}</span>
                    </div>
                    <div>
                      <span className="text-gray-400 block text-[10px]">Parking Fee</span>
                      <span className="font-medium text-gray-800">{submittedBooking.parking_fee || 'None'}</span>
                    </div>
                  </div>
                )}
                <div className="pt-1">
                  <div className="flex items-baseline justify-between">
                    <span className="text-xs font-semibold text-gray-800">Estimated Total:</span>
                    <span className="text-base font-bold text-gray-900">
                      {submittedBooking.estimated_total !== null && submittedBooking.estimated_total !== undefined
                        ? `${submittedBooking.pricing_currency} ${Number(submittedBooking.estimated_total).toFixed(2)}`
                        : 'Total unavailable'}
                    </span>
                  </div>
                  {submittedBooking.estimated_total === null && (
                    <p className="text-[11px] text-gray-500 mt-1 leading-relaxed">
                      {submittedBooking.pricing_unit === 'kWh'
                        ? 'Energy-based rate: Estimated total is unavailable in advance because electricity consumption depends on your vehicle charging session.'
                        : 'Total cannot be estimated in advance due to variable or unformatted fee structures.'}
                    </p>
                  )}
                </div>
              </div>

              {/* Location Privacy Guarantee / Confirmed Location via get_booking_location RPC */}
              {submittedBooking.state === 'requested' ? (
                <div className="bg-teal-50 border border-teal-200 rounded-xl p-3 text-xs text-teal-950 space-y-1">
                  <strong className="block font-semibold">📍 Host Privacy Protected:</strong>
                  <p className="text-[11px] text-teal-900 leading-relaxed">
                    Exact coordinates, street address, and public access instructions will be shared once your request is approved.
                  </p>
                </div>
              ) : ['accepted', 'checked_in'].includes(submittedBooking.state) ? (
                <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-3 text-xs text-emerald-950 space-y-1.5">
                  <div className="flex items-center justify-between">
                    <strong className="block font-semibold text-emerald-950">📍 Confirmed Location &amp; Access Details:</strong>
                    <span className="text-[10px] font-bold uppercase bg-emerald-200 text-emerald-900 px-1.5 py-0.5 rounded">
                      Verified via Host
                    </span>
                  </div>
                  {confirmedLocation ? (
                    <div className="space-y-1 text-[11px] text-emerald-900 leading-relaxed bg-white/70 p-2 rounded-lg border border-emerald-200">
                      <p>
                        <strong>Street Address:</strong> {confirmedLocation.exact_address}
                      </p>
                      <p>
                        <strong>Exact Coordinates:</strong> {Number(confirmedLocation.exact_lat).toFixed(6)}, {Number(confirmedLocation.exact_lng).toFixed(6)}
                      </p>
                      {confirmedLocation.public_access_instructions && (
                        <p>
                          <strong>Access Instructions:</strong> {confirmedLocation.public_access_instructions}
                        </p>
                      )}
                      <p className="text-[10px] text-emerald-700 pt-0.5 opacity-80 border-t border-emerald-100">
                        Confidential driver access window active until {formatPKTDateTime(confirmedLocation.disclosure_valid_until)}
                      </p>
                    </div>
                  ) : (
                    <p className="text-[11px] text-emerald-900 leading-relaxed">
                      <strong>Location:</strong> {charger.area}, {charger.city} (Fetching confirmed host address…)
                    </p>
                  )}
                </div>
              ) : null}
            </div>
          ) : (
            /* ── VIEW A: BOOKING REQUEST FORM ───────────────────────────────────── */
            <form onSubmit={handleSubmitBooking} noValidate className="space-y-4">
              {/* Requirement 1: Unresolved Request Discovery Banner */}
              {discoveredUnresolved && !submittedBooking && (
                <div
                  role="region"
                  aria-label="Unresolved booking request recovery"
                  className="bg-amber-500/10 border border-amber-500/30 rounded-xl p-3.5 space-y-2 text-xs"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <p className="font-bold text-amber-900 flex items-center gap-1.5">
                        <span>⚠️</span>
                        <span>Unresolved Booking Request Found</span>
                      </p>
                      <p className="text-amber-800 text-[11px] mt-0.5 leading-relaxed">
                        A previous booking request for{' '}
                        <strong>{formatPKTDateTime(discoveredUnresolved.startUtc)}</strong> to{' '}
                        <strong>{formatPKTEndDateTime(discoveredUnresolved.startUtc, discoveredUnresolved.endUtc)}</strong>{' '}
                        was submitted but not confirmed. You can recover this request using its original times and immutable key.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleApplyRecovery(discoveredUnresolved)}
                      disabled={isSubmitting}
                      className="shrink-0 px-3 py-1.5 bg-amber-600 hover:bg-amber-700 text-white rounded-lg text-xs font-semibold shadow-xs transition-colors cursor-pointer disabled:opacity-50"
                    >
                      Recover previous request
                    </button>
                  </div>
                </div>
              )}

              {/* Host Published Availability Windows */}
              <div className="border border-gray-200 rounded-xl p-3.5 space-y-2 bg-gray-50/50">
                <div className="flex items-center justify-between">
                  <h3 className="font-bold text-gray-900 text-xs uppercase tracking-wider">
                    Host’s Available Timeslots (PKT)
                  </h3>
                  <button
                    type="button"
                    onClick={fetchWindows}
                    disabled={loadingWindows || isSubmitting}
                    className="text-[11px] text-teal-700 hover:text-teal-900 font-semibold disabled:opacity-50"
                  >
                    {loadingWindows ? 'Refreshing…' : '↻ Refresh'}
                  </button>
                </div>

                {loadingWindows ? (
                  <div className="p-4 text-center text-xs text-gray-500">
                    Checking host availability schedule...
                  </div>
                ) : windowsError ? (
                  <div className="p-3 bg-red-50 text-red-700 rounded-lg text-xs border border-red-200">
                    Failed to load availability: {windowsError}
                  </div>
                ) : windows.length === 0 ? (
                  <div className="p-3 bg-amber-50 text-amber-900 rounded-lg text-xs border border-amber-200 space-y-1">
                    <p className="font-semibold">⚠️ No upcoming availability windows published</p>
                    <p className="text-[11px] text-amber-800">
                      This host currently has no active or upcoming availability windows. You can only request new bookings when the host has published available slots.
                    </p>
                  </div>
                ) : (
                  <div className="space-y-1.5 max-h-40 overflow-y-auto pr-1">
                    {windows.map((w) => {
                      const status = getWindowStatus(w.start_time, w.end_time)
                      const isUpcoming = status === 'upcoming'
                      const isActive = status === 'active'

                      return (
                        <div
                          key={w.id}
                          className="flex items-center justify-between p-2 rounded-lg bg-white border border-gray-200 text-xs gap-2"
                        >
                          <div>
                            <div className="flex items-center gap-1.5">
                              <span
                                className={`text-[10px] font-bold uppercase px-1.5 py-0.2 rounded ${
                                  isActive
                                    ? 'bg-emerald-100 text-emerald-800 border border-emerald-300'
                                    : 'bg-blue-100 text-blue-800 border border-blue-300'
                                }`}
                              >
                                {isActive ? 'Active Now' : 'Upcoming'}
                              </span>
                              <span className="font-semibold text-gray-900">
                                {formatPKTDateTime(w.start_time)}
                              </span>
                            </div>
                            <p className="text-gray-500 text-[11px] mt-0.5">
                              to {formatPKTEndDateTime(w.start_time, w.end_time)} · {formatDuration(w.start_time, w.end_time)}
                            </p>
                          </div>
                          {(isActive || isUpcoming) && (
                            <button
                              type="button"
                              onClick={() => handleSelectWindow(w)}
                              disabled={isSubmitting}
                              className="text-[11px] font-semibold text-teal-800 bg-teal-50 hover:bg-teal-100 border border-teal-200 px-2.5 py-1 rounded transition-colors disabled:opacity-50 shrink-0"
                            >
                              Select slot
                            </button>
                          )}
                        </div>
                      )
                    })}
                  </div>
                )}
              </div>

              {/* Time selection inputs */}
              <div className="border border-gray-200 rounded-xl p-3.5 space-y-3">
                <div className="flex items-center justify-between">
                  <h3 className="font-bold text-gray-900 text-xs uppercase tracking-wider">
                    Select Your Charging Timeslot
                  </h3>
                  <span className="text-[10px] font-semibold text-teal-800 bg-teal-50 px-2 py-0.5 rounded border border-teal-200">
                    Asia/Karachi (PKT UTC+05:00)
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label
                      htmlFor="booking-start-time"
                      className="block text-xs font-semibold text-gray-700 mb-1"
                    >
                      Start Date &amp; Time (PKT)
                    </label>
                    <input
                      id="booking-start-time"
                      type="datetime-local"
                      required
                      value={selectedTimes.startLocal}
                      onChange={(e) => {
                        setSelectedTimes((prev) => ({ ...prev, startLocal: e.target.value }))
                        if (activeRecoveryRef.current) {
                          setActiveRecovery(null)
                          activeRecoveryRef.current = null
                        }
                      }}
                      disabled={isSubmitting}
                      className="w-full text-xs sm:text-sm border border-gray-300 rounded-lg px-3 py-2 focus:ring-2 focus:ring-teal-600 focus:outline-none disabled:bg-gray-100"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="booking-end-time"
                      className="block text-xs font-semibold text-gray-700 mb-1"
                    >
                      End Date &amp; Time (PKT)
                    </label>
                    <input
                      id="booking-end-time"
                      type="datetime-local"
                      required
                      value={selectedTimes.endLocal}
                      onChange={(e) => {
                        setSelectedTimes((prev) => ({ ...prev, endLocal: e.target.value }))
                        if (activeRecoveryRef.current) {
                          setActiveRecovery(null)
                          activeRecoveryRef.current = null
                        }
                      }}
                      disabled={isSubmitting}
                      className="w-full text-xs sm:text-sm border border-gray-300 rounded-lg px-3 py-2 focus:ring-2 focus:ring-teal-600 focus:outline-none disabled:bg-gray-100"
                    />
                  </div>
                </div>

                {durationStr && (
                  <div className="flex items-center justify-between text-xs bg-gray-50 p-2 rounded-lg border border-gray-200">
                    <span className="text-gray-600">Selected Duration:</span>
                    <span className="font-bold text-gray-900">{durationStr}</span>
                  </div>
                )}

                {isOvernight && (
                  <div className="text-[11px] text-indigo-800 bg-indigo-50 border border-indigo-200 rounded p-2 flex items-center gap-1.5">
                    <span>🌙</span>
                    <span>Note: This booking spans overnight across different calendar dates in Pakistan.</span>
                  </div>
                )}

                <div className="text-[11px] text-gray-500 leading-snug space-y-0.5">
                  <p>• Minimum 35-minute lead time from now.</p>
                  <p>• Duration must be between 30 minutes and 8 hours.</p>
                  <p>• Must be completely covered by a published host availability window.</p>
                </div>
              </div>

              {/* Pricing Estimate Card */}
              <div className="border border-gray-200 rounded-xl p-3.5 space-y-2 bg-gray-50/40">
                <div className="flex items-baseline justify-between">
                  <span className="text-xs text-gray-600 font-medium">Rate:</span>
                  <span className="font-bold text-gray-900 text-xs">
                    {charger.pricing.currency} {charger.pricing.rate} per {charger.pricing.unit}
                  </span>
                </div>
                {(charger.pricing.sessionFee || charger.pricing.parkingFee) && (
                  <div className="grid grid-cols-2 gap-2 text-xs text-gray-600 border-t border-gray-100 pt-1.5">
                    <div>
                      <span className="text-gray-400 block text-[10px]">Session Fee</span>
                      <span className="font-medium">{charger.pricing.sessionFee || 'None'}</span>
                    </div>
                    <div>
                      <span className="text-gray-400 block text-[10px]">Parking Fee</span>
                      <span className="font-medium">{charger.pricing.parkingFee || 'None'}</span>
                    </div>
                  </div>
                )}
                <div className="border-t border-gray-200 pt-2 flex items-baseline justify-between">
                  <span className="text-xs font-semibold text-gray-800">Estimated Total:</span>
                  <span className="text-sm font-bold text-gray-900">{estimatedCostStr}</span>
                </div>
                <p className="text-[11px] text-gray-500 leading-tight">{estimatedCostExplanation}</p>
              </div>

              {/* Error Alert */}
              {formError && (
                <div
                  role="alert"
                  className="p-3 bg-red-50 border border-red-200 text-red-800 rounded-xl text-xs space-y-1"
                >
                  <div className="flex items-center gap-1.5 font-bold">
                    <span>⚠️</span>
                    <span>Unable to submit booking request</span>
                  </div>
                  <p className="leading-relaxed">{formError}</p>
                </div>
              )}

              {/* Unauthenticated User Warning */}
              {!user && (
                <div
                  role="alert"
                  className="p-3 bg-amber-50 border border-amber-200 text-amber-900 rounded-xl text-xs space-y-1"
                >
                  <p className="font-bold flex items-center gap-1.5">
                    <span>🔒</span>
                    <span>Sign In Required</span>
                  </p>
                  <p className="text-[11px] text-amber-800">
                    You must be signed in to submit a booking request.
                  </p>
                </div>
              )}

              {/* Privacy & Notice Reminder */}
              <div className="p-3 bg-teal-50 border border-teal-200 rounded-xl text-[11px] text-teal-950 space-y-1">
                <strong className="block font-semibold">Listing Policy &amp; Security Notice:</strong>
                <p>
                  Host approval is required. Submitting does not confirm the reservation until accepted by the host. Exact coordinates, street address, and public access instructions will be shared once your request is approved.
                </p>
              </div>

              {/* Action Buttons */}
              <div className="pt-2 flex items-center justify-end gap-2 border-t border-gray-200">
                <button
                  type="button"
                  onClick={onClose}
                  className="px-4 py-2 border border-gray-300 text-gray-700 rounded-lg text-xs font-medium hover:bg-gray-100 transition-colors"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSubmitDisabled}
                  className="px-5 py-2 bg-green-700 text-white rounded-lg text-xs font-semibold hover:bg-green-800 transition-colors disabled:opacity-50 disabled:cursor-not-allowed shadow-xs flex items-center gap-1.5"
                >
                  {isSubmitting ? (
                    <>
                      <span className="w-3.5 h-3.5 border-2 border-white/40 border-t-white rounded-full animate-spin" />
                      <span>Submitting request…</span>
                    </>
                  ) : !user ? (
                    'Sign In to Submit'
                  ) : isUnresolvedSlot ? (
                    'Recover previous request'
                  ) : formError && canRetry ? (
                    'Retry Request'
                  ) : (
                    'Submit Booking Request'
                  )}
                </button>
              </div>
            </form>
          )}
        </div>

        {/* Footer when viewed in success mode */}
        {submittedBooking && (
          <div className="p-3 bg-gray-50 border-t border-gray-200 flex justify-end">
            <button
              type="button"
              onClick={onClose}
              className="px-5 py-2 bg-gray-800 text-white rounded-lg text-xs font-semibold hover:bg-gray-900 transition-colors"
            >
              Done / Close
            </button>
          </div>
        )}
      </div>
    </div>,
    document.body
  )
}
