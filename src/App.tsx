import { Suspense, lazy } from 'react'
import { BrowserRouter, Routes, Route, Navigate, useLocation } from 'react-router-dom'
import { AuthProvider } from './contexts/AuthContext'
import Navbar from './components/Navbar'
import ProtectedRoute from './components/ProtectedRoute'
import MapPage from './pages/MapPage'

// Non-landing pages are lazy-loaded so the initial bundle only carries the
// map/discovery experience. Each page becomes its own chunk, fetched on
// first navigation to that route.
const SignInPage = lazy(() => import('./pages/SignInPage'))
const SignUpPage = lazy(() => import('./pages/SignUpPage'))
const DashboardPage = lazy(() => import('./pages/DashboardPage'))
const MyBookingsPage = lazy(() => import('./pages/MyBookingsPage'))
const MyChargersPage = lazy(() => import('./pages/MyChargersPage'))
const ReviewQueuePage = lazy(() => import('./pages/ReviewQueuePage'))

function PageLoading() {
  return (
    <div className="flex flex-1 items-center justify-center p-8 text-sm text-slate-600">
      Loading…
    </div>
  )
}

function Shell() {
  const location = useLocation()
  const isAuthPage =
    location.pathname === '/signin' || location.pathname === '/signup'
  return (
    <div className="flex h-full min-h-screen flex-col min-[760px]:flex-row">
      <Navbar />
      {/* Main fills remaining space; bottom padding clears the mobile
          bottom nav (auth pages have no nav, so no padding). */}
      <main
        className={`relative flex min-h-0 min-w-0 flex-1 flex-col overflow-auto ${
          isAuthPage ? '' : 'pb-16 min-[760px]:pb-0'
        }`}
      >
        <Suspense fallback={<PageLoading />}>
          <Routes>
            {/* Public routes */}
            <Route path="/" element={<MapPage />} />
            <Route path="/signin" element={<SignInPage />} />
            <Route path="/signup" element={<SignUpPage />} />

            {/* Protected routes — ProtectedRoute waits for initial session
                check before redirecting, preventing a spurious redirect on
                refresh when the user is actually signed in. */}
            <Route element={<ProtectedRoute />}>
              <Route path="/dashboard" element={<DashboardPage />} />
              <Route path="/my-bookings" element={<MyBookingsPage />} />
              <Route path="/my-chargers" element={<MyChargersPage />} />
              <Route path="/reviewer" element={<ReviewQueuePage />} />
              <Route path="/review" element={<Navigate to="/reviewer" replace />} />
            </Route>

            {/* Catch-all */}
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </Suspense>
      </main>
    </div>
  )
}

export default function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <Shell />
      </AuthProvider>
    </BrowserRouter>
  )
}
