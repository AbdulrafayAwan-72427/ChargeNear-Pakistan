import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { useAuth } from '../contexts/AuthContext'
import { isSupabaseConfigured, supabase } from '../supabaseClient'
import type { Booking } from '../types/charger'
import { getDriverBookingActions } from '../utils/driverBookingActions'
import { formatDuration, formatPKTDateTime, formatPKTTime } from '../utils/dateTimeUtils'
import { IconCalendar, IconClock, IconPin, IconPlug } from '../components/ui/icons'

interface ChargerSummary {
  id: string
  name: string
  state: string
  area: string
  city: string
}

interface PublicChargerName {
  id: string
  name: string
  area: string
  city: string
  connector: string
  power_kw: number
}

interface AvailabilityWindow {
  charger_id: string
  start_time: string
  end_time: string
}

interface DashboardData {
  driverBookings: Booking[]
  pendingHostRequests: Booking[]
  chargers: ChargerSummary[] | null
  chargerNames: Map<string, PublicChargerName>
  nextAvailability: AvailabilityWindow | null
}

function pktGreeting(): string {
  const hour = Number(
    new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Karachi',
      hour: 'numeric',
      hour12: false,
    }).format(new Date()),
  )
  if (hour < 12) return 'Good morning'
  if (hour < 17) return 'Good afternoon'
  return 'Good evening'
}

function pktToday(): string {
  return new Intl.DateTimeFormat('en-PK', {
    timeZone: 'Asia/Karachi',
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  }).format(new Date())
}

