import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom'
import { AuthProvider } from './contexts/AuthContext'
import Navbar from './components/Navbar'
import ProtectedRoute from './components/ProtectedRoute'
import MapPage from './pages/MapPage'
import SignInPage from './pages/SignInPage'
import SignUpPage from './pages/SignUpPage'
import DashboardPage from './pages/DashboardPage'
import MyBookingsPage from './pages/MyBookingsPage'
import MyChargersPage from './pages/MyChargersPage'
import ReviewQueuePage from './pages/ReviewQueuePage'

export default function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        {/* Full-height flex column: Navbar on top, main fills remaining viewport */}
        <div className="flex flex-col h-full min-h-screen">
          <Navbar />

          <main className="flex-1 min-h-0 flex flex-col relative overflow-auto">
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
          </main>
        </div>
      </AuthProvider>
    </BrowserRouter>
  )
}
