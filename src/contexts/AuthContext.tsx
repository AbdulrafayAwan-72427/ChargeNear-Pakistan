import {
  createContext,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from 'react'
import type { Session, User } from '@supabase/supabase-js'
import { isSupabaseConfigured, supabase } from '../supabaseClient'

// ── Types ─────────────────────────────────────────────────────────────────────

interface AuthResult {
  error: string | null
  /** Set to true when sign-up succeeded but email confirmation is required */
  requiresEmailConfirmation?: boolean
}

interface AuthContextValue {
  /** The current Supabase session, or null when signed out */
  session: Session | null
  /** Shortcut to session.user */
  user: User | null
  /**
   * True while the initial getSession() call is in flight.
   * ProtectedRoute waits for this before redirecting.
   */
  initialising: boolean
  signUp: (email: string, password: string) => Promise<AuthResult>
  signIn: (email: string, password: string) => Promise<AuthResult>
  signOut: () => Promise<void>
}

// ── Context ───────────────────────────────────────────────────────────────────

const AuthContext = createContext<AuthContextValue | null>(null)

// ── Error message mapping ─────────────────────────────────────────────────────

function mapAuthError(message: string): string {
  const m = message.toLowerCase()
  if (m.includes('email not confirmed') || m.includes('email_not_confirmed')) {
    return 'Please confirm your email address before signing in. Check your inbox (and spam folder).'
  }
  if (m.includes('invalid login credentials') || m.includes('invalid_credentials')) {
    return 'Incorrect email or password.'
  }
  if (m.includes('user already registered') || m.includes('already registered')) {
    return 'An account with this email already exists. Try signing in instead.'
  }
  if (m.includes('password should be at least') || m.includes('weak_password')) {
    return 'Password must be at least 6 characters.'
  }
  if (m.includes('fetch') || m.includes('network') || m.includes('failed to fetch')) {
    return 'Connection failed. Check your internet connection and try again.'
  }
  if (m.includes('rate limit') || m.includes('too many')) {
    return 'Too many attempts. Please wait a moment and try again.'
  }
  // Return the original message if none of the patterns match
  return message
}

// ── Provider ──────────────────────────────────────────────────────────────────

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null)
  const [initialising, setInitialising] = useState(true)

  useEffect(() => {
    // If Supabase is not configured, skip the network call and mark as done.
    // We use a ref flag written synchronously so the state update is not
    // happening directly inside the effect body — it goes through .finally().
    if (!isSupabaseConfigured) {
      // Scheduled via a resolved promise micro-task so React batches it
      // with other updates rather than triggering a synchronous cascade.
      Promise.resolve().then(() => setInitialising(false))
      return
    }

    // Restore any existing session from localStorage before making a network call.
    // This prevents a flash of the sign-in page on page refresh.
    supabase.auth
      .getSession()
      .then(({ data }) => {
        setSession(data.session)
      })
      .catch(() => {
        // Network failure on initial load — treat as signed out
        setSession(null)
      })
      .finally(() => {
        setInitialising(false)
      })

    // Listen for sign-in, sign-out, token refresh, and session expiry.
    const { data: listener } = supabase.auth.onAuthStateChange((_event, newSession) => {
      setSession(newSession)
    })

    return () => {
      listener.subscription.unsubscribe()
    }
  }, [])

  // ── Auth actions ────────────────────────────────────────────────────────────

  async function signUp(email: string, password: string): Promise<AuthResult> {
    try {
      const { data, error } = await supabase.auth.signUp({
        email,
        password,
        options: {
          emailRedirectTo: `${window.location.origin}/dashboard`,
        },
      })
      if (error) return { error: mapAuthError(error.message) }
      // Supabase returns a session immediately if email confirmation is disabled,
      // or returns a user with no session if confirmation is required.
      const needsConfirmation = !data.session && Boolean(data.user)
      return { error: null, requiresEmailConfirmation: needsConfirmation }
    } catch {
      return { error: 'Connection failed. Check your internet connection and try again.' }
    }
  }

  async function signIn(email: string, password: string): Promise<AuthResult> {
    try {
      const { error } = await supabase.auth.signInWithPassword({ email, password })
      if (error) return { error: mapAuthError(error.message) }
      return { error: null }
    } catch {
      return { error: 'Connection failed. Check your internet connection and try again.' }
    }
  }

  async function signOut(): Promise<void> {
    if (!isSupabaseConfigured) return
    await supabase.auth.signOut()
    // onAuthStateChange fires and sets session to null automatically.
  }

  const value: AuthContextValue = {
    session,
    user: session?.user ?? null,
    initialising,
    signUp,
    signIn,
    signOut,
  }

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

// ── Hook ──────────────────────────────────────────────────────────────────────
// oxlint-disable-next-line react/only-export-components -- hook co-located with its provider intentionally
export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext)
  if (!ctx) throw new Error('useAuth must be used inside <AuthProvider>')
  return ctx
}
