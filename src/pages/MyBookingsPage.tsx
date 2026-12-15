// ── Phase 3 Step 4: Driver "My Bookings" page ───────────────────────────────
//
// Lists every booking where the signed-in user is the driver, grouped into
// Upcoming / Active / Past. Actions call the existing version-checked RPCs
// from supabase/migrations/20261118_phase3_bookings.sql:
//   cancel_booking, check_in_booking, complete_booking,
//   abort_booking_after_checkin, get_booking_location.
// The backend stays authoritative — this page never writes tables directly.

import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { supabase, isSupabaseConfigured, isTestBackend, backendName } from '../supabaseClient'
import { useAuth } from '../contexts/AuthContext'
import type { Booking } from '../types/charger'
import BookingCard, {
  type BookingChargerSummary,
  type BookingLocation,
  type DriverBookingAction,
} from '../components/booking/BookingCard'
import {
  getDriverBookingGroup,
  type DriverBookingGroup,
} from '../utils/driverBookingActions'

const TABS: { key: DriverBookingGroup; label: string }[] = [
  { key: 'upcoming', label: 'Upcoming' },
  { key: 'active', label: 'Active' },
  { key: 'past', label: 'Past' },
]

function isTab(value: string | null): value is DriverBookingGroup {
  return value === 'upcoming' || value === 'active' || value === 'past'
}

