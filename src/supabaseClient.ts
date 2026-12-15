import { createClient } from '@supabase/supabase-js'

// ── Configuration detection ───────────────────────────────────────────────────
// These env vars are set in .env.local (never committed).
// The placeholder strings below match what .env.example contains.
const PLACEHOLDER_URL = 'your-supabase-project-url'
const PLACEHOLDER_KEY = 'your-supabase-anon-key'

const rawUrl = import.meta.env.VITE_SUPABASE_URL ?? ''
const rawKey = import.meta.env.VITE_SUPABASE_ANON_KEY ?? ''

/**
 * True only when both env vars are present and not placeholder values.
 * Used throughout the app to decide whether to attempt Supabase calls.
 */
export const isSupabaseConfigured: boolean =
  rawUrl.length > 0 &&
  rawKey.length > 0 &&
  rawUrl !== PLACEHOLDER_URL &&
  rawKey !== PLACEHOLDER_KEY

export const isTestBackend: boolean = import.meta.env.VITE_IS_TEST_BACKEND === 'true'
export const backendName: string = import.meta.env.VITE_BACKEND_NAME || 'Primary Development'

// ── Client ───────────────────────────────────────────────────────────────────
// createClient is called with safe fallback strings so the import never throws,
// even when env vars are not set. No requests are made until code calls a
// Supabase method, which only happens when isSupabaseConfigured is true.
//
// SECURITY: Only the anon (publishable) key is used here.
//           The service-role (secret) key must NEVER appear in browser code.
export const supabase = createClient(
  rawUrl || 'https://placeholder.supabase.co',
  rawKey || 'placeholder-anon-key',
)
