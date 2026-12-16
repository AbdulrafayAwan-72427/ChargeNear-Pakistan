import { Suspense, lazy } from 'react'
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom'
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
    <div className="flex flex-1 items-center justify-center p-8 text-sm text-slate-500">
      Loading…
    </div>
  )
}

export default function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        {/* Full-height flex column: Navbar on top, main fills remaining viewport */}
        <div className="flex flex-col h-full min-h-screen">
          <Navbar />

          <main className="flex-1 min-h-0 flex flex-col relative overflow-auto">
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
      </AuthProvider>
    </BrowserRouter>
  )
}
