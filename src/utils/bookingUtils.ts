import { utcIsoToPktLocalInput } from './dateTimeUtils.ts'
import type { Booking } from '../types/charger.ts'

export interface UnresolvedBookingRequest {
  userId: string
  chargerId: string
  startUtc: string
  endUtc: string
  idempotencyKey: string
  bookingId?: string
  createdAt: number
}

export interface SelectedTimes {
  startLocal: string
  endLocal: string
}

// In-memory fallback map (for Node/test environments or when sessionStorage is disabled)
export const memoryUnresolvedStore = new Map<string, UnresolvedBookingRequest>()

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

export function isValidUuid(val: unknown): val is string {
  return typeof val === 'string' && UUID_REGEX.test(val.trim())
}

export function safeToUtcIso(val: unknown): string | null {
  if (typeof val !== 'string' || val.trim().length === 0) return null
  const ms = new Date(val).getTime()
  if (!Number.isFinite(ms)) return null
  return new Date(ms).toISOString()
}

export function getUnresolvedBookingKey(
  userId: string,
  chargerId: string,
  startUtc: string,
  endUtc: string
): string {
  return `cn_unresolved_booking:${userId}:${chargerId}:${startUtc}:${endUtc}`
}

export function getUnresolvedRequest(
  userId: string,
  chargerId: string,
  startUtc: string,
  endUtc: string
): UnresolvedBookingRequest | null {
  const key = getUnresolvedBookingKey(userId, chargerId, startUtc, endUtc)
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      const raw = window.sessionStorage.getItem(key)
      if (raw) {
        const parsed = JSON.parse(raw) as unknown
        if (parsed && typeof parsed === 'object') {
          return parsed as UnresolvedBookingRequest
        }
      }
    }
  } catch {}
  return memoryUnresolvedStore.get(key) || null
}

export interface UnresolvedStorageScanResult {
  records: UnresolvedBookingRequest[]
  corruptEntries: Array<{ key: string; reason: string }>
  conflictingDuplicates: Array<{ key: string; reason: string }>
  storageError: string | null
}

function isPlainObject(val: unknown): val is Record<string, unknown> {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val)
}

function validateStoredRecordEntry(
  storageKey: string,
  parsed: unknown,
  expectedUserId: string,
  expectedChargerId: string
): { validScopeAndKey: boolean; reason?: string; record?: UnresolvedBookingRequest } {
  if (!isPlainObject(parsed)) {
    return { validScopeAndKey: false, reason: 'Stored unresolved booking entry is null or not an object.' }
  }

  const rec = parsed as unknown as UnresolvedBookingRequest
  if (rec.userId !== expectedUserId || rec.chargerId !== expectedChargerId) {
    return {
      validScopeAndKey: false,
      reason: 'Stored unresolved booking entry has mismatched userId or chargerId scope.',
      record: rec,
    }
  }

  if (typeof rec.startUtc === 'string' && typeof rec.endUtc === 'string') {
    const expectedKey = getUnresolvedBookingKey(expectedUserId, expectedChargerId, rec.startUtc, rec.endUtc)
    if (storageKey !== expectedKey) {
      return {
        validScopeAndKey: false,
        reason: 'Stored unresolved booking key does not match payload startUtc/endUtc.',
        record: rec,
      }
    }
  }

  return { validScopeAndKey: true, record: rec }
}

/**
 * Scans both sessionStorage and memory store for all entries under the user+charger prefix,
 * distinguishing absent vs corrupt entries, scope/key mismatches, and conflicting duplicates.
 */
