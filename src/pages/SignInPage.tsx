import { useState, type FormEvent } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { useAuth } from '../contexts/AuthContext'
import { isSupabaseConfigured } from '../supabaseClient'
import { isSafeInternalRedirect } from '../utils/urlUtils'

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
      <div className="flex flex-col items-center justify-center min-h-[calc(100vh-56px)] px-4 py-12">
        <div className="w-full max-w-sm bg-amber-50 border border-amber-300 rounded-xl p-6 text-sm">
          <h2 className="font-bold text-amber-900 text-base mb-2">⚙️ Setup required</h2>
          <p className="text-amber-800 mb-4">
            Supabase is not configured. Create a{' '}
            <code className="bg-amber-100 px-1 rounded">.env.local</code> file in the project root
            with your credentials:
          </p>
          <pre className="bg-amber-100 rounded p-3 text-xs text-amber-900 whitespace-pre-wrap mb-4">
{`VITE_SUPABASE_URL=https://xxxx.supabase.co
VITE_SUPABASE_ANON_KEY=your-anon-key`}
          </pre>
          <p className="text-amber-700 text-xs">
            Find these values in your Supabase project under{' '}
            <strong>Settings → API</strong>. Use the{' '}
            <strong>Project URL</strong> and the <strong>anon public</strong> key
            only — never the service-role key.
            <br />
            <br />
            After saving the file, restart the dev server (<code>npm run dev</code>).
          </p>
        </div>
      </div>
    )
  }

  // ── Normal sign-in form ─────────────────────────────────────────────────────
  return (
    <div className="flex flex-col items-center justify-center min-h-[calc(100vh-56px)] px-4 py-12">
      <div className="w-full max-w-sm">
        <h1 className="text-2xl font-bold text-gray-900 mb-1">Sign in</h1>
        <p className="text-sm text-gray-500 mb-6">
          Don't have an account?{' '}
          <Link
            to={
              isSafeInternalRedirect(redirectUrl)
                ? `/signup?redirect=${encodeURIComponent(redirectUrl!)}`
                : '/signup'
            }
            className="text-green-700 hover:underline font-medium"
          >
            Sign up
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
              autoComplete="current-password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-green-600 focus:border-transparent"
              placeholder="Your password"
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
            {loading ? 'Signing in…' : 'Sign in'}
          </button>
        </form>
      </div>
    </div>
  )
}
