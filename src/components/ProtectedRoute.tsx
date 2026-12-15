import { Navigate, Outlet } from 'react-router-dom'
import { useAuth } from '../contexts/AuthContext'

/**
 * Wraps any route that requires a signed-in user.
 *
 * Waits for the initial session check to finish before redirecting —
 * this prevents a flash to /signin on page refresh when the user is
 * actually signed in.
 *
 * NOTE: This is navigation-level protection only. All sensitive data
 * access must also be enforced by Supabase Row Level Security policies
 * on the database, independent of this component.
 */
export default function ProtectedRoute() {
  const { session, initialising } = useAuth()

  // Still loading the initial session — show nothing (or a spinner)
  // rather than redirect, so we don't bounce a valid session.
  if (initialising) {
    return (
      <div className="flex h-screen items-center justify-center">
        <span className="text-gray-500 text-sm">Loading…</span>
      </div>
    )
  }

  if (!session) {
    return <Navigate to="/signin" replace />
  }

  return <Outlet />
}