export function scanUnresolvedStorageForCharger(
  userId: string,
  chargerId: string
): UnresolvedStorageScanResult {
  const prefix = `cn_unresolved_booking:${userId}:${chargerId}:`
  const byStorageKey = new Map<string, { rawJson: string; record: UnresolvedBookingRequest }>()
  const corruptEntries: Array<{ key: string; reason: string }> = []
  const conflictingDuplicates: Array<{ key: string; reason: string }> = []
  let storageError: string | null = null

  // 1. Scan sessionStorage when running in a window/browser environment.
  // Distinguish Node (typeof window === 'undefined') from browser storage access/read failures:
  // any exception during getter access, length, key(i), or getItem(key) fails closed.
  if (typeof window !== 'undefined') {
    try {
      const storage = window.sessionStorage
      if (!storage) {
        storageError = 'Browser sessionStorage is unavailable; unresolved booking state cannot be verified.'
      } else {
        const len = storage.length
        for (let i = 0; i < len; i++) {
          const key = storage.key(i)
          if (key === null) {
            storageError =
              'Browser sessionStorage enumeration returned null key within length; unresolved booking state cannot be verified.'
            break
          }
          if (key.startsWith(prefix)) {
            const raw = storage.getItem(key)
            if (raw === null) {
              storageError =
                'Browser sessionStorage getItem returned null for enumerated key; unresolved booking state cannot be verified.'
              break
            }
            let parsed: unknown
            try {
              parsed = JSON.parse(raw)
            } catch {
              corruptEntries.push({ key, reason: 'Invalid JSON in stored unresolved booking entry.' })
              continue
            }
            const check = validateStoredRecordEntry(key, parsed, userId, chargerId)
            if (!check.validScopeAndKey || !check.record) {
              corruptEntries.push({ key, reason: check.reason || 'Malformed unresolved booking entry.' })
              if (check.record) {
                byStorageKey.set(key, { rawJson: JSON.stringify(check.record), record: check.record })
              }
              continue
            }
            byStorageKey.set(key, { rawJson: JSON.stringify(check.record), record: check.record })
          }
        }
      }
    } catch (err: unknown) {
      const detail = err instanceof Error ? err.message : 'Storage read failure'
      storageError = `Browser sessionStorage read failed (${detail}); unresolved booking state cannot be verified.`
    }
  }

  // 2. Scan memory store
  for (const [key, val] of memoryUnresolvedStore.entries()) {
    if (!key.startsWith(prefix)) continue
    const check = validateStoredRecordEntry(key, val, userId, chargerId)
    if (!check.validScopeAndKey || !check.record) {
      corruptEntries.push({ key, reason: check.reason || 'Malformed in-memory unresolved booking entry.' })
      if (check.record && !byStorageKey.has(key)) {
        byStorageKey.set(key, { rawJson: JSON.stringify(check.record), record: check.record })
      }
      continue
    }
    const serialized = JSON.stringify(check.record)
    const existing = byStorageKey.get(key)
    if (existing) {
      if (existing.rawJson !== serialized) {
        conflictingDuplicates.push({
          key,
          reason: 'Conflicting payload between sessionStorage and memory store for the same key.',
        })
      }
    } else {
      byStorageKey.set(key, { rawJson: serialized, record: check.record })
    }
  }

  // 3. Detect conflicting duplicates:
  // (a) different storage keys sharing the same case-normalized idempotencyKey
  // (b) ambiguous canonical-equivalent time windows with distinct idempotency keys or storage keys
  const seenIdempotencyKeys = new Map<string, { storageKey: string; rawJson: string }>()
  const seenCanonicalTimes = new Map<string, { storageKey: string; idempotencyKeyLower: string }>()
  for (const [storageKey, entry] of byStorageKey.entries()) {
    const k = typeof entry.record.idempotencyKey === 'string' ? entry.record.idempotencyKey.trim().toLowerCase() : ''
    if (k) {
      const prev = seenIdempotencyKeys.get(k)
      if (prev && (prev.storageKey !== storageKey || prev.rawJson !== entry.rawJson)) {
        conflictingDuplicates.push({
          key: storageKey,
          reason: `Conflicting duplicate records sharing idempotencyKey ${k}.`,
        })
      } else if (!prev) {
        seenIdempotencyKeys.set(k, { storageKey, rawJson: entry.rawJson })
      }
    }

    const cStart = safeToUtcIso(entry.record.startUtc)
    const cEnd = safeToUtcIso(entry.record.endUtc)
    if (cStart && cEnd) {
      const timeKey = `${cStart}::${cEnd}`
      const prevTime = seenCanonicalTimes.get(timeKey)
      if (prevTime && (prevTime.idempotencyKeyLower !== k || prevTime.storageKey !== storageKey)) {
        conflictingDuplicates.push({
          key: storageKey,
          reason: `Ambiguous duplicate unresolved booking records for canonical time window ${cStart} to ${cEnd}.`,
        })
      } else if (!prevTime) {
        seenCanonicalTimes.set(timeKey, { storageKey, idempotencyKeyLower: k })
      }
    }
  }

  const records = Array.from(byStorageKey.values())
    .map((e) => e.record)
    .sort((a, b) => {
      const bTs = typeof b.createdAt === 'number' && Number.isFinite(b.createdAt) ? b.createdAt : 0
      const aTs = typeof a.createdAt === 'number' && Number.isFinite(a.createdAt) ? a.createdAt : 0
      return bTs - aTs
    })

  return { records, corruptEntries, conflictingDuplicates, storageError }
}

