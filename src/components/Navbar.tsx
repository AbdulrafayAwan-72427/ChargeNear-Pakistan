import { useState, useEffect, type ReactNode } from 'react'
import { Link, NavLink, useLocation, useNavigate } from 'react-router-dom'
import { useAuth } from '../contexts/AuthContext'
import { supabase } from '../supabaseClient'
import {
  IconBolt,
  IconCalendar,
  IconDashboard,
  IconMap,
  IconPlug,
  IconShield,
  IconSignOut,
} from './ui/icons'

interface NavItem {
  to: string
  label: string
  shortLabel: string
  icon: ReactNode
  end?: boolean
}

function initials(email: string | undefined): string {
  if (!email) return '?'
  const name = email.split('@')[0].replace(/[^a-zA-Z ]/g, ' ').trim()
  const parts = name.split(/\s+/).filter(Boolean)
  if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase()
  return (name.slice(0, 2) || email.slice(0, 2)).toUpperCase()
}

/**
 * App shell navigation: dark-green sidebar on desktop (>=760px),
 * top bar + bottom nav on mobile. Hidden on auth pages, which render
 * their own split-screen brand panel.
 */
export default function Navbar() {
  const { user, signOut } = useAuth()
  const navigate = useNavigate()
  const location = useLocation()
  const [isReviewer, setIsReviewer] = useState(false)

  useEffect(() => {
    let active = true
    if (!user) {
      Promise.resolve().then(() => {
        if (active) setIsReviewer(false)
      })
      return () => {
        active = false
      }
    }
    async function checkRole() {
      try {
        const { data } = await supabase
          .from('user_roles')
          .select('role')
          .maybeSingle()
        if (active) {
          setIsReviewer(
            Boolean(data && (data.role === 'reviewer' || data.role === 'admin')),
          )
        }
      } catch {
        if (active) setIsReviewer(false)
      }
    }
    void checkRole()
    return () => {
      active = false
    }
  }, [user])

  if (location.pathname === '/signin' || location.pathname === '/signup') {
    return null
  }

  async function handleSignOut() {
    await signOut()
    navigate('/signin')
  }

  const items: NavItem[] = [
    { to: '/', label: 'Map', shortLabel: 'Map', icon: <IconMap />, end: true },
    ...(user
      ? [
          { to: '/dashboard', label: 'Dashboard', shortLabel: 'Home', icon: <IconDashboard /> },
          { to: '/my-bookings', label: 'My Bookings', shortLabel: 'Bookings', icon: <IconCalendar /> },
          { to: '/my-chargers', label: 'My Chargers', shortLabel: 'Chargers', icon: <IconPlug /> },
          ...(isReviewer
            ? [{ to: '/reviewer', label: 'Review Queue', shortLabel: 'Review', icon: <IconShield /> }]
            : []),
        ]
      : []),
  ]

  const sideLinkClass = ({ isActive }: { isActive: boolean }) =>
    `flex items-center gap-3 rounded-[9px] px-3 py-2.5 text-sm font-medium transition-colors ${
      isActive
        ? 'bg-[rgba(34,197,94,0.16)] text-white'
        : 'text-[#b9cabd] hover:bg-white/5 hover:text-white'
    }`

  const bottomLinkClass = ({ isActive }: { isActive: boolean }) =>
    `flex flex-1 flex-col items-center gap-0.5 py-2 text-[11px] font-semibold transition-colors ${
      isActive ? 'text-[#14532d]' : 'text-slate-500'
    }`

  return (
    <>
      {/* Desktop sidebar */}
      <aside className="sticky top-0 hidden h-screen w-[200px] shrink-0 flex-col bg-[#0c1f16] px-3.5 py-5 min-[760px]:flex">
        <Link to="/" className="flex items-center gap-2.5 px-2 pb-6 text-[17px] font-extrabold tracking-tight text-white">
          <span className="grid h-8 w-8 place-items-center rounded-[9px] bg-[#22c55e] text-[#052e16]">
            <IconBolt className="h-[17px] w-[17px]" />
          </span>
          ChargeNear
        </Link>

        <p className="px-3 pb-1.5 text-[10.5px] font-bold uppercase tracking-[0.09em] text-[#7d9a86]">
          Discover
        </p>
        <nav aria-label="Primary" className="flex flex-col gap-1">
          <NavLink to="/" end className={sideLinkClass}>
            <IconMap /> Map
          </NavLink>
        </nav>

        {user && (
          <>
            <p className="px-3 pb-1.5 pt-5 text-[10.5px] font-bold uppercase tracking-[0.09em] text-[#7d9a86]">
              My account
            </p>
            <nav aria-label="Account" className="flex flex-col gap-1">
              {items.slice(1).map((item) => (
                <NavLink key={item.to} to={item.to} className={sideLinkClass}>
                  {item.icon} {item.label}
                </NavLink>
              ))}
            </nav>
          </>
        )}

        <div className="flex-1" />

        {user ? (
          <div className="border-t border-white/10 px-2 pt-4">
            <div className="flex items-center gap-2.5">
              <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-[#22c55e] text-[13px] font-extrabold text-[#052e16]">
                {initials(user.email)}
              </span>
              <span className="min-w-0">
                <span className="block truncate text-[13px] font-semibold text-white">
                  {user.email}
                </span>
                <span className="block text-[11.5px] text-[#93ad9b]">
                  {isReviewer ? 'Driver · Host · Reviewer' : 'Driver · Host'}
                </span>
              </span>
            </div>
            <button
              type="button"
              onClick={() => void handleSignOut()}
              className="mt-3 flex w-full items-center gap-2.5 rounded-[9px] px-3 py-2 text-sm font-medium text-[#b9cabd] transition-colors hover:bg-white/5 hover:text-white"
            >
              <IconSignOut /> Sign out
            </button>
          </div>
        ) : (
          <div className="flex flex-col gap-2 border-t border-white/10 px-1 pt-4">
            <Link to="/signup" className="cn-btn w-full">
              Create account
            </Link>
            <Link
              to="/signin"
              className="flex w-full items-center justify-center rounded-[9px] border border-white/25 px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-white/5"
            >
              Sign in
            </Link>
            <p className="px-1 pt-1 text-[11.5px] leading-relaxed text-[#93ad9b]">
              Book community chargers, or host your own.
            </p>
          </div>
        )}
      </aside>

      {/* Mobile top bar */}
      <header className="sticky top-0 z-50 flex h-14 items-center justify-between border-b border-[#e2e8f0] bg-white px-4 min-[760px]:hidden">
        <Link to="/" className="flex items-center gap-2 text-[16px] font-extrabold tracking-tight text-[#0f172a]">
          <span className="grid h-7 w-7 place-items-center rounded-lg bg-[#22c55e] text-[#052e16]">
            <IconBolt className="h-4 w-4" />
          </span>
          ChargeNear
        </Link>
        {user ? (
          <div className="flex items-center gap-3">
            <span className="grid h-8 w-8 place-items-center rounded-full bg-[#dcfce7] text-[12px] font-extrabold text-[#14532d]">
              {initials(user.email)}
            </span>
            <button
              type="button"
              onClick={() => void handleSignOut()}
              className="text-sm font-semibold text-slate-600"
            >
              Sign out
            </button>
          </div>
        ) : (
          <div className="flex items-center gap-3">
            <Link to="/signin" className="text-sm font-semibold text-slate-700">
              Sign in
            </Link>
            <Link to="/signup" className="cn-btn cn-btn-sm">
              Sign up
            </Link>
          </div>
        )}
      </header>

      {/* Mobile bottom nav */}
      <nav
        aria-label="Primary"
        className="fixed inset-x-0 bottom-0 z-50 flex border-t border-[#e2e8f0] bg-white pb-[env(safe-area-inset-bottom)] min-[760px]:hidden"
      >
        {items.map((item) => (
          <NavLink key={item.to} to={item.to} end={item.end} className={bottomLinkClass}>
            {item.icon}
            {item.shortLabel}
          </NavLink>
        ))}
        {!user && (
          <NavLink to="/signin" className={bottomLinkClass}>
            <IconDashboard />
            Sign in
          </NavLink>
        )}
      </nav>
    </>
  )
}
