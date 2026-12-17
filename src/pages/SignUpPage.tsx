import { useState, type FormEvent } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { useAuth } from '../contexts/AuthContext'
import { isSupabaseConfigured } from '../supabaseClient'
import { isSafeInternalRedirect } from '../utils/urlUtils'
import { AuthLayout, PasswordField } from '../components/ui/AuthLayout'
import { IconCheck } from '../components/ui/icons'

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
      <AuthLayout>
        <div className="rounded-xl border border-amber-300 bg-amber-50 p-6 text-sm">
          <h2 className="mb-2 text-base font-semibold text-amber-900">Setup required</h2>
          <p className="text-amber-800">
            Supabase is not configured. See the Sign in page for setup instructions, or{' '}
            <Link to="/signin" className="font-semibold text-amber-900 underline">
              go there now
            </Link>
            .
          </p>
        </div>
      </AuthLayout>
    )
  }

  // ── Confirmation pending state ──────────────────────────────────────────────
  if (awaitingConfirmation) {
    return (
      <AuthLayout>
        <div className="rounded-xl border border-[#bbf7d0] bg-[#f0fdf4] p-6 text-center text-sm">
          <span className="mx-auto mb-3 grid h-11 w-11 place-items-center rounded-full bg-[#dcfce7] text-[#14532d]">
            <IconCheck className="h-5 w-5" />
          </span>
          <h2 className="mb-2 text-base font-semibold text-green-900">Check your email</h2>
          <p className="text-green-900">
            We sent a confirmation link to <strong>{email}</strong>.
            <br />
            Click the link in that email to activate your account, then{' '}
            <Link to="/signin" className="font-semibold underline">
              sign in
            </Link>
            .
          </p>
          <p className="mt-4 text-xs text-green-800">
            Can't find it? Check your spam folder.
          </p>
        </div>
      </AuthLayout>
    )
  }

  // ── Normal sign-up form ─────────────────────────────────────────────────────
  return (
    <AuthLayout>
      <h1 className="text-2xl font-semibold tracking-tight text-slate-900">Create account</h1>
      <p className="mb-7 mt-1.5 text-sm text-slate-600">
        One account to drive, host, or do both. Already have an account?{' '}
        <Link
          to={
            isSafeInternalRedirect(redirectUrl)
              ? `/signin?redirect=${encodeURIComponent(redirectUrl!)}`
              : '/signin'
          }
          className="font-semibold text-[#14532d] hover:underline"
        >
          Sign in
        </Link>
      </p>

      <form onSubmit={handleSubmit} noValidate className="flex flex-col gap-4">
        <div>
          <label htmlFor="email" className="cn-label">
            Email address
          </label>
          <input
            id="email"
            type="email"
            autoComplete="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className="cn-input"
            placeholder="you@example.com"
            disabled={loading}
            aria-invalid={error ? true : undefined}
          />
        </div>

        <PasswordField
          id="password"
          label="Password"
          value={password}
          onChange={setPassword}
          autoComplete="new-password"
          placeholder="At least 6 characters"
          disabled={loading}
          minLength={6}
        />

        <PasswordField
          id="confirm"
          label="Confirm password"
          value={confirm}
          onChange={setConfirm}
          autoComplete="new-password"
          placeholder="Repeat your password"
          disabled={loading}
        />

        {error && (
          <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2.5 text-sm font-medium text-red-700">
            {error}
          </div>
        )}

        <button type="submit" disabled={loading} className="cn-btn w-full py-3">
          {loading ? 'Creating account…' : 'Create account'}
        </button>
      </form>
    </AuthLayout>
  )
}
