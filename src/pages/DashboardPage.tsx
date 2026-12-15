import { Link } from 'react-router-dom'
import { useAuth } from '../contexts/AuthContext'

export default function DashboardPage() {
  const { user, signOut } = useAuth()

  // user.email is the address used to sign in.
  // No application tables are queried in Phase 1.
  const displayEmail = user?.email ?? 'your account'

  async function handleSignOut() {
    await signOut()
    // Navigation happens automatically: ProtectedRoute will redirect to /signin
    // once the session becomes null via onAuthStateChange.
  }

  return (
    <div className="flex flex-col items-center justify-center min-h-[calc(100vh-56px)] px-4 py-12">
      <div className="w-full max-w-md">
        <h1 className="text-2xl font-bold text-gray-900 mb-1">Dashboard</h1>
        <p className="text-sm text-gray-500 mb-8">
          Signed in as{' '}
          <span className="font-medium text-gray-700">{displayEmail}</span>
        </p>


        <div className="flex gap-3 flex-wrap">
          <Link
            to="/my-bookings"
            className="text-sm font-bold text-white bg-green-700 px-4 py-2 rounded-lg hover:bg-green-800 transition-colors shadow-xs"
          >
            My Bookings →
          </Link>
          <Link
            to="/my-chargers"
            className="text-sm font-bold text-white bg-green-700 px-4 py-2 rounded-lg hover:bg-green-800 transition-colors shadow-xs"
          >
            Manage My Chargers →
          </Link>
          <Link
            to="/"
            className="text-sm font-medium text-green-700 border border-green-700 px-4 py-2 rounded-lg hover:bg-green-50 transition-colors"
          >
            View map
          </Link>
          <button
            onClick={handleSignOut}
            className="text-sm font-medium text-red-600 border border-red-300 px-4 py-2 rounded-lg hover:bg-red-50 transition-colors"
          >
            Sign out
          </button>
        </div>
      </div>
    </div>
  )
}
