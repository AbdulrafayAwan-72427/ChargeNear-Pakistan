/**
 * Application internal routes authorized for client-side redirection.
 */
export const ALLOWED_INTERNAL_ROUTES = [
  '/',
  '/signin',
  '/signup',
  '/dashboard',
  '/my-bookings',
  '/my-chargers',
  '/reviewer',
  '/review',
] as const

export type AllowedInternalRoute = (typeof ALLOWED_INTERNAL_ROUTES)[number]

/**
 * Validates that a redirect URL is a safe internal relative path within the application
 * matching an authorized route.
 *
 * Rules:
 * - Must be a non-empty string.
 * - Must start with a single forward slash ('/') and strictly NOT start with double slashes ('//').
 * - Must NOT contain raw backslashes ('\') or URL-encoded backslashes ('%5C', '%5c').
 * - Must NOT contain URL-encoded forward slashes ('%2f', '%2F') (encoded path separator bypass).
 * - Must NOT contain percent signs indicating double-encoding ('%25').
 * - Must NOT contain ASCII control characters (raw or percent-encoded).
 * - Must resolve to the exact same origin when parsed via URL constructor.
 * - Pathname must match an authorized application route in ALLOWED_INTERNAL_ROUTES.
 */
export function isSafeInternalRedirect(url: string | null | undefined): boolean {
  if (!url || typeof url !== 'string') return false
  const trimmed = url.trim()
  if (!trimmed.startsWith('/') || trimmed.startsWith('//')) return false

  // Reject raw backslash, encoded backslash (%5C), encoded slash (%2F), and double-encoding (%25)
  if (trimmed.includes('\\')) return false
  if (/%5c/i.test(trimmed)) return false
  if (/%2f/i.test(trimmed)) return false
  if (/%25/i.test(trimmed)) return false

  // Reject ASCII control characters (0x00-0x1F, 0x7F)
  // oxlint-disable-next-line eslint/no-control-regex
  if (/[\x00-\x1f\x7f]/.test(trimmed)) return false

  // Reject percent-encoded control characters (%00-%1F, %7F)
  if (/%(?:0[0-9a-f]|1[0-9a-f]|7f)/i.test(trimmed)) return false

  try {
    const baseOrigin = typeof window !== 'undefined' && window.location?.origin
      ? window.location.origin
      : 'http://localhost'
    const parsed = new URL(trimmed, baseOrigin)

    // Ensure origin and protocol integrity
    if (parsed.origin !== baseOrigin) return false
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false
    if (!parsed.pathname.startsWith('/') || parsed.pathname.startsWith('//')) return false
    if (parsed.pathname.includes('\\')) return false

    // Enforce route allowlist on the normalized pathname
    const normalizedPath = parsed.pathname.toLowerCase()
    const isAllowed = (ALLOWED_INTERNAL_ROUTES as readonly string[]).includes(normalizedPath)
    if (!isAllowed) return false

    return true
  } catch {
    return false
  }
}