export default function MyBookingsPage() {
  const { user } = useAuth()
  const [searchParams, setSearchParams] = useSearchParams()
  const tabParam = searchParams.get('tab')
  const [tab, setTab] = useState<DriverBookingGroup>(
    isTab(tabParam) ? tabParam : 'upcoming',
  )
  const [bookings, setBookings] = useState<Booking[]>([])
  const [chargerMap, setChargerMap] = useState<Map<string, BookingChargerSummary>>(
    new Map(),
  )
  const [loading, setLoading] = useState(true)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const [successMsg, setSuccessMsg] = useState<string | null>(null)
  const [refreshTrigger, setRefreshTrigger] = useState(0)
  const [nowMs, setNowMs] = useState(() => Date.now())

  const triggerRefresh = useCallback(() => {
    setRefreshTrigger((prev) => prev + 1)
  }, [])

  // Keep time-based buttons (check-in window, late cancellation) current.
  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 30_000)
    return () => window.clearInterval(timer)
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
        // RLS also restricts rows to driver/host; the explicit driver_id
        // filter keeps host bookings out of this driver view.
        const { data, error } = await supabase
          .from('bookings')
          .select('*')
          .eq('driver_id', user.id)
          .order('start_time', { ascending: false })
        if (!isMounted) return
        if (error) {
          setErrorMsg(error.message)
          setBookings([])
          return
        }

        const rows = (data as Booking[]) || []
        setBookings(rows)

        // Charger names/places come from the sanitized public view.
        // A charger withdrawn after booking simply won't be in the view;
        // the card then shows a neutral fallback instead of failing.
        const chargerIds = [...new Set(rows.map((b) => b.charger_id))]
        if (chargerIds.length > 0) {
          const { data: chargerData } = await supabase
            .from('public_chargers')
            .select('id, name, area, city, connector, power_kw')
            .in('id', chargerIds)
          if (!isMounted) return
          const map = new Map<string, BookingChargerSummary>()
          for (const row of (chargerData as BookingChargerSummary[]) || []) {
            map.set(row.id, row)
          }
          setChargerMap(map)
        } else {
          setChargerMap(new Map())
        }
      } catch (err: unknown) {
        if (!isMounted) return
        setErrorMsg(
          err instanceof Error ? err.message : 'Failed to load your bookings',
        )
        setBookings([])
      } finally {
        if (isMounted) setLoading(false)
      }
    }
    void loadData()

    return () => {
      isMounted = false
    }
  }, [user, refreshTrigger])

  const grouped = useMemo(() => {
    const groups: Record<DriverBookingGroup, Booking[]> = {
      upcoming: [],
      active: [],
      past: [],
    }
    for (const booking of bookings) {
      groups[getDriverBookingGroup(booking.state)].push(booking)
    }
    // Soonest first for upcoming/active; most recent first for past
    // (the query already returns start_time descending).
    const byStartAsc = (a: Booking, b: Booking) =>
      new Date(a.start_time).getTime() - new Date(b.start_time).getTime()
    groups.upcoming.sort(byStartAsc)
    groups.active.sort(byStartAsc)
    return groups
  }, [bookings])

  function selectTab(next: DriverBookingGroup) {
    setTab(next)
    setSearchParams(next === 'upcoming' ? {} : { tab: next }, { replace: true })
  }

  async function handleAction(
    booking: Booking,
    action: DriverBookingAction,
    reason?: string,
  ): Promise<void> {
    setSuccessMsg(null)

    const rpcByAction = {
      cancel: 'cancel_booking',
      check_in: 'check_in_booking',
      complete: 'complete_booking',
      abort: 'abort_booking_after_checkin',
    } as const

    const params: Record<string, unknown> = {
      p_booking_id: booking.id,
      p_expected_version: booking.version,
    }
    if (action === 'cancel') params.p_reason = reason ?? null
    if (action === 'abort') params.p_reason = reason ?? ''

    const { data, error } = await supabase.rpc(rpcByAction[action], params)
    if (error) {
      // Someone (usually the host) changed this booking first. Refresh so
      // the driver sees the current state instead of a raw version error.
      if (/version mismatch/i.test(error.message)) {
        triggerRefresh()
        throw new Error(
          'This booking was just updated (the host may have responded). ' +
            'The list has been refreshed — please check its current status.',
        )
      }
      throw new Error(error.message)
    }

    // check_in_booking can return success:false without an RPC error when
    // the session window already elapsed (state becomes ended_unconfirmed).
    const result = data as { success?: boolean; message?: string } | null
    triggerRefresh()
    if (result && result.success === false) {
      throw new Error(
        result.message ?? 'This session has ended without check-in.',
      )
    }

    const successByAction: Record<DriverBookingAction, string> = {
      cancel: 'Booking cancelled.',
      check_in: 'Checked in — your charging session is active. ⚡',
      complete: 'Session marked as completed. 🏁',
      abort: 'Session ended early. The host can see your reason.',
    }
    setSuccessMsg(successByAction[action])
    if (action === 'check_in') selectTab('active')
    if (action === 'complete' || action === 'abort' || action === 'cancel') {
      selectTab('past')
    }
  }

  async function handleRevealLocation(booking: Booking): Promise<BookingLocation> {
    const { data, error } = await supabase.rpc('get_booking_location', {
      p_booking_id: booking.id,
    })
    if (error) throw new Error(error.message)
    const rows = data as BookingLocation[] | null
    if (!rows || rows.length === 0) {
      throw new Error('Exact location is not available for this booking.')
    }
    return rows[0]
  }

  const visible = grouped[tab]

  return (
    <div className="w-full max-w-3xl mx-auto px-4 py-6 md:py-8">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-2xl font-bold text-gray-900">My Bookings</h1>
        <button
          type="button"
          onClick={triggerRefresh}
          className="text-sm font-medium text-green-700 border border-green-700 px-3 py-1.5 rounded-lg hover:bg-green-50 transition-colors"
        >
          ↻ Refresh
        </button>
      </div>
      <p className="text-sm text-gray-500 mt-1">
        Your charging sessions as a driver. All times are Pakistan Time (PKT).
      </p>
      {isTestBackend && (
        <p className="mt-2 text-xs font-medium text-amber-800 bg-amber-50 border border-amber-300 rounded-lg px-3 py-2">
          Test backend: {backendName} — bookings here are not real.
        </p>
      )}

      {!isSupabaseConfigured ? (
        <div className="mt-6 bg-amber-50 border border-amber-300 rounded-xl p-4 text-sm text-amber-900">
          Bookings are unavailable because the database is not configured in
          this build. You can still browse{' '}
          <Link to="/" className="font-bold underline">
            chargers on the map
          </Link>
          .
        </div>
      ) : (
        <>
          {/* Tabs */}
          <div
            className="mt-5 flex gap-2"
            role="tablist"
            aria-label="Booking groups"
          >
            {TABS.map(({ key, label }) => (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={tab === key}
                onClick={() => selectTab(key)}
                className={`text-sm font-bold px-3 py-2 rounded-lg transition-colors ${
                  tab === key
                    ? 'text-white bg-green-700'
                    : 'text-gray-700 bg-white border border-gray-300 hover:border-green-700 hover:text-green-700'
                }`}
              >
                {label} ({grouped[key].length})
              </button>
            ))}
          </div>

          {successMsg && (
            <p
              role="status"
              className="mt-4 text-sm font-medium text-green-800 bg-green-50 border border-green-200 rounded-lg px-3 py-2"
            >
              {successMsg}
            </p>
          )}

          {loading ? (
            <p className="mt-8 text-sm text-gray-500">Loading your bookings…</p>
          ) : errorMsg ? (
            <div className="mt-6 bg-red-50 border border-red-200 rounded-xl p-4">
              <p role="alert" className="text-sm font-medium text-red-700">
                {errorMsg}
              </p>
              <button
                type="button"
                onClick={triggerRefresh}
                className="mt-3 text-sm font-bold text-white bg-green-700 px-3 py-2 rounded-lg hover:bg-green-800 transition-colors"
              >
                Try again
              </button>
            </div>
          ) : visible.length === 0 ? (
            <div className="mt-6 bg-white border border-gray-200 rounded-xl p-6 text-center">
              <p className="text-3xl" aria-hidden="true">
                🔌
              </p>
              <p className="mt-2 font-bold text-gray-900">
                {tab === 'upcoming' && 'No upcoming bookings'}
                {tab === 'active' && 'No active session'}
                {tab === 'past' && 'No past bookings yet'}
              </p>
              <p className="mt-1 text-sm text-gray-500">
                Find a community charger and request a booking — it will
                appear here.
              </p>
              <Link
                to="/"
                className="inline-block mt-4 text-sm font-bold text-white bg-green-700 px-4 py-2 rounded-lg hover:bg-green-800 transition-colors"
              >
                Find a charger →
              </Link>
            </div>
          ) : (
            <div className="mt-5 flex flex-col gap-4">
              {visible.map((booking) => (
                <BookingCard
                  key={booking.id}
                  booking={booking}
                  charger={chargerMap.get(booking.charger_id) ?? null}
                  nowMs={nowMs}
                  onAction={(action, reason) =>
                    handleAction(booking, action, reason)
                  }
                  onRevealLocation={() => handleRevealLocation(booking)}
                />
              ))}
            </div>
          )}
        </>
      )}
    </div>
  )
}