/**
 * Discovers all unresolved booking requests for a specific user and charger.
 * Scans both sessionStorage and memory store, returning results sorted latest-first.
 */
export function getUnresolvedRequestsForCharger(
  userId: string,
  chargerId: string
): UnresolvedBookingRequest[] {
  return scanUnresolvedStorageForCharger(userId, chargerId).records
}

/**
 * Returns the most recent unresolved request discovered for a user and charger.
 */
export function getLatestUnresolvedRequest(
  userId: string,
  chargerId: string
): UnresolvedBookingRequest | null {
  const list = getUnresolvedRequestsForCharger(userId, chargerId)
  return list.length > 0 ? list[0] : null
}

export interface SaveUnresolvedResult {
  success: boolean
  error?: string
}

export function saveUnresolvedRequest(req: UnresolvedBookingRequest): SaveUnresolvedResult {
  const key = getUnresolvedBookingKey(req.userId, req.chargerId, req.startUtc, req.endUtc)
  const serialized = JSON.stringify(req)

  if (typeof window !== 'undefined') {
    try {
      const storage = window.sessionStorage
      if (!storage) {
        return {
          success: false,
          error: 'Browser sessionStorage is unavailable; cannot durably save booking request before submission.',
        }
      }
      storage.setItem(key, serialized)
      const readBack = storage.getItem(key)
      if (readBack !== serialized) {
        return {
          success: false,
          error: 'Browser sessionStorage write verification failed; cannot proceed with booking submission.',
        }
      }
    } catch (err: unknown) {
      const detail = err instanceof Error ? err.message : 'Storage write failure'
      return {
        success: false,
        error: `Failed to persist booking request to browser storage (${detail}); submission aborted to prevent duplicate requests.`,
      }
    }
  }

  memoryUnresolvedStore.set(key, req)
  return { success: true }
}

export function clearUnresolvedRequest(
  userId: string,
  chargerId: string,
  startUtc: string,
  endUtc: string
): void {
  const key = getUnresolvedBookingKey(userId, chargerId, startUtc, endUtc)
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      window.sessionStorage.removeItem(key)
    }
  } catch {}
  memoryUnresolvedStore.delete(key)
}

/**
 * Computes safe start and end times for an availability window in Pakistan Time.
 * When the window is already active (or starts in < 35m), rounds upward with a 5-minute
 * buffer so that minute-only input formatting (dropping seconds) and user interaction delay
 * will never truncate the lead time below the required 35 minutes.
 * Both start and end boundaries are strictly aligned to whole minutes (ceiling for start,
 * floor for end) before duration calculation and bounds clamping.
 */
export function computeSafeWindowStart(
  winStartIso: string,
  winEndIso: string,
  nowMs: number = Date.now()
): { startLocal: string; endLocal: string } | null {
  const winStartMs = new Date(winStartIso).getTime()
  const winEndMs = new Date(winEndIso).getTime()
  if (isNaN(winStartMs) || isNaN(winEndMs) || winEndMs <= winStartMs) return null

  // Ensure minimum lead time of 35 minutes + 5-minute practical safety margin (40 mins),
  // rounded upward to the next 5-minute boundary so truncated seconds never drop below 35m.
  const minSafeLeadMs = nowMs + 40 * 60 * 1000
  const remainder = minSafeLeadMs % (5 * 60 * 1000)
  const roundedMinLeadMs = remainder === 0 ? minSafeLeadMs : minSafeLeadMs + (5 * 60 * 1000 - remainder)

  // Align window boundaries to whole minutes first: ceiling for start, floor for end
  const alignedWinStartMs = Math.ceil(winStartMs / 60000) * 60000
  const alignedWinEndMs = Math.floor(winEndMs / 60000) * 60000

  // Start must be at least aligned window start and at least rounded minimum lead time
  const effectiveStartMs = Math.max(alignedWinStartMs, roundedMinLeadMs)

  // Default session duration is 2 hours, capped by aligned window end time
  const defaultEndMs = effectiveStartMs + 2 * 60 * 60 * 1000
  const effectiveEndMs = Math.min(defaultEndMs, alignedWinEndMs)

  // Must have at least 30 minutes duration remaining within the window
  if (effectiveEndMs - effectiveStartMs < 30 * 60 * 1000) {
    return null
  }

  return {
    startLocal: utcIsoToPktLocalInput(new Date(effectiveStartMs).toISOString()),
    endLocal: utcIsoToPktLocalInput(new Date(effectiveEndMs).toISOString()),
  }
}

