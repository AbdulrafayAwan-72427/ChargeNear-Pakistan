import { useState, type FormEvent } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { useAuth } from '../contexts/AuthContext'
import { isSupabaseConfigured } from '../supabaseClient'
import { isSafeInternalRedirect } from '../utils/urlUtils'
import { AuthLayout, PasswordField } from '../components/ui/AuthLayout'

export default function SignInPage() {
  const { signIn } = useAuth()
  const navigate = useNavigate()
  const [searchParams] = useSearchParams()

  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)

  const redirectUrl = searchParams.get('redirect')

  async function handleSubmit(e: FormEvent) {
    e.preventDefault()
    setError(null)
    setLoading(true)
    const result = await signIn(email, password)
    setLoading(false)
    if (result.error) {
      setError(result.error)
    } else {
      if (isSafeInternalRedirect(redirectUrl)) {
        navigate(redirectUrl!)
      } else {
        navigate('/dashboard')
      }
    }
  }

  // ── Setup required state ────────────────────────────────────────────────────
  if (!isSupabaseConfigured) {
    return (
      <AuthLayout>
        <div className="rounded-xl border border-amber-300 bg-amber-50 p-6 text-sm">
          <h2 className="mb-2 text-base font-bold text-amber-900">Setup required</h2>
          <p className="mb-4 text-amber-800">
            Supabase is not configured. Create a{' '}
            <code className="rounded bg-amber-100 px-1">.env.local</code> file in the project root
            with your credentials:
          </p>
          <pre className="mb-4 whitespace-pre-wrap rounded bg-amber-100 p-3 text-xs text-amber-900">
{`VITE_SUPABASE_URL=https://xxxx.supabase.co
VITE_SUPABASE_ANON_KEY=your-anon-key`}
          </pre>
          <p className="text-xs text-amber-800">
            Find these values in your Supabase project under{' '}
            <strong>Settings – API</strong>. Use the{' '}
            <strong>Project URL</strong> and the <strong>anon public</strong> key
            only — never the service-role key.
            <br />
            <br />
            After saving the file, restart the dev server (<code>npm run dev</code>).
          </p>
        </div>
      </AuthLayout>
    )
  }

  // ── Normal sign-in form ─────────────────────────────────────────────────────
  return (
    <AuthLayout>
      <h1 className="text-2xl font-extrabold tracking-tight text-slate-900">Welcome back</h1>
      <p className="mb-7 mt-1.5 text-sm text-slate-600">
        Sign in to manage your bookings and chargers. New to ChargeNear?{' '}
        <Link
          to={
            isSafeInternalRedirect(redirectUrl)
              ? `/signup?redirect=${encodeURIComponent(redirectUrl!)}`
              : '/signup'
          }
          className="font-semibold text-[#14532d] hover:underline"
        >
          Create an account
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
          autoComplete="current-password"
          placeholder="Your password"
          disabled={loading}
        />

        {error && (
          <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2.5 text-sm font-medium text-red-700">
            {error}
          </div>
        )}

        <button type="submit" disabled={loading} className="cn-btn w-full py-3">
          {loading ? 'Signing in…' : 'Sign in'}
        </button>
      </form>

      <p className="mt-6 text-center text-sm text-slate-600">
        Just browsing?{' '}
        <Link to="/" className="font-semibold text-[#14532d] hover:underline">
          View chargers on the map
        </Link>
      </p>
    </AuthLayout>
  )
}
