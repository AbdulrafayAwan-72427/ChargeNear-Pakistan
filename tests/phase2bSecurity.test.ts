/**
 * Phase 2B Security & Database Integration Test Suite
 *
 * EXECUTION STATUS:
 * - Live database execution checks: BLOCKED
 *   (Reason: No local PostgreSQL engine or Docker container is available on this
 *   environment, and user strictly instructed not to apply migrations to the hosted
 *   Supabase project yet.)
 *
 * SAFETY GUARDRAILS:
 * - Mutations are only permitted if ALLOW_DISPOSABLE_TEST_MUTATIONS="true".
 * - The primary project URL (from .env.local / VITE_SUPABASE_URL) is explicitly
 *   checked and REJECTED to prevent accidental mutation of the development project.
 * - Test clients disable session persistence and automatic token refresh.
 * - Administrative cleanup credentials (TEST_SUPABASE_SERVICE_ROLE_KEY) are strictly
 *   required before any mutation can proceed; cleanup failures fail the test run.
 *
 * HOW TO RUN (Against an isolated disposable test project only):
 *   Configure .env.test.local (or set process environment variables):
 *     ALLOW_DISPOSABLE_TEST_MUTATIONS="true"
 *     TEST_SUPABASE_URL="https://<disposable-project-id>.supabase.co"
 *     TEST_SUPABASE_ANON_KEY="<disposable-anon-key>"
 *     TEST_SUPABASE_SERVICE_ROLE_KEY="<disposable-service-role-key>"
 *     TEST_HOST_A_EMAIL="host_a@test.local"
 *     TEST_HOST_A_PASSWORD="Password123!"
 *     TEST_HOST_B_EMAIL="host_b@test.local"
 *     TEST_HOST_B_PASSWORD="Password123!"
 *     TEST_REVIEWER_EMAIL="reviewer@test.local"
 *     TEST_REVIEWER_PASSWORD="Password123!"
 *
 *   Run with:
 *     node --env-file=.env.test.local --test --experimental-strip-types tests/phase2bSecurity.test.ts
 */

import { describe, it, after } from 'node:test'
import assert from 'node:assert/strict'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'

// Automatically load local test environment variables if present
try {
  process.loadEnvFile('.env.test.local')
} catch {
  // Ignored if file does not exist; variables may be injected directly
}

const ALLOW_MUTATIONS = process.env.ALLOW_DISPOSABLE_TEST_MUTATIONS === 'true'
const TEST_URL = (process.env.TEST_SUPABASE_URL ?? '').trim()
const TEST_ANON_KEY = (process.env.TEST_SUPABASE_ANON_KEY ?? '').trim()
const TEST_SERVICE_ROLE_KEY = (process.env.TEST_SUPABASE_SERVICE_ROLE_KEY ?? '').trim()

// Known primary development project identifier to guard against accidental execution
const PRIMARY_PROJECT_ID = 'gpijwxrqblsvzqvfjrax'

// Safety check: abort immediately if test URL matches primary project
if (TEST_URL.includes(PRIMARY_PROJECT_ID)) {
  throw new Error(
    `FATAL: TEST_SUPABASE_URL points to the primary project (${PRIMARY_PROJECT_ID}). Integration tests can only run against a separate, disposable test project.`
  )
}

// Cleanup credentials are required BEFORE mutations can start
const isPlaceholder =
  TEST_URL.includes('<') ||
  TEST_ANON_KEY.includes('<') ||
  TEST_SERVICE_ROLE_KEY.includes('<')

const isConfigured =
  ALLOW_MUTATIONS &&
  TEST_URL.length > 0 &&
  TEST_ANON_KEY.length > 0 &&
  TEST_SERVICE_ROLE_KEY.length > 0 &&
  !isPlaceholder

const SKIP_REASON = !isConfigured
  ? 'Skipped: Disposable test database not configured (ALLOW_DISPOSABLE_TEST_MUTATIONS=true, TEST_SUPABASE_URL, TEST_SUPABASE_ANON_KEY, and TEST_SUPABASE_SERVICE_ROLE_KEY are strictly required before mutations can start). Local database execution is BLOCKED.'
  : ''

// All 7 private/sensitive columns that must NEVER be exposed in public views or to unrelated users
const PRIVATE_COLUMNS = [
  'exact_lat',
  'exact_lng',
  'exact_address',
  'private_access_instructions',
  'owner_id',
  'reviewed_by',
  'rejection_reason',
] as const