export interface BookingStateConfig {
  title: string
  icon: string
  bannerClass: string
  badgeClass: string
  description: string
  isExplicit?: boolean
}

/**
 * Returns UI configuration and descriptive text for all 11 booking lifecycle states.
 */
export function getBookingStateConfig(state: string): BookingStateConfig {
  switch (state) {
    case 'requested':
      return {
        title: 'Request sent · Awaiting host approval',
        icon: '⏳',
        bannerClass: 'bg-amber-50 border-amber-300 text-amber-950',
        badgeClass: 'bg-amber-200 text-amber-950',
        description:
          'Your booking request has been submitted to the host. This request is NOT yet confirmed. The host must review and accept your request before your session is confirmed.',
        isExplicit: true,
      }
    case 'accepted':
      return {
        title: 'Booking Confirmed · Accepted by Host',
        icon: '✅',
        bannerClass: 'bg-emerald-50 border-emerald-300 text-emerald-950',
        badgeClass: 'bg-emerald-200 text-emerald-950',
        description: 'The host has accepted your booking request. Your reservation is confirmed.',
        isExplicit: true,
      }
    case 'declined':
      return {
        title: 'Booking Request Declined',
        icon: '❌',
        bannerClass: 'bg-red-50 border-red-300 text-red-950',
        badgeClass: 'bg-red-200 text-red-950',
        description: 'The host has declined this booking request.',
        isExplicit: true,
      }
    case 'cancelled_by_driver':
      return {
        title: 'Booking Cancelled by You',
        icon: '🚫',
        bannerClass: 'bg-gray-100 border-gray-300 text-gray-900',
        badgeClass: 'bg-gray-200 text-gray-800',
        description: 'You have cancelled this booking reservation.',
        isExplicit: true,
      }
    case 'cancelled_by_driver_late':
      return {
        title: 'Booking Cancelled (Late Cancellation)',
        icon: '🚫',
        bannerClass: 'bg-rose-50 border-rose-300 text-rose-950',
        badgeClass: 'bg-rose-200 text-rose-900',
        description: 'This booking was cancelled after the cancellation deadline (late cancellation).',
        isExplicit: true,
      }
    case 'cancelled_by_host':
      return {
        title: 'Booking Cancelled by Host',
        icon: '🚫',
        bannerClass: 'bg-red-50 border-red-300 text-red-950',
        badgeClass: 'bg-red-200 text-red-950',
        description: 'The host has cancelled this booking reservation.',
        isExplicit: true,
      }
    case 'cancelled_after_checkin':
      return {
        title: 'Booking Cancelled After Check-In',
        icon: '🚫',
        bannerClass: 'bg-rose-50 border-rose-300 text-rose-950',
        badgeClass: 'bg-rose-200 text-rose-900',
        description: 'This charging session was cancelled after driver check-in.',
        isExplicit: true,
      }
    case 'expired':
      return {
        title: 'Booking Request Expired',
        icon: '⌛',
        bannerClass: 'bg-orange-50 border-orange-300 text-orange-950',
        badgeClass: 'bg-orange-200 text-orange-950',
        description: 'This booking request expired before host response.',
        isExplicit: true,
      }
    case 'checked_in':
      return {
        title: 'Session Active · Checked In',
        icon: '⚡',
        bannerClass: 'bg-blue-50 border-blue-300 text-blue-950',
        badgeClass: 'bg-blue-200 text-blue-950',
        description: 'You are currently checked in for this charging session.',
        isExplicit: true,
      }
    case 'completed':
      return {
        title: 'Session Completed',
        icon: '🏁',
        bannerClass: 'bg-green-50 border-green-300 text-green-950',
        badgeClass: 'bg-green-200 text-green-950',
        description: 'This charging session has been completed.',
        isExplicit: true,
      }
    case 'ended_unconfirmed':
      return {
        title: 'Session Ended (Unconfirmed)',
        icon: '⚠️',
        bannerClass: 'bg-amber-50 border-amber-300 text-amber-950',
        badgeClass: 'bg-amber-200 text-amber-950',
        description: 'This charging session ended without host completion confirmation.',
        isExplicit: true,
      }
    default:
      return {
        title: `Booking State: ${state}`,
        icon: 'ℹ️',
        bannerClass: 'bg-gray-50 border-gray-300 text-gray-900',
        badgeClass: 'bg-gray-200 text-gray-800',
        description: `Current booking status is ${state}.`,
        isExplicit: false,
      }
  }
}

