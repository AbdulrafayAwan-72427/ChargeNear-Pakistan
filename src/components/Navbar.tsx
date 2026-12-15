import { useState, useEffect } from 'react'
import { Link, NavLink, useNavigate } from 'react-router-dom'
import { useAuth } from '../contexts/AuthContext'
import { supabase } from '../supabaseClient'

export default function Navbar() {
  const { user, signOut } = useAuth()
  const navigate = useNavigate()
  const [menuOpen, setMenuOpen] = useState(false)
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

        if (active && data && (data.role === 'reviewer' || data.role === 'admin')) {
          setIsReviewer(true)
        } else if (active) {
          setIsReviewer(false)
        }
      } catch {
        if (active) setIsReviewer(false)
      }
    }

    checkRole()
    return () => {
      active = false
    }
  }, [user])

  async function handleSignOut() {
    setMenuOpen(false)
    await signOut()
    navigate('/signin')
  }

  const linkClass = ({ isActive }: { isActive: boolean }) =>
    `text-sm font-medium transition-colors ${
      isActive ? 'text-green-700' : 'text-gray-700 hover:text-green-700'
    }`

  return (
    <nav className="h-14 bg-white border-b border-gray-200 flex items-center px-4 md:px-6 relative z-50">
      {/* Logo */}
      <Link
        to="/"
        className="flex items-center gap-2 font-bold text-green-700 text-lg shrink-0"
        onClick={() => setMenuOpen(false)}
      >
        ⚡ ChargeNear
      </Link>

      {/* Desktop nav links */}
      <div className="hidden md:flex items-center gap-6 ml-8">
        <NavLink to="/" end className={linkClass}>
          Map
        </NavLink>
        {user && (
          <>
            <NavLink to="/dashboard" className={linkClass}>
              Dashboard
            </NavLink>
            <NavLink to="/my-bookings" className={linkClass}>
              My Bookings
            </NavLink>
            <NavLink to="/my-chargers" className={linkClass}>
              My Chargers
            </NavLink>
            {isReviewer && (
              <NavLink to="/reviewer" className={linkClass}>
                Review Queue
              </NavLink>
            )}
          </>
        )}
      </div>

      {/* Spacer */}
      <div className="flex-1" />

      {/* Desktop auth controls */}
      <div className="hidden md:flex items-center gap-3">
        {user ? (
          <>
            <span className="text-xs text-gray-500 max-w-[180px] truncate">
              {user.email}
            </span>
            <button
              onClick={handleSignOut}
              className="text-sm font-medium text-red-600 hover:text-red-800 transition-colors"
            >
              Sign out
            </button>
          </>
        ) : (
          <>
            <NavLink to="/signin" className={linkClass}>
              Sign in
            </NavLink>
            <Link
              to="/signup"
              className="text-sm font-medium bg-green-700 text-white px-3 py-1.5 rounded-md hover:bg-green-800 transition-colors"
            >
              Sign up
            </Link>
          </>
        )}
      </div>

      {/* Mobile hamburger */}
      <button
        className="md:hidden p-2 text-gray-600 hover:text-gray-900"
        aria-label={menuOpen ? 'Close menu' : 'Open menu'}
        aria-expanded={menuOpen}
        onClick={() => setMenuOpen((o) => !o)}
      >
        {menuOpen ? (
          // × close icon
          <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
          </svg>
        ) : (
          // ☰ hamburger icon
          <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 6h16M4 12h16M4 18h16" />
          </svg>
        )}
      </button>

      {/* Mobile dropdown menu */}
      {menuOpen && (
        <div className="absolute top-14 left-0 right-0 bg-white border-b border-gray-200 shadow-md md:hidden flex flex-col px-4 py-3 gap-3">
          <NavLink to="/" end className={linkClass} onClick={() => setMenuOpen(false)}>
            Map
          </NavLink>
          {user && (
            <>
              <NavLink to="/dashboard" className={linkClass} onClick={() => setMenuOpen(false)}>
                Dashboard
              </NavLink>
              <NavLink to="/my-bookings" className={linkClass} onClick={() => setMenuOpen(false)}>
                My Bookings
              </NavLink>
              <NavLink to="/my-chargers" className={linkClass} onClick={() => setMenuOpen(false)}>
                My Chargers
              </NavLink>
              {isReviewer && (
                <NavLink to="/reviewer" className={linkClass} onClick={() => setMenuOpen(false)}>
                  Review Queue
                </NavLink>
              )}
            </>
          )}
          {user ? (
            <>
              <span className="text-xs text-gray-400 truncate">{user.email}</span>
              <button
                onClick={handleSignOut}
                className="text-sm font-medium text-red-600 hover:text-red-800 text-left"
              >
                Sign out
              </button>
            </>
          ) : (
            <>
              <NavLink to="/signin" className={linkClass} onClick={() => setMenuOpen(false)}>
                Sign in
              </NavLink>
              <Link
                to="/signup"
                className="text-sm font-medium bg-green-700 text-white px-3 py-1.5 rounded-md hover:bg-green-800 text-center"
                onClick={() => setMenuOpen(false)}
              >
                Sign up
              </Link>
            </>
          )}
        </div>
      )}
    </nav>
  )
}
