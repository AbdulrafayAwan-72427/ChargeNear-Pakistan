import { useState, type FormEvent } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { useAuth } from '../contexts/AuthContext'
import { isSupabaseConfigured } from '../supabaseClient'
import { isSafeInternalRedirect } from '../utils/urlUtils'

export default function SignUpPage() {
  const { signUp } = useAuth()
  const navigate = useNavigate()
  const [searchParams] = useSearchParams()
  const redirectUrl = searchParams.get('redirect')

  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [awaitingConfirmation, setAwaitingConfirmation] = useState(false)

  async function handleSubmit(e: FormEvent) {
    e.preventDefault()
    setError(null)

    if (password !== confirm) {
      setError('Passwords do not match.')
      return
    }

    setLoading(true)
    const result = await signUp(email, password)
    setLoading(false)

    if (result.error) {
      setError(result.error)
    } else if (result.requiresEmailConfirmation) {
      setAwaitingConfirmation(true)
    } else if (isSafeInternalRedirect(redirectUrl)) {
      navigate(redirectUrl!)
    }
    // If no error and no confirmation needed, onAuthStateChange in AuthContext
    // will update the session and the user is effectively signed in.
  }

  // ── Setup required state ────────────────────────────────────────────────────
  if (!isSupabaseConfigured) {
    return (
      <div className="flex flex-col items-center justify-center min-h-[calc(100vh-56px)] px-4 py-12">
        <div className="w-full max-w-sm bg-amber-50 border border-amber-300 rounded-xl p-6 text-sm">
          <h2 className="font-bold text-amber-900 text-base mb-2">⚙️ Setup required</h2>
          <p className="text-amber-800 mb-3">
            Supabase is not configured. See the Sign in page for setup instructions, or{' '}
            <Link to="/signin" className="text-amber-900 font-semibold underline">
              go there now
            </Link>
            .
          </p>
        </div>
      </div>
    )
  }

  // ── Confirmation pending state ──────────────────────────────────────────────
  if (awaitingConfirmation) {
    return (
      <div className="flex flex-col items-center justify-center min-h-[calc(100vh-56px)] px-4 py-12">
        <div className="w-full max-w-sm bg-green-50 border border-green-300 rounded-xl p-6 text-sm text-center">
          <div className="text-3xl mb-3">📬</div>
          <h2 className="font-bold text-green-900 text-base mb-2">Check your email</h2>
          <p className="text-green-800">
            We sent a confirmation link to <strong>{email}</strong>.
            <br />
            Click the link in that email to activate your account, then{' '}
            <Link to="/signin" className="text-green-900 font-semibold underline">
              sign in
            </Link>
            .
          </p>
          <p className="text-green-700 text-xs mt-4">
            Can't find it? Check your spam folder.
          </p>
        </div>
      </div>
    )
  }

  // ── Normal sign-up form ─────────────────────────────────────────────────────
  return (
    <div className="flex flex-col items-center justify-center min-h-[calc(100vh-56px)] px-4 py-12">
      <div className="w-full max-w-sm">
        <h1 className="text-2xl font-bold text-gray-900 mb-1">Create account</h1>
        <p className="text-sm text-gray-500 mb-6">
          Already have an account?{' '}
          <Link
            to={
              isSafeInternalRedirect(redirectUrl)
                ? `/signin?redirect=${encodeURIComponent(redirectUrl!)}`
                : '/signin'
            }
            className="text-green-700 hover:underline font-medium"
          >
            Sign in
          </Link>
        </p>

        <form onSubmit={handleSubmit} noValidate className="flex flex-col gap-4">
          <div>
            <label htmlFor="email" className="block text-sm font-medium text-gray-700 mb-1">
              Email address
            </label>
            <input
              id="email"
              type="email"
              autoComplete="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-green-600 focus:border-transparent"
              placeholder="you@example.com"
              disabled={loading}
            />
          </div>

          <div>
            <label htmlFor="password" className="block text-sm font-medium text-gray-700 mb-1">
              Password
            </label>
            <input
              id="password"
              type="password"
              autoComplete="new-password"
              required
              minLength={6}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-green-600 focus:border-transparent"
              placeholder="At least 6 characters"
              disabled={loading}
            />
          </div>

          <div>
            <label htmlFor="confirm" className="block text-sm font-medium text-gray-700 mb-1">
              Confirm password
            </label>
            <input
              id="confirm"
              type="password"
              autoComplete="new-password"
              required
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
              className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-green-600 focus:border-transparent"
              placeholder="Repeat your password"
              disabled={loading}
            />
          </div>

          {error && (
            <div role="alert" className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={loading}
            className="w-full bg-green-700 text-white font-medium py-2.5 rounded-lg hover:bg-green-800 transition-colors disabled:opacity-60 disabled:cursor-not-allowed text-sm"
          >
            {loading ? 'Creating account…' : 'Create account'}
          </button>
        </form>
      </div>
    </div>
  )
}