function dateBlockParts(iso: string): { month: string; day: string; weekday: string } {
  const d = new Date(iso)
  const fmt = (options: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat('en-PK', { timeZone: 'Asia/Karachi', ...options }).format(d)
  return {
    month: fmt({ month: 'short' }),
    day: fmt({ day: 'numeric' }),
    weekday: fmt({ weekday: 'short' }),
  }
}

function stateChip(state: Booking['state']): { label: string; className: string } {
  switch (state) {
    case 'accepted':
      return { label: 'Confirmed', className: 'cn-chip' }
    case 'checked_in':
      return { label: 'Session active', className: 'cn-chip cn-chip-blue' }
    case 'requested':
      return { label: 'Awaiting host approval', className: 'cn-chip cn-chip-amber' }
    default:
      return { label: state.replace(/_/g, ' '), className: 'cn-chip cn-chip-gray' }
  }
}

export default function DashboardPage() {
  const { user } = useAuth()
  const [data, setData] = useState<DashboardData | null>(null)
  const [loading, setLoading] = useState(true)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const [nowMs] = useState(() => Date.now())

  useEffect(() => {
    let isMounted = true
    if (!user || !isSupabaseConfigured) {
      Promise.resolve().then(() => {
        if (isMounted) setLoading(false)
      })
      return
    }

    async function load() {
      try {
        const [driverRes, hostRes, chargersRes] = await Promise.all([
          supabase
            .from('bookings')
            .select('*')
            .eq('driver_id', user!.id)
            .in('state', ['requested', 'accepted', 'checked_in'])
            .order('start_time', { ascending: true }),
          supabase
            .from('bookings')
            .select('*')
            .eq('host_id', user!.id)
            .eq('state', 'requested')
            .order('start_time', { ascending: true }),
          supabase.from('chargers').select('id, name, state, area, city'),
        ])
        if (!isMounted) return
        if (driverRes.error) throw new Error(driverRes.error.message)

        const driverBookings = (driverRes.data as Booking[]) || []
        // Host/charger reads are best-effort: if RLS or schema refuses,
        // those sections are omitted rather than showing invented numbers.
        const pendingHostRequests = hostRes.error
          ? []
          : ((hostRes.data as Booking[]) || [])
        const chargers = chargersRes.error
          ? null
          : ((chargersRes.data as ChargerSummary[]) || [])

        const chargerIds = [
          ...new Set(
            [...driverBookings, ...pendingHostRequests].map((b) => b.charger_id),
          ),
        ]
        const chargerNames = new Map<string, PublicChargerName>()
        if (chargerIds.length > 0) {
          const { data: names } = await supabase
            .from('public_chargers')
            .select('id, name, area, city, connector, power_kw')
            .in('id', chargerIds)
          for (const row of (names as PublicChargerName[]) || []) {
            chargerNames.set(row.id, row)
          }
        }

        let nextAvailability: AvailabilityWindow | null = null
        if (chargers && chargers.length > 0) {
          const { data: windows, error: winError } = await supabase
            .from('charger_availability_windows')
            .select('charger_id, start_time, end_time')
            .in(
              'charger_id',
              chargers.map((c) => c.id),
            )
            .gt('end_time', new Date().toISOString())
            .order('start_time', { ascending: true })
            .limit(1)
          if (!winError && windows && windows.length > 0) {
            nextAvailability = windows[0] as AvailabilityWindow
          }
        }

        if (!isMounted) return
        setData({
          driverBookings,
          pendingHostRequests,
          chargers,
          chargerNames,
          nextAvailability,
        })
      } catch (err: unknown) {
        if (isMounted) {
          setErrorMsg(
            err instanceof Error ? err.message : 'Failed to load your dashboard',
          )
        }
      } finally {
        if (isMounted) setLoading(false)
      }
    }
    void load()
    return () => {
      isMounted = false
    }
  }, [user])

  const active = data?.driverBookings.find((b) => b.state === 'checked_in') ?? null
  const next =
    active ??
    data?.driverBookings.find(
      (b) => new Date(b.end_time).getTime() > nowMs,
    ) ??
    null
  const upcomingCount =
    data?.driverBookings.filter((b) => b.state !== 'checked_in').length ?? 0
  const liveChargers =
    data?.chargers?.filter((c) => c.state === 'approved').length ?? null
  const pendingCount = data?.pendingHostRequests.length ?? 0
  const nextCharger = next ? data?.chargerNames.get(next.charger_id) : undefined
  const nextActions = next ? getDriverBookingActions(next, nowMs) : null
  const nextChip = next ? stateChip(next.state) : null
  const nextDate = next ? dateBlockParts(next.start_time) : null
  const availabilityCharger = data?.nextAvailability
    ? data.chargers?.find((c) => c.id === data.nextAvailability!.charger_id)
    : undefined

  return (
    <div className="cn-page">
      <div className="cn-page-head">
        <div>
          <h1>{pktGreeting()}</h1>
          <p>
            {pktToday()} · Islamabad – Rawalpindi · All times PKT
            {user?.email ? ` · ${user.email}` : ''}
          </p>
        </div>
        <Link to="/my-chargers" className="cn-btn">
          <IconPlug className="h-4 w-4" /> Add charger
        </Link>
      </div>

      {!isSupabaseConfigured ? (
        <div className="rounded-xl border border-amber-300 bg-amber-50 p-5 text-sm text-amber-900">
          Dashboard data is unavailable because the database is not configured
          in this build. You can still browse{' '}
          <Link to="/" className="font-bold underline">
            chargers on the map
          </Link>
          .
        </div>
      ) : loading ? (
        <div className="grid gap-4 min-[900px]:grid-cols-3" aria-busy="true">
          {[0, 1, 2].map((i) => (
            <div key={i} className="cn-card">
              <div className="h-3 w-24 animate-pulse rounded bg-slate-200" />
              <div className="mt-4 h-8 w-16 animate-pulse rounded bg-slate-200" />
              <div className="mt-3 h-3 w-32 animate-pulse rounded bg-slate-200" />
            </div>
          ))}
        </div>
      ) : errorMsg ? (
        <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-5 text-sm font-medium text-red-700">
          {errorMsg}
        </div>
      ) : data ? (
        <>
          {/* Honest summary strip: only counts the backend supplied */}
          <div className="grid gap-4 min-[700px]:grid-cols-3">
            <div className="cn-card">
              <p className="cn-kpi-label">{active ? 'Active session' : 'Upcoming bookings'}</p>
              <p className="cn-kpi-value mt-1.5">
                {active ? formatPKTTime(active.end_time).replace(' PKT', '') : upcomingCount}
              </p>
              <p className="mt-1 text-[13px] text-slate-600">
                {active
                  ? `Ends ${formatPKTTime(active.end_time)}`
                  : upcomingCount === 1
                    ? '1 session scheduled'
                    : `${upcomingCount} sessions scheduled`}
              </p>
            </div>
            {data.chargers !== null && (
              <div className="cn-card">
                <p className="cn-kpi-label">My chargers</p>
                <p className="cn-kpi-value mt-1.5">{data.chargers.length}</p>
                <p className="mt-1 text-[13px] text-slate-600">
                  {liveChargers === 1
                    ? '1 live and bookable'
                    : `${liveChargers} live and bookable`}
                </p>
              </div>
            )}
            <div className="cn-card">
              <p className="cn-kpi-label">Requests needing you</p>
              <p className="cn-kpi-value mt-1.5">{pendingCount}</p>
              <p className="mt-1 text-[13px] text-slate-600">
                {pendingCount === 0
                  ? 'Nothing waiting for a decision'
                  : 'Drivers are waiting for your answer'}
              </p>
            </div>
          </div>

          <div className="mt-4 grid items-start gap-4 min-[1000px]:grid-cols-[1.6fr_1fr]">
            {/* Next / active booking — shown once */}
            <section className="cn-card" aria-label={active ? 'Active session' : 'Next booking'}>
              <h2 className="cn-card-title">
                {active ? 'Active session' : 'Next booking'}
                {nextChip && <span className={nextChip.className}>{nextChip.label}</span>}
              </h2>
              {next && nextDate ? (
                <div className="flex gap-4">
                  <div className="h-fit w-[68px] shrink-0 rounded-xl border border-[#bbf7d0] bg-[#f0fdf4] py-3 text-center">
                    <span className="block text-[11px] font-bold uppercase tracking-[0.07em] text-[#15803d]">
                      {nextDate.month}
                    </span>
                    <span className="cn-num block text-[26px] font-extrabold leading-tight text-[#14532d]">
                      {nextDate.day}
                    </span>
                    <span className="block text-[11px] font-bold uppercase tracking-[0.07em] text-[#15803d]">
                      {nextDate.weekday}
                    </span>
                  </div>
                  <div className="min-w-0 text-sm leading-relaxed text-slate-600">
                    <p className="text-[15.5px] font-bold text-slate-900">
                      {nextCharger?.name ?? 'Community charger'}
                    </p>
                    <p className="flex items-center gap-1.5">
                      <IconPin className="h-4 w-4 shrink-0 text-slate-500" />
                      {nextCharger
                        ? `${nextCharger.area}, ${nextCharger.city} · ${nextCharger.connector} · ${nextCharger.power_kw} kW`
                        : 'Charger details unavailable'}
                    </p>
                    <p className="cn-num flex items-center gap-1.5">
                      <IconClock className="h-4 w-4 shrink-0 text-slate-500" />
                      {formatPKTDateTime(next.start_time)} – {formatPKTTime(next.end_time)} ·{' '}
                      {formatDuration(next.start_time, next.end_time)} · {next.pricing_currency}{' '}
                      {next.pricing_rate}/{next.pricing_unit}
                    </p>
                    {next.state === 'requested' && (
                      <p className="mt-1 text-amber-800">
                        Waiting for the host to respond
                        {next.expires_at
                          ? ` — request expires ${formatPKTDateTime(next.expires_at)}`
                          : ''}
                        . Exact location is revealed after acceptance.
                      </p>
                    )}
                    {nextActions?.checkInHint && next.state === 'accepted' && (
                      <p className="mt-1">{nextActions.checkInHint}</p>
                    )}
                    {nextActions?.completeHint && next.state === 'checked_in' && (
                      <p className="mt-1">{nextActions.completeHint}</p>
                    )}
                    <div className="mt-3.5 flex flex-wrap gap-2.5">
                      <Link
                        to={active ? '/my-bookings?tab=active' : '/my-bookings'}
                        className="cn-btn"
                      >
                        {active
                          ? nextActions?.canComplete
                            ? 'Complete session'
                            : 'Open active session'
                          : nextActions?.canCheckIn
                            ? 'Check in'
                            : 'View booking'}
                      </Link>
                      <Link to="/" className="cn-btn-secondary">
                        Find another charger
                      </Link>
                    </div>
                  </div>
                </div>
              ) : (
                <div className="py-2">
                  <p className="font-bold text-slate-900">No upcoming booking</p>
                  <p className="mt-1 text-sm text-slate-600">
                    Find a community charger and request a slot — it will
                    appear here once booked.
                  </p>
                  <Link to="/" className="cn-btn mt-4">
                    <IconCalendar className="h-4 w-4" /> Find a charger
                  </Link>
                </div>
              )}
            </section>

            {/* Action-shaped side column */}
            <section className="cn-card" aria-label="Needs your attention">
              <h2 className="cn-card-title">Needs your attention</h2>
              {pendingCount > 0 ? (
                <div className="space-y-3">
                  {data.pendingHostRequests.slice(0, 3).map((req) => {
                    const c = data.chargerNames.get(req.charger_id)
                    return (
                      <div key={req.id} className="rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-3 text-sm">
                        <p className="font-bold text-slate-900">
                          Booking request{c ? ` · ${c.name}` : ''}
                        </p>
                        <p className="cn-num mt-0.5 text-slate-700">
                          {formatPKTDateTime(req.start_time)} – {formatPKTTime(req.end_time)}
                        </p>
                        <p className="mt-0.5 text-[13px] text-amber-900">
                          Expires {formatPKTDateTime(req.expires_at)}
                        </p>
                      </div>
                    )
                  })}
                  <Link to="/my-chargers" className="cn-btn w-full">
                    Review requests
                  </Link>
                </div>
              ) : (
                <p className="text-sm text-slate-600">
                  No booking requests are waiting for your decision.
                </p>
              )}

              <div className="mt-5 border-t border-slate-100 pt-4">
                <h3 className="text-sm font-bold text-slate-900">Hosting</h3>
                {data.chargers === null ? (
                  <p className="mt-1 text-sm text-slate-600">
                    Charger summary unavailable right now.
                  </p>
                ) : data.chargers.length === 0 ? (
                  <>
                    <p className="mt-1 text-sm text-slate-600">
                      You have not listed a charger yet. Host yours and earn
                      when it is free.
                    </p>
                    <Link to="/my-chargers" className="cn-btn-secondary mt-3">
                      List your charger
                    </Link>
                  </>
                ) : data.nextAvailability ? (
                  <p className="cn-num mt-1 text-sm leading-relaxed text-slate-600">
                    {availabilityCharger ? `${availabilityCharger.name} · ` : ''}
                    Next availability {formatPKTDateTime(data.nextAvailability.start_time)} –{' '}
                    {formatPKTTime(data.nextAvailability.end_time)}.{' '}
                    <Link to="/my-chargers" className="font-semibold text-[#14532d] hover:underline">
                      Manage
                    </Link>
                  </p>
                ) : (
                  <p className="mt-1 text-sm leading-relaxed text-slate-600">
                    No upcoming availability set — drivers cannot book until
                    you add a window.{' '}
                    <Link to="/my-chargers" className="font-semibold text-[#14532d] hover:underline">
                      Set availability
                    </Link>
                  </p>
                )}
              </div>
            </section>
          </div>
        </>
      ) : null}
    </div>
  )
}
