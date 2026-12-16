import { useState, useEffect, useRef, useCallback } from 'react'
import { createPortal } from 'react-dom'
import { supabase } from '../../supabaseClient'
import type { OwnerChargerRow, ChargerAvailabilityWindow } from '../../types/charger'
import {
  formatPKTDateTime,
  formatPKTEndDateTime,
  formatDuration,
  getWindowStatus,
  pktLocalInputToUtcIso,
  utcIsoToPktLocalInput,
  getDefaultNextHourPKT,
} from '../../utils/dateTimeUtils'
import { IconCalendar, IconCheck, IconRefresh, IconX } from '../ui/icons'

interface AvailabilityModalProps {
  isOpen: boolean
  charger: OwnerChargerRow | null
  onClose: () => void
}

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

export default function AvailabilityModal({
  isOpen,
  charger,
  onClose,
}: AvailabilityModalProps) {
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
  const activeRemoveOpIdRef = useRef<number | null>(null)
  const isSubmittingRef = useRef<boolean>(false)
  const isRemovingRef = useRef<boolean>(false)

  // Data states
  const [windows, setWindows] = useState<ChargerAvailabilityWindow[]>([])
  const [loading, setLoading] = useState(true)
  const [fetchError, setFetchError] = useState<string | null>(null)

  // Form states
  const [startTimeLocal, setStartTimeLocal] = useState(() => getDefaultNextHourPKT().startLocal)
  const [endTimeLocal, setEndTimeLocal] = useState(() => getDefaultNextHourPKT().endLocal)
  const [formError, setFormError] = useState<string | null>(null)
  const [formSuccess, setFormSuccess] = useState<string | null>(null)
  const [isSubmitting, setIsSubmitting] = useState(false)

  // Remove states
  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null)
  const [isRemovingId, setIsRemovingId] = useState<string | null>(null)
  const [removeError, setRemoveError] = useState<string | null>(null)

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

  // Track previous modal / charger identity to reset state during render (avoids cascading render effects)
  const [prevModalKey, setPrevModalKey] = useState<string | null>(null)
  const currentModalKey = isOpen && charger ? `${charger.id}` : null

  if (currentModalKey !== prevModalKey) {
    setPrevModalKey(currentModalKey)
    if (currentModalKey !== null) {
      setWindows([])
      setFetchError(null)
      setFormError(null)
      setFormSuccess(null)
      setRemoveError(null)
      setConfirmRemoveId(null)
      setLoading(true)

      // Reset mutation states and busy locks for the new modal session
      activeSubmitOpIdRef.current = null
      activeRemoveOpIdRef.current = null
      isSubmittingRef.current = false
      isRemovingRef.current = false
      setIsSubmitting(false)
      setIsRemovingId(null)

      const defaults = getDefaultNextHourPKT()
      setStartTimeLocal(defaults.startLocal)
      setEndTimeLocal(defaults.endLocal)
    }
  }

  // Lifecycle: track component mount/unmount
  useEffect(() => {
    isMountedRef.current = true
    return () => {
      isMountedRef.current = false
      // oxlint-disable-next-line react-hooks/exhaustive-deps
      modalSessionRef.current++
      activeChargerIdRef.current = null
      activeSubmitOpIdRef.current = null
      activeRemoveOpIdRef.current = null
      isSubmittingRef.current = false
      isRemovingRef.current = false
    }
  }, [])

  // 1. Accessibility: Consolidated focus and inert lifecycle
  useEffect(() => {
    if (!isOpen) return

    // Capture the trigger element before shifting focus
    triggerRef.current = document.activeElement

    // Apply inert to background root and record previous state
    const rootEl = document.getElementById('root')
    const hadInert = rootEl ? rootEl.hasAttribute('inert') : false
    prevInertRef.current = hadInert
    if (rootEl && !hadInert) {
      rootEl.setAttribute('inert', '')
    }

    // Shift initial focus into the dialog on next animation frame
    rafFocusRef.current = requestAnimationFrame(() => {
      if (dialogRef.current) {
        const focusable = dialogRef.current.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)
        const first = focusable[0]
        if (first) {
          first.focus()
        }
      }
    })

    return () => {
      // Cancel pending focus callback if modal closes or unmounts early
      if (rafFocusRef.current !== null) {
        cancelAnimationFrame(rafFocusRef.current)
        rafFocusRef.current = null
      }

      // Restore background inertness BEFORE restoring focus to trigger
      if (rootEl) {
        if (prevInertRef.current) {
          rootEl.setAttribute('inert', '')
        } else {
          rootEl.removeAttribute('inert')
        }
      }

      // Restore focus to triggering button
      if (triggerRef.current instanceof HTMLElement) {
        triggerRef.current.focus()
      }
      triggerRef.current = null
    }
  }, [isOpen])

  // 2. Accessibility: Escape dismissal & Tab focus trap
  useEffect(() => {
    if (!isOpen) return

    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        if (confirmRemoveId) {
          setConfirmRemoveId(null)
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
  }, [isOpen, onClose, confirmRemoveId])

  // 3. Fetch windows for this charger with session & charger identity and chronological sequence protection
  const loadWindows = useCallback(
    async (targetChargerId?: string, targetSessionId?: number) => {
      const opChargerId = targetChargerId || (isOpen && charger ? charger.id : null)
      if (!opChargerId) return
      const opSessionId = targetSessionId !== undefined ? targetSessionId : modalSessionRef.current
      const fetchSeq = ++fetchSeqRef.current

      if (!isOperationCurrent(opSessionId, opChargerId)) return

      setLoading(true)
      setFetchError(null)

      try {
        const { data, error } = await supabase
          .from('charger_availability_windows')
          .select('*')
          .eq('charger_id', opChargerId)
          .order('start_time', { ascending: true })

        if (!isOperationCurrent(opSessionId, opChargerId) || fetchSeq !== fetchSeqRef.current) {
          // Discard obsolete response: modal closed, charger switched, unmounted, or superseded by a newer fetch
          return
        }

        if (error) {
          throw new Error(error.message)
        }

        setWindows((data as ChargerAvailabilityWindow[]) || [])
      } catch (err: unknown) {
        if (!isOperationCurrent(opSessionId, opChargerId) || fetchSeq !== fetchSeqRef.current) return
        setFetchError(err instanceof Error ? err.message : 'Failed to load availability windows')
      } finally {
        if (isOperationCurrent(opSessionId, opChargerId) && fetchSeq === fetchSeqRef.current) {
          setLoading(false)
        }
      }
    },
    [isOpen, charger, isOperationCurrent]
  )

  // 4. Session lifecycle: Invalidate pending operations and load windows when modal opens or charger changes
  useEffect(() => {
    modalSessionRef.current++
    const currentChargerId = isOpen && charger ? charger.id : null
    activeChargerIdRef.current = currentChargerId

    // Reset mutation states and busy locks for the new modal session
    activeSubmitOpIdRef.current = null
    activeRemoveOpIdRef.current = null
    isSubmittingRef.current = false
    isRemovingRef.current = false
    setIsSubmitting(false)
    setIsRemovingId(null)

    if (!isOpen || !charger) {
      return
    }

    const opSessionId = modalSessionRef.current
    const opChargerId = charger.id

    // oxlint-disable-next-line react/set-state-in-effect
    void loadWindows(opChargerId, opSessionId)

    return () => {
      // Invalidate on close, charger switch, or unmount
      // oxlint-disable-next-line react-hooks/exhaustive-deps
      modalSessionRef.current++
      activeChargerIdRef.current = null
      activeSubmitOpIdRef.current = null
      activeRemoveOpIdRef.current = null
      isSubmittingRef.current = false
      isRemovingRef.current = false
    }
  }, [isOpen, charger, loadWindows])

  // 5. Handle Create Window with captured session/charger identity and in-flight guard
  async function handleCreateWindow(e: React.FormEvent) {
    e.preventDefault()
    // 1. Initial synchronous busy check
    if (!charger || !isOpen || isSubmittingRef.current) return

    setFormError(null)
    setFormSuccess(null)
    setRemoveError(null)

    // 2. Perform all synchronous input validation before assigning mutation operation ID or setting busy state
    if (!startTimeLocal || !endTimeLocal) {
      setFormError('Both start date/time and end date/time are required.')
      return
    }

    const startUtcIso = pktLocalInputToUtcIso(startTimeLocal)
    const endUtcIso = pktLocalInputToUtcIso(endTimeLocal)

    if (!startUtcIso || !endUtcIso) {
      setFormError('Invalid date/time format. Please select valid dates.')
      return
    }

    const startDate = new Date(startUtcIso)
    const endDate = new Date(endUtcIso)
    const now = new Date()

    if (startDate.getTime() >= endDate.getTime()) {
      setFormError('Window start time must be strictly before end time.')
      return
    }

    const durationMin = (endDate.getTime() - startDate.getTime()) / (60 * 1000)
    if (durationMin < 30) {
      setFormError('Availability windows must be at least 30 minutes in duration.')
      return
    }

    if (endDate.getTime() <= now.getTime()) {
      setFormError('Availability window end time must be in the future.')
      return
    }

    // 3. Acquire guards immediately before try with no early returns before try/finally
    const opSessionId = modalSessionRef.current
    const opChargerId = charger.id
    const mutationOpId = ++mutationSeqRef.current

    activeSubmitOpIdRef.current = mutationOpId
    isSubmittingRef.current = true
    setIsSubmitting(true)

    try {
      const { error } = await supabase.rpc('set_charger_availability', {
        p_charger_id: opChargerId,
        p_start_time: startUtcIso,
        p_end_time: endUtcIso,
      })

      // Check if this operation still belongs to the currently open charger and session
      // Preserves database operation outcome while discarding obsolete UI updates
      if (!isOperationCurrent(opSessionId, opChargerId)) {
        return
      }

      if (error) {
        if (
          error.message.includes('overlaps with an existing window') ||
          error.message.includes('availability_no_overlapping_windows') ||
          error.code === '23P01'
        ) {
          throw new Error(
            'Schedule Conflict: This window overlaps with an existing availability window for this charger. Please choose non-overlapping hours.'
          )
        }
        throw new Error(error.message)
      }

      setFormSuccess('Availability window added successfully!')
      // Advance default time for convenient sequential entry
      const nextStartD = new Date(endDate.getTime())
      const nextEndD = new Date(nextStartD.getTime() + 2 * 60 * 60 * 1000)
      setStartTimeLocal(utcIsoToPktLocalInput(nextStartD.toISOString()))
      setEndTimeLocal(utcIsoToPktLocalInput(nextEndD.toISOString()))

      // Refresh windows only if still on the same charger session
      await loadWindows(opChargerId, opSessionId)
    } catch (err: unknown) {
      if (!isOperationCurrent(opSessionId, opChargerId)) return
      setFormError(err instanceof Error ? err.message : 'Failed to create availability window')
    } finally {
      // Only clear the busy ref if it still belongs to this mutation operation
      if (activeSubmitOpIdRef.current === mutationOpId) {
        activeSubmitOpIdRef.current = null
        isSubmittingRef.current = false
        if (isOperationCurrent(opSessionId, opChargerId)) {
          setIsSubmitting(false)
        }
      }
    }
  }

  // 6. Handle Remove Window with captured session/charger identity and in-flight guard
  async function handleRemoveWindow(windowId: string) {
    if (!charger || !isOpen || isRemovingRef.current) return

    const opSessionId = modalSessionRef.current
    const opChargerId = charger.id
    const mutationOpId = ++mutationSeqRef.current

    activeRemoveOpIdRef.current = mutationOpId
    isRemovingRef.current = true
    setRemoveError(null)
    setFormSuccess(null)
    setIsRemovingId(windowId)

    try {
      const { error } = await supabase.rpc('remove_charger_availability', {
        p_window_id: windowId,
      })

      // Check if this operation still belongs to the currently open charger and session
      // Preserves database operation outcome while discarding obsolete UI updates
      if (!isOperationCurrent(opSessionId, opChargerId)) {
        return
      }

      if (error) {
        if (
          error.message.includes('historical booking records') ||
          error.message.includes('confirmed active or retained reservations') ||
          error.message.includes('active or pending bookings exist')
        ) {
          throw new Error(
            'Cannot remove this window because it overlaps a confirmed or retained reservation. Existing reservations must be resolved before this window can be removed.'
          )
        }
        throw new Error(error.message)
      }

      // Success: remove locally and reload
      setConfirmRemoveId(null)
      setFormSuccess('Availability window removed successfully.')
      await loadWindows(opChargerId, opSessionId)
    } catch (err: unknown) {
      if (!isOperationCurrent(opSessionId, opChargerId)) return
      // Window is preserved on failure
      setRemoveError(err instanceof Error ? err.message : 'Failed to remove window')
      setConfirmRemoveId(null)
    } finally {
      // Only clear the busy ref if it still belongs to this mutation operation
      if (activeRemoveOpIdRef.current === mutationOpId) {
        activeRemoveOpIdRef.current = null
        isRemovingRef.current = false
        if (isOperationCurrent(opSessionId, opChargerId)) {
          setIsRemovingId(null)
        }
      }
    }
  }

  if (!isOpen || !charger) return null

  return createPortal(
    <div
      className="fixed inset-0 z-[2000] flex items-center justify-center p-3 sm:p-4 bg-black/60 backdrop-blur-xs overflow-y-auto"
      role="presentation"
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="availability-modal-title"
        className="bg-white rounded-xl shadow-2xl border border-slate-200 w-full max-w-2xl my-auto max-h-[92vh] flex flex-col overflow-hidden text-slate-900"
      >
        {/* Header */}
        <div className="p-5 md:p-6 border-b border-slate-200 flex items-start justify-between gap-3 bg-white shrink-0">
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <IconCalendar className="w-5 h-5 text-[#15803d]" />
              <h2
                id="availability-modal-title"
                className="text-lg md:text-xl font-bold text-slate-900"
              >
                Manage Availability
              </h2>
              <span className="cn-chip">
                {charger.name}
              </span>
            </div>
            <p className="text-[13px] text-slate-600 mt-1">
              Configure open hours when drivers can discover and book this charger.
            </p>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="cn-btn-ghost cn-btn-sm text-slate-600"
            aria-label="Close dialog"
          >
            <IconX className="w-4 h-4" />
          </button>
        </div>

        {/* Timezone Notice Banner */}
        <div className="bg-green-50 border-b border-green-200 px-5 py-2.5 text-[13px] text-green-950 flex items-center gap-2 shrink-0">
          <span className="text-green-800 font-bold shrink-0">Timezone:</span>
          <span>
            All schedules operate in <strong>Pakistan Standard Time (Asia/Karachi, PKT / UTC+05:00)</strong>.
            Values are automatically converted to UTC for database storage.
          </span>
        </div>

        {/* Scrollable Modal Body */}
        <div className="flex-1 overflow-y-auto p-5 md:p-6 space-y-6">
          {/* Section A: Current Availability Windows */}
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-900 flex items-center gap-1.5">
                <span>Active &amp; Upcoming Windows</span>
                <span className="cn-num text-[13px] font-normal text-slate-500">
                  ({windows.length})
                </span>
              </h3>
              <button
                type="button"
                onClick={() => void loadWindows()}
                disabled={loading}
                className="cn-btn-ghost cn-btn-sm"
              >
                <IconRefresh className="w-4 h-4" /> Refresh
              </button>
            </div>

            {/* Remove Error Alert */}
            {removeError && (
              <div className="bg-red-50 border border-red-300 rounded-xl p-3.5 text-red-900 text-sm flex items-start justify-between gap-2">
                <div>
                  <strong className="block font-semibold">Removal Failed:</strong>
                  {removeError}
                </div>
                <button
                  onClick={() => setRemoveError(null)}
                  className="text-red-700 hover:text-red-950 p-1"
                  aria-label="Dismiss"
                >
                  <IconX className="w-4 h-4" />
                </button>
              </div>
            )}

            {/* List Content */}
            {loading ? (
              <div className="bg-slate-50 border border-slate-200 rounded-xl p-8 text-center space-y-2">
                <div className="w-6 h-6 border-2 border-green-700/30 border-t-green-700 rounded-full animate-spin mx-auto" />
                <p className="text-[13px] text-slate-600 font-medium">Loading availability windows…</p>
              </div>
            ) : fetchError ? (
              <div className="bg-red-50 border border-red-200 rounded-xl p-4 text-center space-y-2">
                <p className="text-xs text-red-800 font-medium">{fetchError}</p>
                <button
                  type="button"
                  onClick={() => void loadWindows()}
                  className="cn-btn-secondary cn-btn-sm"
                >
                  Retry Loading
                </button>
              </div>
            ) : windows.length === 0 ? (
              <div className="bg-slate-50 border border-dashed border-slate-300 rounded-xl p-6 text-center space-y-1">
                <p className="text-sm font-semibold text-slate-800">No availability windows scheduled yet</p>
                <p className="text-[13px] text-slate-600">
                  Drivers cannot book sessions without open windows. Use the form below to create your first availability slot.
                </p>
              </div>
            ) : (
              <div className="space-y-2.5 max-h-64 overflow-y-auto pr-1">
                {windows.map((win) => {
                  const status = getWindowStatus(win.start_time, win.end_time)
                  const isConfirming = confirmRemoveId === win.id
                  const isRemovingThis = isRemovingId === win.id

                  return (
                    <div
                      key={win.id}
                      className="bg-white border border-slate-200 rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                    >
                      <div className="space-y-1">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="cn-num font-semibold text-[13px] text-slate-900">
                            {formatPKTDateTime(win.start_time)}
                          </span>
                          <span className="text-slate-500 text-xs" aria-hidden="true">–</span>
                          <span className="cn-num font-semibold text-[13px] text-slate-900">
                            {formatPKTEndDateTime(win.start_time, win.end_time)}
                          </span>
                          <span className="cn-chip">
                            {formatDuration(win.start_time, win.end_time)}
                          </span>
                        </div>

                        <div className="flex items-center gap-2 text-xs">
                          {status === 'active' && (
                            <span className="cn-chip">Active Now</span>
                          )}
                          {status === 'upcoming' && (
                            <span className="cn-chip cn-chip-blue">Upcoming</span>
                          )}
                          {status === 'past' && (
                            <span className="inline-flex items-center gap-1 text-slate-500">
                              <span className="w-1.5 h-1.5 rounded-full bg-slate-400" />
                              Past Window
                            </span>
                          )}
                        </div>
                      </div>

                      {/* Action / Confirmation */}
                      <div className="flex items-center gap-2 self-end sm:self-auto shrink-0">
                        {isConfirming ? (
                          <div className="flex items-center gap-1.5 bg-red-50 p-1.5 rounded-lg border border-red-200">
                            <span className="text-[13px] text-red-800 font-semibold px-1">
                              Remove slot?
                            </span>
                            <button
                              type="button"
                              onClick={() => void handleRemoveWindow(win.id)}
                              disabled={isRemovingThis}
                              className="cn-btn-danger-solid cn-btn-sm"
                            >
                              {isRemovingThis ? '...' : 'Yes, Delete'}
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmRemoveId(null)}
                              disabled={isRemovingThis}
                              className="cn-btn-secondary cn-btn-sm"
                            >
                              Cancel
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmRemoveId(win.id)}
                            disabled={Boolean(isRemovingId) || isSubmitting}
                            className="cn-btn-danger cn-btn-sm"
                          >
                            Remove
                          </button>
                        )}
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
          </div>

          {/* Section B: Create New Window Form */}
          <div className="border-t border-slate-200 pt-5 space-y-4">
            <div>
              <h3 className="text-sm font-bold text-slate-900 flex items-center gap-1.5">
                <span>Add Availability Window</span>
              </h3>
              <p className="text-[13px] text-slate-600 mt-0.5">
                Specify start and end times in Pakistan Time (PKT). Duration must be at least 30 minutes.
              </p>
            </div>

            {/* Form Success Alert */}
            {formSuccess && (
              <div className="bg-green-50 border border-green-300 rounded-xl p-3.5 text-green-900 text-sm flex items-start justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <IconCheck className="w-4 h-4 shrink-0 text-green-700" />
                  <span>{formSuccess}</span>
                </div>
                <button
                  onClick={() => setFormSuccess(null)}
                  className="text-green-800 hover:text-green-950 p-1"
                  aria-label="Dismiss"
                >
                  <IconX className="w-4 h-4" />
                </button>
              </div>
            )}

            {/* Form Error Alert */}
            {formError && (
              <div className="bg-red-50 border border-red-300 rounded-xl p-3.5 text-red-900 text-sm flex items-start justify-between gap-2">
                <div>
                  <strong className="block font-semibold">Validation Error:</strong>
                  {formError}
                </div>
                <button
                  onClick={() => setFormError(null)}
                  className="text-red-700 hover:text-red-950 p-1"
                  aria-label="Dismiss"
                >
                  <IconX className="w-4 h-4" />
                </button>
              </div>
            )}

            <form onSubmit={handleCreateWindow} className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                {/* Start Time */}
                <div>
                  <label
                    htmlFor="window-start-time"
                    className="cn-label"
                  >
                    Window Start (PKT) *
                  </label>
                  <input
                    id="window-start-time"
                    type="datetime-local"
                    required
                    value={startTimeLocal}
                    onChange={(e) => {
                      setStartTimeLocal(e.target.value)
                      setFormError(null)
                    }}
                    className="cn-input"
                  />
                  <span className="text-xs text-slate-500 block mt-1">
                    e.g. Tomorrow 09:00 AM PKT
                  </span>
                </div>

                {/* End Time */}
                <div>
                  <label
                    htmlFor="window-end-time"
                    className="cn-label"
                  >
                    Window End (PKT) *
                  </label>
                  <input
                    id="window-end-time"
                    type="datetime-local"
                    required
                    value={endTimeLocal}
                    onChange={(e) => {
                      setEndTimeLocal(e.target.value)
                      setFormError(null)
                    }}
                    className="cn-input"
                  />
                  <span className="text-xs text-slate-500 block mt-1">
                    Must be at least 30 mins after start
                  </span>
                </div>
              </div>

              {/* Submit Button */}
              <div className="flex items-center justify-end gap-3 pt-2">
                <button
                  type="submit"
                  disabled={isSubmitting || Boolean(isRemovingId)}
                  className="cn-btn"
                >
                  {isSubmitting ? (
                    <>
                      <span className="w-3.5 h-3.5 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                      Saving Slot…
                    </>
                  ) : (
                    'Add Availability Window'
                  )}
                </button>
              </div>
            </form>
          </div>
        </div>

        {/* Footer */}
        <div className="p-4 bg-white border-t border-slate-200 flex items-center justify-between text-[13px] text-slate-600 shrink-0">
          <span>Islamabad / Rawalpindi EV Community Network</span>
          <button
            type="button"
            onClick={onClose}
            disabled={isSubmitting || Boolean(isRemovingId)}
            className="cn-btn-secondary cn-btn-sm"
          >
            Done
          </button>
        </div>
      </div>
    </div>,
    document.body
  )
}