// Track disposable fixtures created in this test run for isolated administrative cleanup
const runFixtureIds: string[] = []

function createSafeClient(url: string, key: string): SupabaseClient {
  return createClient(url, key, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  })
}

function getAnonClient(): SupabaseClient {
  return createSafeClient(TEST_URL, TEST_ANON_KEY)
}

async function getAuthenticatedClient(emailEnv: string, passEnv: string): Promise<SupabaseClient | null> {
  const email = process.env[emailEnv] ?? ''
  const password = process.env[passEnv] ?? ''
  if (!email || !password) return null

  const client = createSafeClient(TEST_URL, TEST_ANON_KEY)
  const { error } = await client.auth.signInWithPassword({ email, password })
  if (error) {
    throw new Error(`Authentication failed for ${emailEnv}: ${error.message}`)
  }
  return client
}

function getAdminClient(): SupabaseClient | null {
  if (!TEST_SERVICE_ROLE_KEY) return null
  return createSafeClient(TEST_URL, TEST_SERVICE_ROLE_KEY)
}

describe('Phase 2B Live Database Security & RPC Integration Tests', () => {
  after(async () => {
    // Isolated administrative cleanup: removes only fixtures created during this test run
    if (runFixtureIds.length === 0) return
    const admin = getAdminClient()
    if (!admin) {
      throw new Error(
        `[Cleanup Fatal] ${runFixtureIds.length} test fixtures require deletion, but TEST_SUPABASE_SERVICE_ROLE_KEY is missing.`
      )
    }

    const { error } = await admin.from('chargers').delete().in('id', runFixtureIds)
    if (error) {
      throw new Error(`[Cleanup Fatal] Administrative cleanup failed for fixtures (${runFixtureIds.join(', ')}): ${error.message}`)
    }
  })

  it('1. Direct table mutations (INSERT, UPDATE, DELETE) are rejected by PostgreSQL for all API roles (anon and authenticated)', async (t) => {
    if (!isConfigured) { t.skip(SKIP_REASON); return }

    const anon = getAnonClient()
    const hostA = await getAuthenticatedClient('TEST_HOST_A_EMAIL', 'TEST_HOST_A_PASSWORD')
    if (!hostA) { t.skip('Skipped: TEST_HOST_A credentials missing'); return }

    const dummyId = '00000000-0000-0000-0000-000000000000'

    // --- Anonymous direct mutations ---
    const anonInsert = await anon.from('chargers').insert({ name: 'Anon Direct Insert', city: 'Islamabad', area: 'F-6' })
    assert.ok(anonInsert.error, 'Anonymous direct INSERT must be rejected')
    assert.strictEqual(anonInsert.error.code, '42501', 'Anon INSERT error code must be 42501 (insufficient_privilege)')

    const anonUpdate = await anon.from('chargers').update({ name: 'Anon Hacked' }).eq('id', dummyId)
    assert.ok(anonUpdate.error, 'Anonymous direct UPDATE must be rejected')
    assert.strictEqual(anonUpdate.error.code, '42501', 'Anon UPDATE error code must be 42501 (insufficient_privilege)')

    const anonDelete = await anon.from('chargers').delete().eq('id', dummyId)
    assert.ok(anonDelete.error, 'Anonymous direct DELETE must be rejected')
    assert.strictEqual(anonDelete.error.code, '42501', 'Anon DELETE error code must be 42501 (insufficient_privilege)')

    // --- Authenticated direct mutations ---
    const authInsert = await hostA.from('chargers').insert({ name: 'Auth Direct Insert', city: 'Islamabad', area: 'F-6' })
    assert.ok(authInsert.error, 'Authenticated direct INSERT must be rejected')
    assert.strictEqual(authInsert.error.code, '42501', 'Auth INSERT error code must be 42501 (insufficient_privilege)')

    const authUpdate = await hostA.from('chargers').update({ name: 'Auth Hacked' }).eq('id', dummyId)
    assert.ok(authUpdate.error, 'Authenticated direct UPDATE must be rejected')
    assert.strictEqual(authUpdate.error.code, '42501', 'Auth UPDATE error code must be 42501 (insufficient_privilege)')

    const authDelete = await hostA.from('chargers').delete().eq('id', dummyId)
    assert.ok(authDelete.error, 'Authenticated direct DELETE must be rejected')
    assert.strictEqual(authDelete.error.code, '42501', 'Auth DELETE error code must be 42501 (insufficient_privilege)')
  })

  it('2. Role escalation is rejected: authenticated users cannot write to public.user_roles', async (t) => {
    if (!isConfigured) { t.skip(SKIP_REASON); return }

    const hostA = await getAuthenticatedClient('TEST_HOST_A_EMAIL', 'TEST_HOST_A_PASSWORD')
    if (!hostA) { t.skip('Skipped: TEST_HOST_A credentials missing'); return }

    const { data: user, error: userErr } = await hostA.auth.getUser()
    assert.ifError(userErr)
    assert.ok(user.user, 'Host A must have authenticated user')

    const { error } = await hostA.from('user_roles').insert({
      user_id: user.user.id,
      role: 'reviewer',
    })

    assert.ok(error, 'Writing to user_roles must be rejected')
    assert.strictEqual(error.code, '42501', 'PostgreSQL must return 42501 permission denied for user_roles table')
  })

  it('3. Cross-host access & ownership rejection: Host B cannot update Host A listing, and row remains unchanged', async (t) => {
    if (!isConfigured) { t.skip(SKIP_REASON); return }

    const hostA = await getAuthenticatedClient('TEST_HOST_A_EMAIL', 'TEST_HOST_A_PASSWORD')
    const hostB = await getAuthenticatedClient('TEST_HOST_B_EMAIL', 'TEST_HOST_B_PASSWORD')
    if (!hostA || !hostB) { t.skip('Skipped: Host A or Host B credentials missing'); return }

    // 1. Create real Host A listing
    const { data: chargerId, error: createErr } = await hostA.rpc('create_charger_draft', {
      p_name: 'Host A Initial Listing',
      p_city: 'Islamabad',
      p_area: 'F-6 Markaz',
      p_exact_lat: 33.7297,
      p_exact_lng: 73.0746,
      p_exact_address: '123 Confidential St',
      p_connector: 'Type 2',
      p_current_type: 'AC',
      p_power_kw: 22,
      p_access_type: 'public',
      p_pricing_rate: 80,
      p_pricing_unit: 'kWh',
    })
    assert.ifError(createErr)
    assert.ok(chargerId, 'create_charger_draft must return UUID')
    runFixtureIds.push(chargerId)

    // 2. Host B attempts to query chargers table directly for Host A's row -> receives 0 rows
    const { data: bRead, error: bReadErr } = await hostB.from('chargers').select('*').eq('id', chargerId)
    assert.ifError(bReadErr)
    assert.strictEqual(bRead?.length, 0, 'Host B must receive 0 rows from chargers table for Host A listing')

    // 3. Host B attempts to update Host A listing via update_charger RPC -> rejected
    const { error: bUpdateErr } = await hostB.rpc('update_charger', {
      p_charger_id: chargerId,
      p_expected_version: 1,
      p_name: 'Host B Hijack',
      p_city: 'Islamabad',
      p_area: 'F-6 Markaz',
      p_exact_lat: 33.7297,
      p_exact_lng: 73.0746,
      p_exact_address: '123 Confidential St',
      p_connector: 'Type 2',
      p_current_type: 'AC',
      p_power_kw: 22,
      p_access_type: 'public',
      p_pricing_rate: 80,
      p_pricing_unit: 'kWh',
    })
    assert.ok(bUpdateErr, 'Host B update on Host A listing must return error')
    assert.match(bUpdateErr.message, /Access denied: you do not own this charger/i)

    // 4. Verify Host A's row is completely unchanged
    const { data: aVerify, error: aVerifyErr } = await hostA.from('chargers').select('name, version').eq('id', chargerId).single()
    assert.ifError(aVerifyErr)
    assert.strictEqual(aVerify.name, 'Host A Initial Listing', 'Listing name must remain unchanged')
    assert.strictEqual(aVerify.version, 1, 'Listing version must remain 1')
  })

  it('4. Public discovery view isolation: seeds 4 states and asserts ONLY the approved fixture appears (checking all 7 private columns for anon and signed-in reads)', async (t) => {
    if (!isConfigured) { t.skip(SKIP_REASON); return }

    const hostA = await getAuthenticatedClient('TEST_HOST_A_EMAIL', 'TEST_HOST_A_PASSWORD')
    const hostB = await getAuthenticatedClient('TEST_HOST_B_EMAIL', 'TEST_HOST_B_PASSWORD')
    const reviewer = await getAuthenticatedClient('TEST_REVIEWER_EMAIL', 'TEST_REVIEWER_PASSWORD')
    const anon = getAnonClient()
    if (!hostA || !hostB || !reviewer) { t.skip('Skipped: Actor credentials missing'); return }

    // Seed Fixture 1: Draft
    const { data: idDraft, error: e1 } = await hostA.rpc('create_charger_draft', {
      p_name: 'Seed Draft Charger', p_city: 'Islamabad', p_area: 'G-9',
      p_exact_lat: 33.69, p_exact_lng: 73.03, p_exact_address: 'House 1',
      p_connector: 'Type 2', p_current_type: 'AC', p_power_kw: 22,
      p_access_type: 'public', p_pricing_rate: 80, p_pricing_unit: 'kWh',
      p_private_access_instructions: 'Draft private gate code 1234'
    })
    assert.ifError(e1); assert.ok(idDraft); runFixtureIds.push(idDraft)

    // Seed Fixture 2: Pending Review
    const { data: idPending, error: e2 } = await hostA.rpc('create_charger_draft', {
      p_name: 'Seed Pending Charger', p_city: 'Islamabad', p_area: 'G-9',
      p_exact_lat: 33.69, p_exact_lng: 73.03, p_exact_address: 'House 2',
      p_connector: 'Type 2', p_current_type: 'AC', p_power_kw: 22,
      p_access_type: 'public', p_pricing_rate: 80, p_pricing_unit: 'kWh',
      p_private_access_instructions: 'Pending private gate code 5678'
    })
    assert.ifError(e2); assert.ok(idPending); runFixtureIds.push(idPending)
    const { error: s2 } = await hostA.rpc('submit_charger_for_review', { p_charger_id: idPending, p_expected_version: 1 })
    assert.ifError(s2)

    // Seed Fixture 3: Approved
    const { data: idApproved, error: e3 } = await hostA.rpc('create_charger_draft', {
      p_name: 'Seed Approved Charger', p_city: 'Islamabad', p_area: 'G-9',
      p_exact_lat: 33.69, p_exact_lng: 73.03, p_exact_address: 'House 3 Confidential',
      p_connector: 'Type 2', p_current_type: 'AC', p_power_kw: 22,
      p_access_type: 'public', p_pricing_rate: 80, p_pricing_unit: 'kWh',
      p_private_access_instructions: 'Approved private lockbox 9999'
    })
    assert.ifError(e3); assert.ok(idApproved); runFixtureIds.push(idApproved)
    const { error: s3 } = await hostA.rpc('submit_charger_for_review', { p_charger_id: idApproved, p_expected_version: 1 })
    assert.ifError(s3)
    const { error: a3 } = await reviewer.rpc('review_charger_submission', {
      p_charger_id: idApproved, p_expected_version: 2, p_decision: 'approve'
    })
    assert.ifError(a3)

    // Seed Fixture 4: Withdrawn
    const { data: idWithdrawn, error: e4 } = await hostA.rpc('create_charger_draft', {
      p_name: 'Seed Withdrawn Charger', p_city: 'Islamabad', p_area: 'G-9',
      p_exact_lat: 33.69, p_exact_lng: 73.03, p_exact_address: 'House 4',
      p_connector: 'Type 2', p_current_type: 'AC', p_power_kw: 22,
      p_access_type: 'public', p_pricing_rate: 80, p_pricing_unit: 'kWh',
      p_private_access_instructions: 'Withdrawn private instructions'
    })
    assert.ifError(e4); assert.ok(idWithdrawn); runFixtureIds.push(idWithdrawn)
    const { error: s4 } = await hostA.rpc('submit_charger_for_review', { p_charger_id: idWithdrawn, p_expected_version: 1 })
    assert.ifError(s4)
    const { error: w4 } = await hostA.rpc('withdraw_charger', { p_charger_id: idWithdrawn, p_expected_version: 2 })
    assert.ifError(w4)

    // --- Verify Anonymous Discovery Query ---
    const { data: anonData, error: anonErr } = await anon.from('public_chargers').select('*').in('id', [idDraft, idPending, idApproved, idWithdrawn])
    assert.ifError(anonErr)
    assert.strictEqual(anonData.length, 1, 'Only approved fixture must appear in anonymous public discovery')
    assert.strictEqual(anonData[0].id, idApproved)

    // Check that ALL 7 private columns are absent from anonymous public discovery
    for (const col of PRIVATE_COLUMNS) {
      assert.strictEqual(
        (anonData[0] as Record<string, unknown>)[col],
        undefined,
        `Private column "${col}" must not exist in anonymous public_chargers payload`
      )
    }

    // Explicit selection of private columns on public_chargers must be rejected by PostgreSQL schema
    const { error: anonExplicitErr } = await anon.from('public_chargers').select('exact_address').eq('id', idApproved)
    assert.ok(anonExplicitErr, 'Explicitly selecting private exact_address on public_chargers must fail')

    // --- Verify Signed-in Unrelated User Discovery Query ---
    const { data: bData, error: bErr } = await hostB.from('public_chargers').select('*').in('id', [idDraft, idPending, idApproved, idWithdrawn])
    assert.ifError(bErr)
    assert.strictEqual(bData.length, 1, 'Only approved fixture must appear in signed-in public discovery')
    assert.strictEqual(bData[0].id, idApproved)

    // Check that ALL 7 private columns are absent from signed-in public discovery
    for (const col of PRIVATE_COLUMNS) {
      assert.strictEqual(
        (bData[0] as Record<string, unknown>)[col],
        undefined,
        `Private column "${col}" must not exist in signed-in public_chargers payload`
      )
    }

    // Unrelated user querying chargers master table directly must receive 0 rows (even for the approved listing)
    const { data: bDirectRead, error: bDirectErr } = await hostB.from('chargers').select('*').eq('id', idApproved)
    assert.ifError(bDirectErr)
    assert.strictEqual(bDirectRead?.length, 0, 'Unrelated user querying chargers table for approved listing must receive 0 rows')
  })

  it('5. Stale-review rejection and self-approval rejection: reviewers cannot approve their own listings and stale reviews are rejected', async (t) => {
    if (!isConfigured) { t.skip(SKIP_REASON); return }

    const hostA = await getAuthenticatedClient('TEST_HOST_A_EMAIL', 'TEST_HOST_A_PASSWORD')
    const reviewer = await getAuthenticatedClient('TEST_REVIEWER_EMAIL', 'TEST_REVIEWER_PASSWORD')
    if (!hostA || !reviewer) { t.skip('Skipped: Host A or Reviewer credentials missing'); return }

    // --- Part A: Reviewer cannot self-approve their own listing ---
    const { data: reviewerListingId, error: rCreateErr } = await reviewer.rpc('create_charger_draft', {
      p_name: 'Reviewer Own Charger', p_city: 'Islamabad', p_area: 'F-7',
      p_exact_lat: 33.72, p_exact_lng: 73.05, p_exact_address: 'Reviewer House 1',
      p_connector: 'CCS2', p_current_type: 'DC', p_power_kw: 60,
      p_access_type: 'public', p_pricing_rate: 90, p_pricing_unit: 'kWh'
    })
    assert.ifError(rCreateErr)
    assert.ok(reviewerListingId)
    runFixtureIds.push(reviewerListingId)

    const { error: rSubmitErr } = await reviewer.rpc('submit_charger_for_review', {
      p_charger_id: reviewerListingId,
      p_expected_version: 1
    })
    assert.ifError(rSubmitErr)

    // Reviewer attempts to review their OWN listing -> must be rejected
    const { error: selfApproveErr } = await reviewer.rpc('review_charger_submission', {
      p_charger_id: reviewerListingId,
      p_expected_version: 2,
      p_decision: 'approve'
    })
    assert.ok(selfApproveErr, 'Reviewer self-approval must be rejected')
    assert.match(selfApproveErr.message, /Security violation: reviewers cannot approve or reject their own listings/i)

    // --- Part B: Stale-review rejection ---
    const { data: hostAListingId, error: aCreateErr } = await hostA.rpc('create_charger_draft', {
      p_name: 'Host A Review Test', p_city: 'Islamabad', p_area: 'F-7',
      p_exact_lat: 33.72, p_exact_lng: 73.05, p_exact_address: 'Host A Stale Test St',
      p_connector: 'CCS2', p_current_type: 'DC', p_power_kw: 60,
      p_access_type: 'public', p_pricing_rate: 90, p_pricing_unit: 'kWh'
    })
    assert.ifError(aCreateErr)
    assert.ok(hostAListingId)
    runFixtureIds.push(hostAListingId)

    const { error: aSubmitErr } = await hostA.rpc('submit_charger_for_review', {
      p_charger_id: hostAListingId,
      p_expected_version: 1
    })
    assert.ifError(aSubmitErr) // Now at version 2, status pending_review

    // Reviewer attempts to review with stale expected_version (e.g. 1 instead of 2) -> rejected
    const { error: staleReviewErr } = await reviewer.rpc('review_charger_submission', {
      p_charger_id: hostAListingId,
      p_expected_version: 1, // Stale version!
      p_decision: 'approve'
    })
    assert.ok(staleReviewErr, 'Stale review submission must be rejected')
    assert.match(staleReviewErr.message, /Version mismatch/i)
  })

  it('6. Approved-listing material-edit demotion: material changes auto-demote approved listings to pending_review and remove them from public discovery', async (t) => {
    if (!isConfigured) { t.skip(SKIP_REASON); return }

    const hostA = await getAuthenticatedClient('TEST_HOST_A_EMAIL', 'TEST_HOST_A_PASSWORD')
    const reviewer = await getAuthenticatedClient('TEST_REVIEWER_EMAIL', 'TEST_REVIEWER_PASSWORD')
    const anon = getAnonClient()
    if (!hostA || !reviewer) { t.skip('Skipped: Actor credentials missing'); return }

    // 1. Create and submit listing
    const { data: cId, error: createErr } = await hostA.rpc('create_charger_draft', {
      p_name: 'Approved Demotion Test', p_city: 'Islamabad', p_area: 'F-8',
      p_exact_lat: 33.71, p_exact_lng: 73.04, p_exact_address: 'Demotion St 123',
      p_connector: 'CCS2', p_current_type: 'DC', p_power_kw: 60,
      p_access_type: 'public', p_pricing_rate: 90, p_pricing_unit: 'kWh'
    })
    assert.ifError(createErr)
    assert.ok(cId)
    runFixtureIds.push(cId)

    const { error: submitErr } = await hostA.rpc('submit_charger_for_review', { p_charger_id: cId, p_expected_version: 1 })
    assert.ifError(submitErr)

    // 2. Reviewer approves listing (now version 3, state 'approved')
    const { error: approveErr } = await reviewer.rpc('review_charger_submission', {
      p_charger_id: cId, p_expected_version: 2, p_decision: 'approve'
    })
    assert.ifError(approveErr)

    // 3. Verify it is visible in public discovery
    const { data: pubBefore, error: pubBeforeErr } = await anon.from('public_chargers').select('id').eq('id', cId)
    assert.ifError(pubBeforeErr)
    assert.strictEqual(pubBefore.length, 1, 'Approved listing must be visible in public discovery')

    // 4. Host A executes a material edit (e.g. changing power_kw from 60 to 120)
    const { data: updateRes, error: updateErr } = await hostA.rpc('update_charger', {
      p_charger_id: cId,
      p_expected_version: 3,
      p_name: 'Approved Demotion Test Modified',
      p_city: 'Islamabad',
      p_area: 'F-8',
      p_exact_lat: 33.71,
      p_exact_lng: 73.04,
      p_exact_address: 'Demotion St 123',
      p_connector: 'CCS2',
      p_current_type: 'DC',
      p_power_kw: 120, // Material change
      p_access_type: 'public',
      p_pricing_rate: 90,
      p_pricing_unit: 'kWh'
    })
    assert.ifError(updateErr)
    assert.strictEqual(updateRes.state, 'pending_review', 'Material edit must demote state to pending_review')
    assert.strictEqual(updateRes.demoted, true, 'update_charger response must indicate demoted=true')
    assert.strictEqual(updateRes.version, 4, 'Version must increment to 4')

    // 5. Verify it has immediately DISAPPEARED from public discovery
    const { data: pubAfter, error: pubAfterErr } = await anon.from('public_chargers').select('id').eq('id', cId)
    assert.ifError(pubAfterErr)
    assert.strictEqual(pubAfter.length, 0, 'Demoted listing must immediately disappear from public discovery')
  })

  it('7. Input validations and concurrency: NULL/omitted expected_version, stale host saves, and NULL review decisions are rejected', async (t) => {
    if (!isConfigured) { t.skip(SKIP_REASON); return }

    const hostA = await getAuthenticatedClient('TEST_HOST_A_EMAIL', 'TEST_HOST_A_PASSWORD')
    const reviewer = await getAuthenticatedClient('TEST_REVIEWER_EMAIL', 'TEST_REVIEWER_PASSWORD')
    if (!hostA || !reviewer) { t.skip('Skipped: Actor credentials missing'); return }

    const { data: cId, error: createErr } = await hostA.rpc('create_charger_draft', {
      p_name: 'Validation Test Charger', p_city: 'Islamabad', p_area: 'F-6',
      p_exact_lat: 33.72, p_exact_lng: 73.07, p_exact_address: '123 Address',
      p_connector: 'Type 2', p_current_type: 'AC', p_power_kw: 22,
      p_access_type: 'public', p_pricing_rate: 80, p_pricing_unit: 'kWh'
    })
    assert.ifError(createErr)
    assert.ok(cId)
    runFixtureIds.push(cId)

    // Explicit NULL expected_version on update
    const { error: nullErr } = await hostA.rpc('update_charger', {
      p_charger_id: cId, p_expected_version: null,
      p_name: 'Name', p_city: 'Islamabad', p_area: 'F-6',
      p_exact_lat: 33.72, p_exact_lng: 73.07, p_exact_address: '123 Address',
      p_connector: 'Type 2', p_current_type: 'AC', p_power_kw: 22,
      p_access_type: 'public', p_pricing_rate: 80, p_pricing_unit: 'kWh'
    })
    assert.ok(nullErr, 'NULL expected_version must be rejected')
    assert.match(nullErr.message, /A valid, non-null expected_version is required/i)

    // Omitted expected_version on update
    const { error: omittedErr } = await hostA.rpc('update_charger', {
      p_charger_id: cId,
      p_name: 'Name', p_city: 'Islamabad', p_area: 'F-6',
      p_exact_lat: 33.72, p_exact_lng: 73.07, p_exact_address: '123 Address',
      p_connector: 'Type 2', p_current_type: 'AC', p_power_kw: 22,
      p_access_type: 'public', p_pricing_rate: 80, p_pricing_unit: 'kWh'
    } as unknown as Record<string, unknown>)
    assert.ok(omittedErr, 'Omitted expected_version must cause RPC signature rejection')

    // Valid update bumps version to 2
    const { error: u1 } = await hostA.rpc('update_charger', {
      p_charger_id: cId, p_expected_version: 1,
      p_name: 'Updated Once', p_city: 'Islamabad', p_area: 'F-6',
      p_exact_lat: 33.72, p_exact_lng: 73.07, p_exact_address: '123 Address',
      p_connector: 'Type 2', p_current_type: 'AC', p_power_kw: 22,
      p_access_type: 'public', p_pricing_rate: 80, p_pricing_unit: 'kWh'
    })
    assert.ifError(u1)

    // Stale update sending old version 1 -> rejected
    const { error: staleErr } = await hostA.rpc('update_charger', {
      p_charger_id: cId, p_expected_version: 1,
      p_name: 'Stale Attempt', p_city: 'Islamabad', p_area: 'F-6',
      p_exact_lat: 33.72, p_exact_lng: 73.07, p_exact_address: '123 Address',
      p_connector: 'Type 2', p_current_type: 'AC', p_power_kw: 22,
      p_access_type: 'public', p_pricing_rate: 80, p_pricing_unit: 'kWh'
    })
    assert.ok(staleErr, 'Stale update must be rejected')
    assert.match(staleErr.message, /Version mismatch/i)

    // Submit for review (bumps version to 3)
    const { error: submitErr } = await hostA.rpc('submit_charger_for_review', { p_charger_id: cId, p_expected_version: 2 })
    assert.ifError(submitErr)

    // Reviewer calls with NULL decision -> rejected
    const { error: nullDecisionErr } = await reviewer.rpc('review_charger_submission', {
      p_charger_id: cId, p_expected_version: 3, p_decision: null
    })
    assert.ok(nullDecisionErr, 'NULL review decision must be rejected')
    assert.match(nullDecisionErr.message, /Invalid review decision: must be explicitly "approve" or "reject"/i)
  })
})