export interface BookingSubmissionValidationResult {
  success: boolean
  error?: string
  isMismatch?: boolean
  isRecovery?: boolean
  idempotencyKey?: string
  bookingId?: string
}

/**
 * Validates a booking request submission and prepares recovery or fresh submission parameters.
 * Strict Fail-Closed Invariant:
 * If an unresolved booking request exists in storage for (userId, chargerId), ANY attempt to submit
 * parameters that do not match the pending unresolved request FAILS CLOSED:
 * - Does NOT issue a fresh idempotency key
 * - Does NOT trigger an RPC
 * - Does NOT delete or clear the unresolved record from storage
 * - Returns an explicit error instructing the caller to reconcile before submitting a new request.
 * This applies even if the user edited input fields, closed and reopened the modal, or refreshed.
 */
export function validateAndPrepareBookingSubmission(params: {
  userId: string | null | undefined
  chargerId: string | null | undefined
  startUtc: string | null | undefined
  endUtc: string | null | undefined
  recoveryTarget: UnresolvedBookingRequest | null
  windows: Array<{ start_time: string; end_time: string }>
  nowMs?: number
}): BookingSubmissionValidationResult {
  const { userId, chargerId, startUtc, endUtc, recoveryTarget, windows, nowMs = Date.now() } = params

  if (!userId) {
    return { success: false, error: 'Authentication required. Please sign in to submit a booking request.' }
  }

  if (!chargerId) {
    return { success: false, error: 'Charger selection is required.' }
  }

  if (!startUtc || !endUtc) {
    return { success: false, error: 'Please provide valid start and end dates/times in Pakistan Time.' }
  }

  const startMs = new Date(startUtc).getTime()
  const endMs = new Date(endUtc).getTime()

  if (isNaN(startMs) || isNaN(endMs)) {
    return { success: false, error: 'Invalid date or time provided.' }
  }

  if (startMs >= endMs) {
    return { success: false, error: 'Start time must be strictly before end time.' }
  }

  // Canonicalize timestamps safely (never throw on invalid date)
  const canonicalStartUtc = safeToUtcIso(startUtc)
  const canonicalEndUtc = safeToUtcIso(endUtc)
  if (!canonicalStartUtc || !canonicalEndUtc) {
    return { success: false, error: 'Invalid date or time provided.' }
  }

  // Compare exact duration (in milliseconds, not rounded minutes)
  const durationMs = endMs - startMs
  const minDurationMs = 30 * 60 * 1000 // 30 minutes
  const maxDurationMs = 8 * 60 * 60 * 1000 // 8 hours

  if (durationMs < minDurationMs) {
    return { success: false, error: 'Minimum session duration is 30 minutes.' }
  }

  if (durationMs > maxDurationMs) {
    return { success: false, error: 'Maximum session duration is 8 hours.' }
  }

  // 1. Always scan scoped storage first (even when recoveryTarget is provided)
  // so explicit recovery cannot bypass storage read failures, corrupt, mismatched-scope, or conflicting storage entries.
  const storageScan = scanUnresolvedStorageForCharger(userId, chargerId)
  if (storageScan.storageError) {
    return {
      success: false,
      isMismatch: true,
      error: storageScan.storageError,
    }
  }
  if (storageScan.corruptEntries.length > 0) {
    return {
      success: false,
      isMismatch: true,
      error: `Malformed unresolved booking record detected in storage (${storageScan.corruptEntries[0].reason}). Reconcile or clear the invalid record before creating a new booking request.`,
    }
  }
  if (storageScan.conflictingDuplicates.length > 0) {
    return {
      success: false,
      isMismatch: true,
      error: `Conflicting unresolved booking records detected in storage (${storageScan.conflictingDuplicates[0].reason}). Reconcile before creating a new booking request.`,
    }
  }

  const storedUnresolvedList = storageScan.records
  if (storedUnresolvedList.length > 0) {
    const malformedRecord = storedUnresolvedList.find(
      (r) =>
        r.userId !== userId ||
        r.chargerId !== chargerId ||
        !safeToUtcIso(r.startUtc) ||
        !safeToUtcIso(r.endUtc) ||
        !isValidUuid(r.idempotencyKey)
    )
    if (malformedRecord) {
      return {
        success: false,
        isMismatch: true,
        error:
          'Malformed unresolved booking record detected in storage (invalid timestamps, scope, or idempotency key). Reconcile or clear the invalid record before creating a new booking request.',
      }
    }
  }

  // 2. Strict recovery target check (when recoveryTarget was explicitly passed):
  if (recoveryTarget) {
    const recStartIso = safeToUtcIso(recoveryTarget.startUtc)
    const recEndIso = safeToUtcIso(recoveryTarget.endUtc)
    const hasValidKey = isValidUuid(recoveryTarget.idempotencyKey)

    if (!recStartIso || !recEndIso || !hasValidKey) {
      return {
        success: false,
        isMismatch: true,
        error:
          'Malformed recovery record: Stored timestamps or idempotency key are invalid. Reconcile or clear the invalid record before submitting a new booking request.',
      }
    }

    const isExactMatch =
      recoveryTarget.userId === userId &&
      recoveryTarget.chargerId === chargerId &&
      recStartIso === canonicalStartUtc &&
      recEndIso === canonicalEndUtc

    if (!isExactMatch) {
      return {
        success: false,
        isMismatch: true,
        error:
          'Recovery payload mismatch: Selected times or parameters do not match the pending unresolved request. Please reconcile your selection with the unresolved request or cancel recovery before submitting a new booking request.',
      }
    }

    // Ensure explicit recoveryTarget does not conflict with stored unresolved records for this charger
    const conflictingStored = storedUnresolvedList.find(
      (r) =>
        safeToUtcIso(r.startUtc) !== recStartIso ||
        safeToUtcIso(r.endUtc) !== recEndIso ||
        r.idempotencyKey.trim().toLowerCase() !== recoveryTarget.idempotencyKey.trim().toLowerCase()
    )
    if (conflictingStored) {
      return {
        success: false,
        isMismatch: true,
        error:
          'Conflicting unresolved booking record exists in storage for this charger. Reconcile before submitting.',
      }
    }

    return {
      success: true,
      isRecovery: true,
      idempotencyKey: recoveryTarget.idempotencyKey.trim(),
      bookingId: recoveryTarget.bookingId,
    }
  }

  // 3. Strict storage reconciliation check (even after edit / close / reopen):
  if (storedUnresolvedList.length > 0) {
    // If one of the stored unresolved requests matches these canonical times and scope, recover it
    const matchingReq = storedUnresolvedList.find(
      (r) =>
        r.userId === userId &&
        r.chargerId === chargerId &&
        safeToUtcIso(r.startUtc) === canonicalStartUtc &&
        safeToUtcIso(r.endUtc) === canonicalEndUtc
    )

    if (matchingReq) {
      return {
        success: true,
        isRecovery: true,
        idempotencyKey: matchingReq.idempotencyKey.trim(),
        bookingId: matchingReq.bookingId,
      }
    }

    // Unresolved request exists in storage but submitted times differ: FAIL CLOSED!
    // Never allow bypassing an unresolved request by typing different times or reopening modal.
    const pending = storedUnresolvedList[0]
    return {
      success: false,
      isMismatch: true,
      error: `An unresolved booking request from ${pending.startUtc} to ${pending.endUtc} is pending for this charger. You must reconcile or resolve this pending request before creating a new booking request.`,
    }
  }

  // 3. For fresh requests (no unresolved record in storage):
  // Enforce minimum 35m lead time and host availability window coverage
  const leadTimeMinutes = (startMs - nowMs) / 60000
  if (leadTimeMinutes < 35) {
    return { success: false, error: 'Booking requests must be submitted at least 35 minutes before start time.' }
  }

  const isCovered = windows.some((w) => {
    const wStartMs = new Date(w.start_time).getTime()
    const wEndMs = new Date(w.end_time).getTime()
    return wStartMs <= startMs && wEndMs >= endMs
  })

  if (!isCovered) {
    return {
      success: false,
      error:
        'Requested timeslot is not covered by any host availability window. Please choose a time within the host’s published availability slots.',
    }
  }

  // Valid new request: issue fresh UUID v4 key
  return {
    success: true,
    isRecovery: false,
    idempotencyKey: crypto.randomUUID(),
  }
}

