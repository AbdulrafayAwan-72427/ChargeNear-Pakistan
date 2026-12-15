import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { isSafeInternalRedirect, ALLOWED_INTERNAL_ROUTES } from '../src/utils/urlUtils.ts'

describe('isSafeInternalRedirect Security & Validation Suite', () => {
  test('allows authorized application routes in ALLOWED_INTERNAL_ROUTES with or without valid query params', () => {
    // Exact allowed routes
    for (const route of ALLOWED_INTERNAL_ROUTES) {
      assert.equal(isSafeInternalRedirect(route), true, `Route ${route} must be allowed`)
    }

    // Deep link query parameters on allowed root route
    assert.equal(
      isSafeInternalRedirect('/?charger=6de26ea8-0342-48eb-8752-46a1e73da3a9&book=true'),
      true
    )
    assert.equal(isSafeInternalRedirect('/dashboard?tab=chargers'), true)
    assert.equal(isSafeInternalRedirect('/my-chargers?filter=active'), true)
    assert.equal(isSafeInternalRedirect('/signin?mode=direct'), true)
  })

  test('rejects unallowed arbitrary routes outside the route allowlist', () => {
    assert.equal(isSafeInternalRedirect('/evil'), false)
    assert.equal(isSafeInternalRedirect('/admin'), false)
    assert.equal(isSafeInternalRedirect('/api/v1/users'), false)
    assert.equal(isSafeInternalRedirect('/settings'), false)
    assert.equal(isSafeInternalRedirect('/unauthorized/path'), false)
    assert.equal(isSafeInternalRedirect('/dashboard/nested/subpath'), false)
  })

  test('rejects protocol-relative URLs (//attacker.com)', () => {
    assert.equal(isSafeInternalRedirect('//attacker.com'), false)
    assert.equal(isSafeInternalRedirect('//evil.com/path'), false)
    assert.equal(isSafeInternalRedirect('///triple-slash'), false)
    assert.equal(isSafeInternalRedirect('//localhost/dashboard'), false)
  })

  test('rejects raw backslash and normalization bypasses (\\, /\\)', () => {
    assert.equal(isSafeInternalRedirect('/\\attacker.com'), false)
    assert.equal(isSafeInternalRedirect('/\\/attacker.com'), false)
    assert.equal(isSafeInternalRedirect('\\\\attacker.com'), false)
    assert.equal(isSafeInternalRedirect('/dashboard\\test'), false)
  })

  test('rejects URL-encoded backslash (%5C, %5c) and encoded forward slash (%2F, %2f)', () => {
    assert.equal(isSafeInternalRedirect('/%5Cattacker.com'), false)
    assert.equal(isSafeInternalRedirect('/%5cattacker.com'), false)
    assert.equal(isSafeInternalRedirect('/%2Fevil.com'), false)
    assert.equal(isSafeInternalRedirect('/%2fevil.com'), false)
    assert.equal(isSafeInternalRedirect('/dashboard%2ftest'), false)
    assert.equal(isSafeInternalRedirect('/dashboard%5ctest'), false)
  })

  test('rejects double-encoding bypass vectors (%25)', () => {
    assert.equal(isSafeInternalRedirect('/%252fevil.com'), false)
    assert.equal(isSafeInternalRedirect('/%255cevil.com'), false)
    assert.equal(isSafeInternalRedirect('/dashboard?redirect=%252f'), false)
  })

  test('rejects absolute URLs with external protocols and schemas', () => {
    assert.equal(isSafeInternalRedirect('https://google.com'), false)
    assert.equal(isSafeInternalRedirect('http://attacker.com'), false)
    assert.equal(isSafeInternalRedirect('javascript:alert(1)'), false)
    assert.equal(isSafeInternalRedirect('data:text/html,test'), false)
    assert.equal(isSafeInternalRedirect('blob:http://localhost/test'), false)
  })

  test('rejects null, undefined, empty, or whitespace-only inputs', () => {
    assert.equal(isSafeInternalRedirect(null), false)
    assert.equal(isSafeInternalRedirect(undefined), false)
    assert.equal(isSafeInternalRedirect(''), false)
    assert.equal(isSafeInternalRedirect('   '), false)
    assert.equal(isSafeInternalRedirect('\n'), false)
    assert.equal(isSafeInternalRedirect('\t'), false)
  })

  test('rejects ASCII control characters (both raw and percent-encoded)', () => {
    assert.equal(isSafeInternalRedirect('/dashboard\r\nSet-Cookie:bad'), false)
    assert.equal(isSafeInternalRedirect('/dashboard\x00'), false)
    assert.equal(isSafeInternalRedirect('/dashboard%00'), false)
    assert.equal(isSafeInternalRedirect('/dashboard%0d%0a'), false)
    assert.equal(isSafeInternalRedirect('/dashboard%1f'), false)
    assert.equal(isSafeInternalRedirect('/dashboard%7f'), false)
  })

  test('verifies actual navigation safety: redirect target resolves strictly to same origin and allowed route', () => {
    const baseOrigin = 'http://localhost:5173'

    const resolveNavigation = (inputUrl: string | null | undefined): string => {
      if (isSafeInternalRedirect(inputUrl)) {
        const parsed = new URL(inputUrl!, baseOrigin)
        return parsed.pathname + parsed.search
      }
      return '/dashboard' // Safe application fallback
    }

    // Allowed targets resolve exactly
    assert.equal(
      resolveNavigation('/?charger=uuid-123&book=true'),
      '/?charger=uuid-123&book=true'
    )
    assert.equal(resolveNavigation('/my-chargers'), '/my-chargers')

    // Attacker targets fall back safely to /dashboard
    assert.equal(resolveNavigation('https://evil.com'), '/dashboard')
    assert.equal(resolveNavigation('//evil.com/dashboard'), '/dashboard')
    assert.equal(resolveNavigation('/evil-phish'), '/dashboard')
    assert.equal(resolveNavigation('/%2fevil.com'), '/dashboard')
  })
})