export interface ValidateFetchedBookingParams {
  booking: Booking | null | undefined
  expectedUserId: string
  expectedChargerId: string
  expectedIdempotencyKey: string
  expectedStartUtc: string
  expectedEndUtc: string
}

export interface ValidateFetchedBookingResult {
  valid: boolean
  error?: string
}

/**
 * Validates a fetched booking record from public.bookings against submission expectations
 * before displaying to the driver or removing the unresolved request from storage.
 * Enforces:
 * - Driver ID matches authenticated user
 * - Charger ID matches requested charger
 * - Idempotency key matches expected idempotency key
 * - Canonicalized start and end timestamps match expected timestamps exactly
 * - Exact duration matches expected duration (millisecond level, not rounded minutes)
 */
export function validateFetchedBooking(params: ValidateFetchedBookingParams): ValidateFetchedBookingResult {
  const { booking, expectedUserId, expectedChargerId, expectedIdempotencyKey, expectedStartUtc, expectedEndUtc } =
    params

  if (!booking || !booking.id) {
    return { valid: false, error: 'Booking record not found or empty.' }
  }

  if (booking.driver_id !== expectedUserId) {
    return {
      valid: false,
      error: `Booking driver mismatch: expected driver ${expectedUserId}, got ${booking.driver_id}.`,
    }
  }

  if (booking.charger_id !== expectedChargerId) {
    return {
      valid: false,
      error: `Booking charger mismatch: expected charger ${expectedChargerId}, got ${booking.charger_id}.`,
    }
  }

  if (!isValidUuid(expectedIdempotencyKey) || !isValidUuid(booking.idempotency_key)) {
    return {
      valid: false,
      error: 'Booking idempotency key format is invalid.',
    }
  }

  if (booking.idempotency_key.trim().toLowerCase() !== expectedIdempotencyKey.trim().toLowerCase()) {
    return {
      valid: false,
      error: `Booking idempotency key mismatch: expected ${expectedIdempotencyKey}, got ${booking.idempotency_key}.`,
    }
  }

  const bookingCanonicalStart = safeToUtcIso(booking.start_time)
  const bookingCanonicalEnd = safeToUtcIso(booking.end_time)
  const expectedCanonicalStart = safeToUtcIso(expectedStartUtc)
  const expectedCanonicalEnd = safeToUtcIso(expectedEndUtc)

  if (!bookingCanonicalStart || !bookingCanonicalEnd || !expectedCanonicalStart || !expectedCanonicalEnd) {
    return {
      valid: false,
      error: 'Booking record contains malformed start or end timestamp.',
    }
  }

  if (bookingCanonicalStart !== expectedCanonicalStart) {
    return {
      valid: false,
      error: `Booking start time mismatch: expected ${expectedCanonicalStart}, got ${bookingCanonicalStart}.`,
    }
  }

  if (bookingCanonicalEnd !== expectedCanonicalEnd) {
    return {
      valid: false,
      error: `Booking end time mismatch: expected ${expectedCanonicalEnd}, got ${bookingCanonicalEnd}.`,
    }
  }

  const expectedDurationMs = new Date(expectedCanonicalEnd).getTime() - new Date(expectedCanonicalStart).getTime()
  const actualDurationMs = new Date(bookingCanonicalEnd).getTime() - new Date(bookingCanonicalStart).getTime()

  if (expectedDurationMs !== actualDurationMs) {
    return {
      valid: false,
      error: `Booking duration mismatch: expected ${expectedDurationMs}ms, got ${actualDurationMs}ms.`,
    }
  }

  return { valid: true }
}
