/**
 * Phase 3 Live Database Integration & Concurrency Test Suite
 *
 * SAFETY GUARDRAILS:
 * - Mutations are permitted ONLY if ALLOW_DISPOSABLE_TEST_MUTATIONS="true".
 * - The primary project URL (from .env.local / VITE_SUPABASE_URL) is explicitly
 *   checked and REJECTED to prevent accidental mutation of the development project.
 * - Test clients disable session persistence and automatic token refresh.
 * - Runs against the isolated disposable test database only.
 * - Every test uses independent, real fixtures created via host submission and
 *   reviewer approval workflows (no administrative version overwrites).
 *
 * EXECUTABLE COMMAND:
 *   node --env-file=.env.test.local --test --experimental-strip-types tests/phase3Bookings.test.ts
 */

import { describe, it, before, after, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import crypto from 'node:crypto'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'

// ── Environment Loading & Guardrails ──────────────────────────────────────────

try {
  process.loadEnvFile('.env.test.local')
} catch {
  // Ignored if file does not exist; variables may be injected directly
}

const ALLOW_MUTATIONS = process.env.ALLOW_DISPOSABLE_TEST_MUTATIONS === 'true'
const testUrl = (process.env.TEST_SUPABASE_URL ?? '').trim()
const testAnonKey = (process.env.TEST_SUPABASE_ANON_KEY ?? '').trim()
const testServiceKey = (process.env.TEST_SUPABASE_SERVICE_ROLE_KEY ?? '').trim()
const hostAEmail = process.env.TEST_HOST_A_EMAIL || 'host_a@test.local'
const hostAPassword = process.env.TEST_HOST_A_PASSWORD || 'Password123!'
const hostBEmail = process.env.TEST_HOST_B_EMAIL || 'host_b@test.local'
const hostBPassword = process.env.TEST_HOST_B_PASSWORD || 'Password123!'
const reviewerEmail = process.env.TEST_REVIEWER_EMAIL || 'reviewer@test.local'
const reviewerPassword = process.env.TEST_REVIEWER_PASSWORD || 'Password123!'

// Known primary development project identifier to guard against accidental execution
const PRIMARY_PROJECT_ID = 'gpijwxrqblsvzqvfjrax'

if (testUrl.includes(PRIMARY_PROJECT_ID)) {
  throw new Error(
    `FATAL: TEST_SUPABASE_URL points to the primary project (${PRIMARY_PROJECT_ID}). Integration tests can only run against a separate, disposable test project.`
  )
}

// Read primary config from .env.local to ensure complete isolation
if (fs.existsSync('.env.local')) {
  for (const line of fs.readFileSync('.env.local', 'utf8').split('\n')) {
    const match = line.match(/^VITE_SUPABASE_URL=(.*)$/)
    if (match) {
      const primaryUrl = match[1].trim().replace(/^['"]|['"]$/g, '')
      if (primaryUrl && testUrl === primaryUrl) {
        throw new Error('CRITICAL SAFETY FAILURE: TEST_SUPABASE_URL matches primary production URL!')
      }
    }
  }
}

if (!ALLOW_MUTATIONS) {
  throw new Error('Mutations disabled: ALLOW_DISPOSABLE_TEST_MUTATIONS="true" is required to run integration tests.')
}

if (!testUrl || !testAnonKey || !testServiceKey) {
  throw new Error('Test environment missing required credentials in .env.test.local')
}

// ── Client Helpers ────────────────────────────────────────────────────────────

function makeAnonClient(): SupabaseClient {
  return createClient(testUrl, testAnonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  })
}

function makeServiceClient(): SupabaseClient {
  return createClient(testUrl, testServiceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  })
}

async function makeAuthClient(email: string, pass: string): Promise<{ client: SupabaseClient; userId: string }> {
  const client = createClient(testUrl, testAnonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  })
  const { data, error } = await client.auth.signInWithPassword({ email, password: pass })
  if (error || !data.user) {
    throw new Error(`Auth failed for ${email}: ${error?.message}`)
  }
  return { client, userId: data.user.id }
}

describe('Phase 3 Bookings & Concurrency Integration Tests', () => {
  let adminClient: SupabaseClient
  let hostA: { client: SupabaseClient; userId: string }
  let hostB: { client: SupabaseClient; userId: string } // Acts as driver
  let reviewer: { client: SupabaseClient; userId: string }

  // Track created fixtures for guaranteed cleanup: retained until all cleanup ops succeed
  const createdChargerIds: string[] = []

  before(async () => {
    adminClient = makeServiceClient()
    hostA = await makeAuthClient(hostAEmail, hostAPassword)
    hostB = await makeAuthClient(hostBEmail, hostBPassword)
    reviewer = await makeAuthClient(reviewerEmail, reviewerPassword)
  })

  afterEach(async () => {
    // Retain each fixture ID until all its cleanup operations and verification checks succeed
    for (let i = createdChargerIds.length - 1; i >= 0; i--) {
      const id = createdChargerIds[i]

      const { error: bErr } = await adminClient.from('bookings').delete().eq('charger_id', id)
      assert.ifError(bErr)
      const { error: wErr } = await adminClient.from('charger_availability_windows').delete().eq('charger_id', id)
      assert.ifError(wErr)
      const { error: cErr } = await adminClient.from('chargers').delete().eq('id', id)
      assert.ifError(cErr)

      // Verify no dangling rows remain for this fixture
      const { data: bRows, error: bCheckErr } = await adminClient.from('bookings').select('id').eq('charger_id', id)
      assert.ifError(bCheckErr)
      assert.equal(bRows?.length, 0, `Expected 0 booking rows remaining for fixture ${id}`)

      const { data: wRows, error: wCheckErr } = await adminClient.from('charger_availability_windows').select('id').eq('charger_id', id)
      assert.ifError(wCheckErr)
      assert.equal(wRows?.length, 0, `Expected 0 availability rows remaining for fixture ${id}`)

      const { data: cRows, error: cCheckErr } = await adminClient.from('chargers').select('id').eq('id', id)
      assert.ifError(cCheckErr)
      assert.equal(cRows?.length, 0, `Expected 0 charger rows remaining for fixture ${id}`)

      // Cleanup and verification succeeded: remove from tracking array
      createdChargerIds.splice(i, 1)
    }
    assert.equal(createdChargerIds.length, 0, 'All tracked fixtures must be successfully cleaned up in afterEach')
  })

  after(async () => {
    // Final verification that no dangling test fixtures remain
    for (let i = createdChargerIds.length - 1; i >= 0; i--) {
      const id = createdChargerIds[i]

      const { error: bErr } = await adminClient.from('bookings').delete().eq('charger_id', id)
      assert.ifError(bErr)
      const { error: wErr } = await adminClient.from('charger_availability_windows').delete().eq('charger_id', id)
      assert.ifError(wErr)
      const { error: cErr } = await adminClient.from('chargers').delete().eq('id', id)
      assert.ifError(cErr)

      const { data: bRows, error: bCheckErr } = await adminClient.from('bookings').select('id').eq('charger_id', id)
      assert.ifError(bCheckErr)
      assert.equal(bRows?.length, 0, `Expected 0 booking rows remaining for fixture ${id}`)

      const { data: wRows, error: wCheckErr } = await adminClient.from('charger_availability_windows').select('id').eq('charger_id', id)
      assert.ifError(wCheckErr)
      assert.equal(wRows?.length, 0, `Expected 0 availability rows remaining for fixture ${id}`)

      const { data: cRows, error: cCheckErr } = await adminClient.from('chargers').select('id').eq('id', id)
      assert.ifError(cCheckErr)
      assert.equal(cRows?.length, 0, `Expected 0 charger rows remaining for fixture ${id}`)

      createdChargerIds.splice(i, 1)
    }
    assert.equal(createdChargerIds.length, 0, 'No dangling test fixtures remain after all tests')
  })

  // Helper to create an approved charger fixture through real lifecycles (v1 draft -> v2 pending -> v3 approved)
  async function createApprovedFixture(overrides: Record<string, unknown> = {}): Promise<{ chargerId: string; version: number }> {
    const payload = {
      p_name: 'Phase 3 Fixture Charger',
      p_city: 'Islamabad',
      p_area: 'F-7 Markaz',
      p_exact_lat: 33.721234,
      p_exact_lng: 73.056789,
      p_exact_address: 'Plaza 45, F-7 Markaz, Islamabad',
      p_connector: 'Type 2',
      p_current_type: 'AC',
      p_power_kw: 22.0,
      p_access_type: 'public',
      p_pricing_rate: 65.0,
      p_pricing_unit: 'hour',
      p_parking_fee: '100',
      p_session_fee: '50',
      p_public_access_instructions: 'Near main entrance',
      p_private_access_instructions: 'Gate lockbox PIN: 9988',
      ...overrides,
    }

    const { data: draftId, error: draftErr } = await hostA.client.rpc('create_charger_draft', payload)
    assert.ifError(draftErr)
    assert.ok(draftId, 'Charger draft must be created')
    createdChargerIds.push(draftId)

    const { error: subErr } = await hostA.client.rpc('submit_charger_for_review', {
      p_charger_id: draftId,
      p_expected_version: 1,
    })
    assert.ifError(subErr)

    const { error: revErr } = await reviewer.client.rpc('review_charger_submission', {
      p_charger_id: draftId,
      p_expected_version: 2,
      p_decision: 'approve',
    })
    assert.ifError(revErr)

    const { data: row, error: fetchErr } = await adminClient.from('chargers').select('version').eq('id', draftId).single()
    assert.ifError(fetchErr)
    return { chargerId: draftId, version: row.version }
  }

  it('1. Direct mutations denied for anon and authenticated on Phase 3 tables (SQLSTATE 42501)', async () => {
    const { chargerId } = await createApprovedFixture()
    const now = Date.now()
    const s = new Date(now + 86400000).toISOString()
    const e = new Date(now + 86400000 + 3600000 * 2).toISOString()
    const anon = makeAnonClient()

    // 1. Direct mutation attempts on charger_availability_windows by anon
    const { error: aWinIns } = await anon.from('charger_availability_windows').insert({
      charger_id: chargerId,
      start_time: s,
      end_time: e,
    })
    assert.equal(aWinIns?.code, '42501', 'Direct INSERT on charger_availability_windows by anon must return 42501')

    const { error: aWinUpd } = await anon.from('charger_availability_windows').update({ end_time: e }).eq('charger_id', chargerId)
    assert.equal(aWinUpd?.code, '42501', 'Direct UPDATE on charger_availability_windows by anon must return 42501')

    const { error: aWinDel } = await anon.from('charger_availability_windows').delete().eq('charger_id', chargerId)
    assert.equal(aWinDel?.code, '42501', 'Direct DELETE on charger_availability_windows by anon must return 42501')

    // 2. Direct mutation attempts on charger_availability_windows by authenticated
    const { error: hWinIns } = await hostA.client.from('charger_availability_windows').insert({
      charger_id: chargerId,
      start_time: s,
      end_time: e,
    })
    assert.equal(hWinIns?.code, '42501', 'Direct INSERT on charger_availability_windows by authenticated must return 42501')

    const { error: hWinUpd } = await hostA.client.from('charger_availability_windows').update({ end_time: e }).eq('charger_id', chargerId)
    assert.equal(hWinUpd?.code, '42501', 'Direct UPDATE on charger_availability_windows by authenticated must return 42501')

    const { error: hWinDel } = await hostA.client.from('charger_availability_windows').delete().eq('charger_id', chargerId)
    assert.equal(hWinDel?.code, '42501', 'Direct DELETE on charger_availability_windows by authenticated must return 42501')

    // 3. Direct mutation attempts on bookings by anon
    const { error: aBookIns } = await anon.from('bookings').insert({
      charger_id: chargerId,
      charger_version: 3,
      driver_id: hostB.userId,
      host_id: hostA.userId,
      idempotency_key: crypto.randomUUID(),
      start_time: s,
      end_time: e,
      state: 'requested',
      pricing_currency: 'PKR',
      pricing_rate: 65,
      pricing_unit: 'hour',
    })
    assert.equal(aBookIns?.code, '42501', 'Direct INSERT on bookings by anon must return 42501')

    const { error: aBookUpd } = await anon.from('bookings').update({ state: 'accepted' }).eq('charger_id', chargerId)
    assert.equal(aBookUpd?.code, '42501', 'Direct UPDATE on bookings by anon must return 42501')

    const { error: aBookDel } = await anon.from('bookings').delete().eq('charger_id', chargerId)
    assert.equal(aBookDel?.code, '42501', 'Direct DELETE on bookings by anon must return 42501')

    // 4. Direct mutation attempts on bookings by authenticated
    const { error: hBookIns } = await hostB.client.from('bookings').insert({
      charger_id: chargerId,
      charger_version: 3,
      driver_id: hostB.userId,
      host_id: hostA.userId,
      idempotency_key: crypto.randomUUID(),
      start_time: s,
      end_time: e,
      state: 'requested',
      pricing_currency: 'PKR',
      pricing_rate: 65,
      pricing_unit: 'hour',
    })
    assert.equal(hBookIns?.code, '42501', 'Direct INSERT on bookings by authenticated must return 42501')

    const { error: hBookUpd } = await hostB.client.from('bookings').update({ state: 'accepted' }).eq('charger_id', chargerId)
    assert.equal(hBookUpd?.code, '42501', 'Direct UPDATE on bookings by authenticated must return 42501')

    const { error: hBookDel } = await hostB.client.from('bookings').delete().eq('charger_id', chargerId)
    assert.equal(hBookDel?.code, '42501', 'Direct DELETE on bookings by authenticated must return 42501')
  })

  it('2. Availability reads without leaking private charger rows (approved vs draft)', async () => {
    const { chargerId } = await createApprovedFixture()
    const now = Date.now()
    const winStart = new Date(now + 3600000 * 2).toISOString()
    const winEnd = new Date(now + 3600000 * 8).toISOString()

    const { error: winErr } = await hostA.client.rpc('set_charger_availability', {
      p_charger_id: chargerId,
      p_start_time: winStart,
      p_end_time: winEnd,
    })
    assert.ifError(winErr)

    // Anonymous user can read availability for approved charger
    const anon = makeAnonClient()
    const { data: anonApprovedWins, error: anonErr } = await anon
      .from('charger_availability_windows')
      .select('*')
      .eq('charger_id', chargerId)
    assert.ifError(anonErr)
    assert.equal(anonApprovedWins?.length, 1, 'Anon must see availability window of approved charger')

    // Unrelated driver can read availability for approved charger
    const { data: driverApprovedWins, error: driverErr } = await hostB.client
      .from('charger_availability_windows')
      .select('*')
      .eq('charger_id', chargerId)
    assert.ifError(driverErr)
    assert.equal(driverApprovedWins?.length, 1, 'Unrelated driver must see availability window of approved charger')

    // Create a draft charger
    const { data: draftId, error: draftErr } = await hostA.client.rpc('create_charger_draft', {
      p_name: 'Unpublished Draft Charger',
      p_city: 'Islamabad',
      p_area: 'F-8 Markaz',
      p_exact_lat: 33.711111,
      p_exact_lng: 73.044444,
      p_exact_address: 'Private Residence, F-8, Islamabad',
      p_connector: 'Type 2',
      p_current_type: 'AC',
      p_power_kw: 11.0,
      p_access_type: 'customer-only',
      p_pricing_rate: 40.0,
      p_pricing_unit: 'hour',
    })
    assert.ifError(draftErr)
    createdChargerIds.push(draftId)

    // Insert availability window via admin for unpublished charger
    const { error: winDraftErr } = await adminClient.from('charger_availability_windows').insert({
      charger_id: draftId,
      start_time: winStart,
      end_time: winEnd,
    })
    assert.ifError(winDraftErr)

    // Anon and unrelated driver must receive ZERO rows for unpublished charger availability via RLS
    const { data: anonDraftWins, error: anonDraftErr } = await anon.from('charger_availability_windows').select('*').eq('charger_id', draftId)
    assert.ifError(anonDraftErr)
    assert.equal(anonDraftWins?.length, 0, 'Anon must receive 0 rows for unpublished charger availability')

    const { data: driverDraftWins, error: driverDraftErr } = await hostB.client.from('charger_availability_windows').select('*').eq('charger_id', draftId)
    assert.ifError(driverDraftErr)
    assert.equal(driverDraftWins?.length, 0, 'Unrelated driver must receive 0 rows for unpublished charger availability')

    // Host can read availability for own draft charger
    const { data: hostDraftWins, error: hostDraftErr } = await hostA.client.from('charger_availability_windows').select('*').eq('charger_id', draftId)
    assert.ifError(hostDraftErr)
    assert.equal(hostDraftWins?.length, 1, 'Owner must be able to view availability on own draft charger')

    // Private charger table direct SELECT fails closed for anon with 42501 (no SELECT permission)
    const { data: anonChargerRows, error: anonChargerErr } = await anon.from('chargers').select('exact_address').eq('id', draftId)
    assert.equal(anonChargerErr?.code, '42501', 'Anon direct SELECT on chargers must fail with code 42501')
    assert.ok(!anonChargerRows || anonChargerRows.length === 0, 'Anon direct SELECT on chargers returns no data')
  })

  it('3. Strict driver/host-only booking SELECT (Reviewer denied access, Anon fails 42501)', async () => {
    const { chargerId } = await createApprovedFixture()
    const now = Date.now()
    const winStart = new Date(now + 3600000 * 2).toISOString()
    const winEnd = new Date(now + 3600000 * 8).toISOString()

    const { error: winErr } = await hostA.client.rpc('set_charger_availability', {
      p_charger_id: chargerId,
      p_start_time: winStart,
      p_end_time: winEnd,
    })
    assert.ifError(winErr)

    const reqStart = new Date(now + 3600000 * 3).toISOString()
    const reqEnd = new Date(now + 3600000 * 5).toISOString()

    const { data: bookRes, error: bookErr } = await hostB.client.rpc('request_booking', {
      p_charger_id: chargerId,
      p_start_time: reqStart,
      p_end_time: reqEnd,
      p_idempotency_key: crypto.randomUUID(),
    })
    assert.ifError(bookErr)
    const bookingId = bookRes.id

    // Driver can read own booking
    const { data: driverBookings, error: dErr } = await hostB.client.from('bookings').select('id').eq('id', bookingId)
    assert.ifError(dErr)
    assert.equal(driverBookings?.length, 1, 'Driver can read own booking')

    // Host can read booking on own charger
    const { data: hostBookings, error: hErr } = await hostA.client.from('bookings').select('id').eq('id', bookingId)
    assert.ifError(hErr)
    assert.equal(hostBookings?.length, 1, 'Host can read booking on own charger')

    // Reviewer SELECT is denied via RLS (returns 0 rows for authenticated non-party)
    const { data: reviewerBookings, error: rErr } = await reviewer.client.from('bookings').select('id').eq('id', bookingId)
    assert.ifError(rErr)
    assert.equal(reviewerBookings?.length, 0, 'Reviewer must receive 0 rows from bookings RLS')

    // Anon direct SELECT is denied with code 42501 (privilege revoked)
    const { data: anonBookings, error: anonBookingErr } = await makeAnonClient().from('bookings').select('id').eq('id', bookingId)
    assert.equal(anonBookingErr?.code, '42501', 'Anon direct SELECT on bookings must fail with code 42501')
    assert.ok(!anonBookings || anonBookings.length === 0, 'Anon receives no data from bookings')
  })

  it('4. Request booking validations: lead time (35m), minimum (30m), maximum (8h), and self-booking rejection', async () => {
    const { chargerId } = await createApprovedFixture()
    const now = Date.now()
    const winStart = new Date(now + 60000 * 10).toISOString()
    const winEnd = new Date(now + 86400000 * 2).toISOString()

    const { error: winErr } = await hostA.client.rpc('set_charger_availability', {
      p_charger_id: chargerId,
      p_start_time: winStart,
      p_end_time: winEnd,
    })
    assert.ifError(winErr)

    // 1. Lead time < 35 minutes rejection
    const shortLeadStart = new Date(now + 60000 * 20).toISOString()
    const shortLeadEnd = new Date(now + 60000 * 60).toISOString()
    const { error: leadErr } = await hostB.client.rpc('request_booking', {
      p_charger_id: chargerId,
      p_start_time: shortLeadStart,
      p_end_time: shortLeadEnd,
      p_idempotency_key: crypto.randomUUID(),
    })
    assert.ok(leadErr, 'Request with < 35 min lead time must fail')
    assert.ok(
      leadErr.message.includes('Booking requests must be submitted at least 35 minutes before start time.'),
      `Unexpected lead error: ${leadErr.message}`
    )

    // 2. Minimum duration < 30 minutes rejection (start 40m in future, duration 15m)
    const validStart = new Date(now + 60000 * 40).toISOString()
    const shortDurationEnd = new Date(now + 60000 * 55).toISOString()
    const { error: minDurErr } = await hostB.client.rpc('request_booking', {
      p_charger_id: chargerId,
      p_start_time: validStart,
      p_end_time: shortDurationEnd,
      p_idempotency_key: crypto.randomUUID(),
    })
    assert.ok(minDurErr, 'Request with < 30 min duration must fail')
    assert.ok(
      minDurErr.message.includes('Minimum session duration is 30 minutes.'),
      `Unexpected min duration error: ${minDurErr.message}`
    )

    // 3. Maximum duration > 8 hours rejection (start 40m in future, duration 9 hours)
    const longDurationEnd = new Date(now + 60000 * 40 + 3600000 * 9).toISOString()
    const { error: maxDurErr } = await hostB.client.rpc('request_booking', {
      p_charger_id: chargerId,
      p_start_time: validStart,
      p_end_time: longDurationEnd,
      p_idempotency_key: crypto.randomUUID(),
    })
    assert.ok(maxDurErr, 'Request with > 8 hours duration must fail')
    assert.ok(
      maxDurErr.message.includes('Maximum session duration is 8 hours.'),
      `Unexpected max duration error: ${maxDurErr.message}`
    )

    // 4. Self-booking rejection (Host A trying to book their own charger)
    const validEnd = new Date(now + 60000 * 40 + 3600000 * 1).toISOString()
    const { error: selfErr } = await hostA.client.rpc('request_booking', {
      p_charger_id: chargerId,
      p_start_time: validStart,
      p_end_time: validEnd,
      p_idempotency_key: crypto.randomUUID(),
    })
    assert.ok(selfErr, 'Self-booking must fail')
    assert.ok(
      selfErr.message.includes('Drivers cannot book their own charger listings.'),
      `Unexpected self-booking error: ${selfErr.message}`
    )
  })

  it('5. Concurrent identical idempotency retries serialize and return one booking ID', async () => {
    const { chargerId } = await createApprovedFixture()
    const now = Date.now()
    const winStart = new Date(now + 3600000 * 2).toISOString()
    const winEnd = new Date(now + 3600000 * 8).toISOString()

    const { error: winErr } = await hostA.client.rpc('set_charger_availability', {
      p_charger_id: chargerId,
      p_start_time: winStart,
      p_end_time: winEnd,
    })
    assert.ifError(winErr)

    const reqStart = new Date(now + 3600000 * 3).toISOString()
    const reqEnd = new Date(now + 3600000 * 5).toISOString()
    const sharedIdemKey = crypto.randomUUID()

    // Fire 2 concurrent identical requests
    const [res1, res2] = await Promise.all([
      hostB.client.rpc('request_booking', {
        p_charger_id: chargerId,
        p_start_time: reqStart,
        p_end_time: reqEnd,
        p_idempotency_key: sharedIdemKey,
      }),
      hostB.client.rpc('request_booking', {
        p_charger_id: chargerId,
        p_start_time: reqStart,
        p_end_time: reqEnd,
        p_idempotency_key: sharedIdemKey,
      }),
    ])

    assert.ifError(res1.error)
    assert.ifError(res2.error)
    assert.ok(res1.data?.id, 'First response must have booking ID')
    assert.ok(res2.data?.id, 'Second response must have booking ID')
    assert.equal(res1.data.id, res2.data.id, 'Concurrent identical retries must return the exact same booking ID')

    // Exactly one is flagged as initial insertion and one as replay
    const replayFlags = [res1.data.idempotent_replay, res2.data.idempotent_replay].sort()
    assert.deepEqual(replayFlags, [false, true], 'One response is initial insertion; the other is idempotent replay')

    // Retry with SAME idempotency key but DIFFERENT payload (targeting another time) -> must fail with collision
    const { error: collisionErr } = await hostB.client.rpc('request_booking', {
      p_charger_id: chargerId,
      p_start_time: reqStart,
      p_end_time: new Date(now + 3600000 * 6).toISOString(),
      p_idempotency_key: sharedIdemKey,
    })
    assert.ok(collisionErr?.message.includes('Idempotency key collision'), 'Altered payload must trigger collision error')
  })

  it('6. Null-safe fee calculations (unknown/unparseable fees return NULL estimated_total)', async () => {
    const now = Date.now()
    const winStart = new Date(now + 3600000 * 2).toISOString()
    const winEnd = new Date(now + 3600000 * 8).toISOString()

    // Case 6a: Parseable numeric parking and session fees (hour unit)
    const { chargerId: c1 } = await createApprovedFixture({
      p_pricing_unit: 'hour',
      p_pricing_rate: 50.0,
      p_parking_fee: '100',
      p_session_fee: '25.50',
    })
    const { error: win1Err } = await hostA.client.rpc('set_charger_availability', { p_charger_id: c1, p_start_time: winStart, p_end_time: winEnd })
    assert.ifError(win1Err)

    const { data: b1, error: b1Err } = await hostB.client.rpc('request_booking', {
      p_charger_id: c1,
      p_start_time: new Date(now + 3600000 * 3).toISOString(),
      p_end_time: new Date(now + 3600000 * 5).toISOString(), // 2 hours
      p_idempotency_key: crypto.randomUUID(),
    })
    assert.ifError(b1Err)
    const { data: row1, error: r1Err } = await adminClient.from('bookings').select('estimated_total').eq('id', b1.id).single()
    assert.ifError(r1Err)
    // 50 * 2 + 100 + 25.50 = 225.50
    assert.equal(Number(row1.estimated_total), 225.5)

    // Case 6b: Unparseable parking fee ('50/hour' or 'Varies') -> estimated_total must be NULL
    const { chargerId: c2 } = await createApprovedFixture({
      p_pricing_unit: 'hour',
      p_pricing_rate: 50.0,
      p_parking_fee: '50/hour', // Cannot be parsed as flat numeric
      p_session_fee: '20',
    })
    const { error: win2Err } = await hostA.client.rpc('set_charger_availability', { p_charger_id: c2, p_start_time: winStart, p_end_time: winEnd })
    assert.ifError(win2Err)

    const { data: b2, error: b2Err } = await hostB.client.rpc('request_booking', {
      p_charger_id: c2,
      p_start_time: new Date(now + 3600000 * 3).toISOString(),
      p_end_time: new Date(now + 3600000 * 5).toISOString(),
      p_idempotency_key: crypto.randomUUID(),
    })
    assert.ifError(b2Err)
    const { data: row2, error: r2Err } = await adminClient.from('bookings').select('estimated_total').eq('id', b2.id).single()
    assert.ifError(r2Err)
    assert.equal(row2.estimated_total, null, 'Unparseable parking fee must produce NULL estimated_total')

    // Case 6c: kWh pricing unit -> estimated_total must always be NULL
    const { chargerId: c3 } = await createApprovedFixture({
      p_pricing_unit: 'kWh',
      p_pricing_rate: 80.0,
    })
    const { error: win3Err } = await hostA.client.rpc('set_charger_availability', { p_charger_id: c3, p_start_time: winStart, p_end_time: winEnd })
    assert.ifError(win3Err)

    const { data: b3, error: b3Err } = await hostB.client.rpc('request_booking', {
      p_charger_id: c3,
      p_start_time: new Date(now + 3600000 * 3).toISOString(),
      p_end_time: new Date(now + 3600000 * 5).toISOString(),
      p_idempotency_key: crypto.randomUUID(),
    })
    assert.ifError(b3Err)
    const { data: row3, error: r3Err } = await adminClient.from('bookings').select('estimated_total').eq('id', b3.id).single()
    assert.ifError(r3Err)
    assert.equal(row3.estimated_total, null, 'kWh unit must produce NULL estimated_total')
  })

  it('7. Expired request transition persists after host response', async () => {
    const { chargerId } = await createApprovedFixture()
    const now = Date.now()
    const winStart = new Date(now + 3600000 * 2).toISOString()
    const winEnd = new Date(now + 3600000 * 8).toISOString()

    const { error: winErr } = await hostA.client.rpc('set_charger_availability', {
      p_charger_id: chargerId,
      p_start_time: winStart,
      p_end_time: winEnd,
    })
    assert.ifError(winErr)

    // Insert an expired booking request directly via admin (expires_at in past)
    const pastExpiry = new Date(now - 60000 * 10).toISOString()
    const { data: expBooking, error: insErr } = await adminClient
      .from('bookings')
      .insert({
        charger_id: chargerId,
        charger_version: 3,
        driver_id: hostB.userId,
        host_id: hostA.userId,
        idempotency_key: crypto.randomUUID(),
        start_time: new Date(now + 3600000 * 3).toISOString(),
        end_time: new Date(now + 3600000 * 5).toISOString(),
        state: 'requested',
        pricing_currency: 'PKR',
        pricing_rate: 65,
        pricing_unit: 'hour',
        expires_at: pastExpiry,
      })
      .select()
      .single()
    assert.ifError(insErr)
    assert.ok(expBooking?.id)

    // Host attempts to respond (accept) to expired request
    const { data: respData, error: respErr } = await hostA.client.rpc('respond_to_booking', {
      p_booking_id: expBooking.id,
      p_expected_version: 1,
      p_decision: 'accept',
    })
    assert.ifError(respErr)
    assert.equal(respData?.success, false)
    assert.equal(respData?.error, 'expired')

    // Verify expired state persisted in database and version incremented
    const { data: bRow, error: bRowErr } = await adminClient
      .from('bookings')
      .select('state, version')
      .eq('id', expBooking.id)
      .single()
    assert.ifError(bRowErr)
    assert.equal(bRow.state, 'expired', 'Expired state must persist in database')
    assert.equal(bRow.version, 2, 'Version must be incremented on transition to expired')
  })

  it('8. Check-in boundaries: rejection before start_time, acceptance during [start_time, end_time), and ended_unconfirmed persistence', async () => {
    const { chargerId } = await createApprovedFixture()
    const now = Date.now()

    // 1. Rejection before start_time: scheduled in future, clock_timestamp() < start_time
    const winStart = new Date(now + 86400000).toISOString()
    const winEnd = new Date(now + 86400000 + 3600000 * 8).toISOString()
    const { error: winErr } = await hostA.client.rpc('set_charger_availability', {
      p_charger_id: chargerId,
      p_start_time: winStart,
      p_end_time: winEnd,
    })
    assert.ifError(winErr)

    const futureStart = new Date(now + 86400000 + 3600000 * 2).toISOString()
    const futureEnd = new Date(now + 86400000 + 3600000 * 4).toISOString()
    const { data: futureReq, error: reqErr } = await hostB.client.rpc('request_booking', {
      p_charger_id: chargerId,
      p_start_time: futureStart,
      p_end_time: futureEnd,
      p_idempotency_key: crypto.randomUUID(),
    })
    assert.ifError(reqErr)

    const { error: accErr } = await hostA.client.rpc('respond_to_booking', {
      p_booking_id: futureReq.id,
      p_expected_version: 1,
      p_decision: 'accept',
    })
    assert.ifError(accErr)

    // Attempt check-in before start_time
    const { error: earlyErr } = await hostB.client.rpc('check_in_booking', {
      p_booking_id: futureReq.id,
      p_expected_version: 2,
    })
    assert.ok(earlyErr, 'Check-in before start_time must be rejected')
    assert.ok(
      earlyErr.message.includes('Check-in is permitted only after start time has arrived.'),
      `Unexpected check-in error: ${earlyErr.message}`
    )

    // 2. Acceptance during [start_time, end_time) window
    const activeStart = new Date(now - 300000).toISOString() // 5m ago
    const activeEnd = new Date(now + 3600000).toISOString()  // 1h in future
    const { data: activeBooking, error: activeInsErr } = await adminClient
      .from('bookings')
      .insert({
        charger_id: chargerId,
        charger_version: 3,
        driver_id: hostB.userId,
        host_id: hostA.userId,
        idempotency_key: crypto.randomUUID(),
        start_time: activeStart,
        end_time: activeEnd,
        state: 'accepted',
        pricing_currency: 'PKR',
        pricing_rate: 65,
        pricing_unit: 'hour',
        expires_at: activeStart,
      })
      .select()
      .single()
    assert.ifError(activeInsErr)

    // Check-in during [start_time, end_time) must succeed
    const { data: checkInData, error: checkInErr } = await hostB.client.rpc('check_in_booking', {
      p_booking_id: activeBooking.id,
      p_expected_version: 1,
    })
    assert.ifError(checkInErr)
    assert.equal(checkInData?.success, true)
    assert.equal(checkInData?.state, 'checked_in')

    // 3. Insert an accepted booking whose scheduled session has completely elapsed
    const pastStart = new Date(now - 3600000 * 2).toISOString()
    const pastEnd = new Date(now - 3600000 * 1).toISOString()
    const { data: elapsedBooking, error: insErr } = await adminClient
      .from('bookings')
      .insert({
        charger_id: chargerId,
        charger_version: 3,
        driver_id: hostB.userId,
        host_id: hostA.userId,
        idempotency_key: crypto.randomUUID(),
        start_time: pastStart,
        end_time: pastEnd,
        state: 'accepted',
        pricing_currency: 'PKR',
        pricing_rate: 65,
        pricing_unit: 'hour',
        expires_at: pastStart,
      })
      .select()
      .single()
    assert.ifError(insErr)

    // Driver attempts check-in on elapsed session
    const { data: resData, error: resErr } = await hostB.client.rpc('check_in_booking', {
      p_booking_id: elapsedBooking.id,
      p_expected_version: 1,
    })

    // Must return structured failure WITHOUT transaction rollback
    assert.ifError(resErr)
    assert.equal(resData.success, false)
    assert.equal(resData.error, 'session_ended_unconfirmed')
    assert.equal(resData.state, 'ended_unconfirmed')

    // Verify database state is persisted as 'ended_unconfirmed'
    const { data: persistedRow, error: pErr } = await adminClient
      .from('bookings')
      .select('state')
      .eq('id', elapsedBooking.id)
      .single()
    assert.ifError(pErr)
    assert.equal(persistedRow.state, 'ended_unconfirmed', 'State must be persisted as ended_unconfirmed')
  })

  it('9. Adjacent sessions are accepted without exclusion overlap', async () => {
    const { chargerId } = await createApprovedFixture()
    const now = Date.now()
    const winStart = new Date(now + 86400000).toISOString()
    const winEnd = new Date(now + 86400000 + 3600000 * 10).toISOString()

    const { error: winErr } = await hostA.client.rpc('set_charger_availability', {
      p_charger_id: chargerId,
      p_start_time: winStart,
      p_end_time: winEnd,
    })
    assert.ifError(winErr)

    // Session 1: [10:00, 11:00)
    const s1 = new Date(now + 86400000 + 3600000 * 2).toISOString()
    const e1 = new Date(now + 86400000 + 3600000 * 3).toISOString()
    // Session 2: [11:00, 12:00) - strictly adjacent to Session 1
    const s2 = e1
    const e2 = new Date(now + 86400000 + 3600000 * 4).toISOString()

    const { data: b1, error: e1Err } = await hostB.client.rpc('request_booking', {
      p_charger_id: chargerId,
      p_start_time: s1,
      p_end_time: e1,
      p_idempotency_key: crypto.randomUUID(),
    })
    assert.ifError(e1Err)

    const { data: b2, error: e2Err } = await hostB.client.rpc('request_booking', {
      p_charger_id: chargerId,
      p_start_time: s2,
      p_end_time: e2,
      p_idempotency_key: crypto.randomUUID(),
    })
    assert.ifError(e2Err)

    // Host accepts both adjacent bookings
    const { error: a1Err } = await hostA.client.rpc('respond_to_booking', {
      p_booking_id: b1.id,
      p_expected_version: 1,
      p_decision: 'accept',
    })
    assert.ifError(a1Err)

    const { error: a2Err } = await hostA.client.rpc('respond_to_booking', {
      p_booking_id: b2.id,
      p_expected_version: 1,
      p_decision: 'accept',
    })
    assert.ifError(a2Err)

    // Verify both are accepted
    const { data: acceptedRows, error: checkErr } = await adminClient.from('bookings').select('state').in('id', [b1.id, b2.id])
    assert.ifError(checkErr)
    assert.equal(acceptedRows?.length, 2)
    assert.equal(acceptedRows[0].state, 'accepted')
    assert.equal(acceptedRows[1].state, 'accepted')
  })

  it('10. Location disclosure privacy lifecycle: denied before acceptance, allowed after, instructions absent, revoked after cancellation', async () => {
    const { chargerId } = await createApprovedFixture()
    const now = Date.now()
    const winStart = new Date(now + 86400000).toISOString()
    const winEnd = new Date(now + 86400000 + 3600000 * 8).toISOString()

    const { error: winErr } = await hostA.client.rpc('set_charger_availability', {
      p_charger_id: chargerId,
      p_start_time: winStart,
      p_end_time: winEnd,
    })
    assert.ifError(winErr)

    const s = new Date(now + 86400000 + 3600000 * 2).toISOString()
    const e = new Date(now + 86400000 + 3600000 * 4).toISOString()

    const { data: req, error: reqErr } = await hostB.client.rpc('request_booking', {
      p_charger_id: chargerId,
      p_start_time: s,
      p_end_time: e,
      p_idempotency_key: crypto.randomUUID(),
    })
    assert.ifError(reqErr)
    assert.ok(req?.id)

    // 1. Denied before acceptance (state is 'requested')
    const { data: locBefore, error: locBeforeErr } = await hostB.client.rpc('get_booking_location', {
      p_booking_id: req.id,
    })
    assert.ok(locBeforeErr, 'Location query must fail before acceptance')
    assert.ok(
      locBeforeErr.message.includes('Access denied: exact location is revealed only for confirmed bookings'),
      `Expected unconfirmed error, got: ${locBeforeErr.message}`
    )
    assert.ok(!locBefore)

    // 2. Host accepts booking
    const { data: acceptData, error: acceptErr } = await hostA.client.rpc('respond_to_booking', {
      p_booking_id: req.id,
      p_expected_version: 1,
      p_decision: 'accept',
    })
    assert.ifError(acceptErr)
    assert.equal(acceptData?.success, true)

    // 3. Allowed after acceptance
    const { data: locAfter, error: locAfterErr } = await hostB.client.rpc('get_booking_location', {
      p_booking_id: req.id,
    })
    assert.ifError(locAfterErr)
    assert.ok(locAfter && locAfter.length > 0)
    const locRow = Array.isArray(locAfter) ? locAfter[0] : locAfter
    assert.equal(locRow.exact_address, 'Plaza 45, F-7 Markaz, Islamabad')
    assert.equal(locRow.public_access_instructions, 'Near main entrance')
    // private_access_instructions must be completely absent from returned data
    assert.equal(locRow.private_access_instructions, undefined, 'private_access_instructions must be absent')

    // 4. Driver cancels booking
    const { data: cancelData, error: cancelErr } = await hostB.client.rpc('cancel_booking', {
      p_booking_id: req.id,
      p_expected_version: 2,
    })
    assert.ifError(cancelErr)
    assert.equal(cancelData?.success, true)

    // 5. Revoked after cancellation
    const { data: locRevoked, error: locRevokedErr } = await hostB.client.rpc('get_booking_location', {
      p_booking_id: req.id,
    })
    assert.ok(locRevokedErr, 'Location query must fail after cancellation')
    assert.ok(
      locRevokedErr.message.includes('Access denied: exact location is revealed only for confirmed bookings'),
      `Expected unconfirmed error, got: ${locRevokedErr.message}`
    )
    assert.ok(!locRevoked || locRevoked.length === 0)
  })

  it('11. Active-booking hardware/location edit guards and preserved pricing snapshots', async () => {
    const { chargerId, version } = await createApprovedFixture()
    const now = Date.now()
    const winStart = new Date(now + 86400000).toISOString()
    const winEnd = new Date(now + 86400000 + 3600000 * 8).toISOString()

    const { error: winErr } = await hostA.client.rpc('set_charger_availability', {
      p_charger_id: chargerId,
      p_start_time: winStart,
      p_end_time: winEnd,
    })
    assert.ifError(winErr)

    const s = new Date(now + 86400000 + 3600000 * 2).toISOString()
    const e = new Date(now + 86400000 + 3600000 * 4).toISOString()

    const { data: req, error: reqErr } = await hostB.client.rpc('request_booking', {
      p_charger_id: chargerId,
      p_start_time: s,
      p_end_time: e,
      p_idempotency_key: crypto.randomUUID(),
    })
    assert.ifError(reqErr)

    const { error: accErr } = await hostA.client.rpc('respond_to_booking', {
      p_booking_id: req.id,
      p_expected_version: 1,
      p_decision: 'accept',
    })
    assert.ifError(accErr)

    // Base charger payload matching fixture
    const basePayload = {
      p_charger_id: chargerId,
      p_expected_version: version,
      p_name: 'Phase 3 Fixture Charger',
      p_city: 'Islamabad',
      p_area: 'F-7 Markaz',
      p_exact_lat: 33.721234,
      p_exact_lng: 73.056789,
      p_exact_address: 'Plaza 45, F-7 Markaz, Islamabad',
      p_connector: 'Type 2',
      p_current_type: 'AC',
      p_power_kw: 22.0,
      p_access_type: 'public',
      p_pricing_rate: 65.0,
      p_pricing_unit: 'hour',
    }

    // 1. Guard: Attempting to modify location address while active booking exists must fail
    const { error: addrEditErr } = await hostA.client.rpc('update_charger', {
      ...basePayload,
      p_exact_address: 'Altered Address 99, F-7 Markaz, Islamabad',
    })
    assert.ok(addrEditErr, 'Location edit must fail while active booking exists')
    assert.ok(
      addrEditErr.message.includes('Cannot modify location, connector, power, or access conditions'),
      `Unexpected error: ${addrEditErr.message}`
    )

    // 2. Guard: Attempting to modify connector while active booking exists must fail
    const { error: connEditErr } = await hostA.client.rpc('update_charger', {
      ...basePayload,
      p_connector: 'CCS2',
    })
    assert.ok(connEditErr, 'Hardware connector edit must fail while active booking exists')
    assert.ok(
      connEditErr.message.includes('Cannot modify location, connector, power, or access conditions'),
      `Unexpected error: ${connEditErr.message}`
    )

    // 3. Permitted: Price update while active booking exists is allowed
    const { data: priceUpdData, error: priceEditErr } = await hostA.client.rpc('update_charger', {
      ...basePayload,
      p_pricing_rate: 95.0,
    })
    assert.ifError(priceEditErr, 'Price update on charger must succeed')
    assert.equal(priceUpdData?.success, true)

    // 4. Booking pricing snapshot is strictly preserved at 65.0
    const { data: bookingRow, error: bFetchErr } = await adminClient
      .from('bookings')
      .select('pricing_rate')
      .eq('id', req.id)
      .single()
    assert.ifError(bFetchErr)
    assert.equal(Number(bookingRow.pricing_rate), 65.0, 'Existing booking pricing snapshot must be preserved')
  })

  it('12. Complete and abort through actual RPCs with retained-interval overlap rejection (SQLSTATE 23P01)', async () => {
    const now = Date.now()

    // 1. Premature Completion Scenario through actual RPC
    // Dedicated fixture for premature completion check (< 15 minutes into session)
    const { chargerId: prematureCompChargerId } = await createApprovedFixture()
    const earlyStart = new Date(now - 5 * 60 * 1000).toISOString() // 5m ago (< 15m)
    const earlyEnd = new Date(now + 60 * 60 * 1000).toISOString()
    const { data: earlyCompBooking, error: earlyInsErr } = await adminClient
      .from('bookings')
      .insert({
        charger_id: prematureCompChargerId,
        charger_version: 3,
        driver_id: hostB.userId,
        host_id: hostA.userId,
        idempotency_key: crypto.randomUUID(),
        start_time: earlyStart,
        end_time: earlyEnd,
        state: 'accepted',
        pricing_currency: 'PKR',
        pricing_rate: 65,
        pricing_unit: 'hour',
        expires_at: earlyStart,
      })
      .select()
      .single()
    assert.ifError(earlyInsErr)

    // Check in at 5m
    const { data: earlyCheckIn, error: earlyCiErr } = await hostB.client.rpc('check_in_booking', {
      p_booking_id: earlyCompBooking.id,
      p_expected_version: 1,
    })
    assert.ifError(earlyCiErr)
    assert.equal(earlyCheckIn.state, 'checked_in')

    // Early completion attempt must fail with explicit timing message
    const { error: earlyCompErr } = await hostB.client.rpc('complete_booking', {
      p_booking_id: earlyCompBooking.id,
      p_expected_version: 2,
    })
    assert.ok(earlyCompErr, 'Completion < 15 minutes from start must fail')
    assert.ok(
      earlyCompErr.message.includes('Completion cannot be confirmed within the first 15 minutes of scheduled session.'),
      `Unexpected completion error: ${earlyCompErr.message}`
    )

    // 2. Successful Completion Scenario through actual RPC
    // Dedicated fixture for valid completion (>= 15 minutes into session)
    const { chargerId: compChargerId } = await createApprovedFixture()
    const s1 = new Date(now - 20 * 60 * 1000).toISOString() // 20m ago (>= 15m)
    const e1 = new Date(now + 60 * 60 * 1000).toISOString()
    const { data: b1, error: ins1Err } = await adminClient
      .from('bookings')
      .insert({
        charger_id: compChargerId,
        charger_version: 3,
        driver_id: hostB.userId,
        host_id: hostA.userId,
        idempotency_key: crypto.randomUUID(),
        start_time: s1,
        end_time: e1,
        state: 'accepted',
        pricing_currency: 'PKR',
        pricing_rate: 65,
        pricing_unit: 'hour',
        expires_at: s1,
      })
      .select()
      .single()
    assert.ifError(ins1Err)

    // Check in via actual RPC during valid window [s1, e1)
    const { data: ci1, error: ci1Err } = await hostB.client.rpc('check_in_booking', {
      p_booking_id: b1.id,
      p_expected_version: 1,
    })
    assert.ifError(ci1Err)
    assert.equal(ci1.state, 'checked_in')

    // Complete booking via actual complete_booking RPC (now >= s1 + 15m)
    const { data: comp1, error: comp1Err } = await hostB.client.rpc('complete_booking', {
      p_booking_id: b1.id,
      p_expected_version: 2,
    })
    assert.ifError(comp1Err)
    assert.equal(comp1.state, 'completed')

    // Exclusion guard: Inserting overlapping accepted booking during completed reservation interval must fail with 23P01
    const { error: overlap1Err } = await adminClient.from('bookings').insert({
      charger_id: compChargerId,
      charger_version: 3,
      driver_id: hostB.userId,
      host_id: hostA.userId,
      idempotency_key: crypto.randomUUID(),
      start_time: new Date(now - 10 * 60 * 1000).toISOString(),
      end_time: new Date(now + 30 * 60 * 1000).toISOString(),
      state: 'accepted',
      pricing_currency: 'PKR',
      pricing_rate: 65,
      pricing_unit: 'hour',
      expires_at: s1,
    })
    assert.ok(overlap1Err, 'Overlapping booking during completed retained interval must be rejected')
    assert.equal(overlap1Err.code, '23P01', 'Must fail with PostgreSQL exclusion_violation code 23P01')

    // 3. Abort Booking Scenario through actual abort_booking_after_checkin RPC
    // Dedicated fixture for abort check
    const { chargerId: abortChargerId } = await createApprovedFixture()
    const s2 = new Date(now - 5 * 60 * 1000).toISOString()
    const e2 = new Date(now + 60 * 60 * 1000).toISOString()
    const { data: b2, error: ins2Err } = await adminClient
      .from('bookings')
      .insert({
        charger_id: abortChargerId,
        charger_version: 3,
        driver_id: hostB.userId,
        host_id: hostA.userId,
        idempotency_key: crypto.randomUUID(),
        start_time: s2,
        end_time: e2,
        state: 'accepted',
        pricing_currency: 'PKR',
        pricing_rate: 65,
        pricing_unit: 'hour',
        expires_at: s2,
      })
      .select()
      .single()
    assert.ifError(ins2Err)

    // Check in via actual RPC
    const { data: ci2, error: ci2Err } = await hostB.client.rpc('check_in_booking', {
      p_booking_id: b2.id,
      p_expected_version: 1,
    })
    assert.ifError(ci2Err)
    assert.equal(ci2.state, 'checked_in')

    // Abort booking via actual abort_booking_after_checkin RPC
    const { data: abort2, error: abort2Err } = await hostB.client.rpc('abort_booking_after_checkin', {
      p_booking_id: b2.id,
      p_expected_version: 2,
      p_reason: 'Charger cable connector is damaged',
    })
    assert.ifError(abort2Err)
    assert.equal(abort2.state, 'cancelled_after_checkin')

    // Exclusion guard: Inserting overlapping accepted booking during aborted retained interval must fail with 23P01
    const { error: overlap2Err } = await adminClient.from('bookings').insert({
      charger_id: abortChargerId,
      charger_version: 3,
      driver_id: hostB.userId,
      host_id: hostA.userId,
      idempotency_key: crypto.randomUUID(),
      start_time: new Date(now + 10 * 60 * 1000).toISOString(),
      end_time: new Date(now + 40 * 60 * 1000).toISOString(),
      state: 'accepted',
      pricing_currency: 'PKR',
      pricing_rate: 65,
      pricing_unit: 'hour',
      expires_at: s2,
    })
    assert.ok(overlap2Err, 'Overlapping booking during aborted retained interval must be rejected')
    assert.equal(overlap2Err.code, '23P01', 'Must fail with PostgreSQL exclusion_violation code 23P01')
  })

  it('13. Real Concurrency: Parallel Acceptance of Overlapping Requests', async () => {
    const { chargerId } = await createApprovedFixture()
    const now = Date.now()
    const winStart = new Date(now + 86400000).toISOString()
    const winEnd = new Date(now + 86400000 + 3600000 * 8).toISOString()

    const { error: winErr } = await hostA.client.rpc('set_charger_availability', {
      p_charger_id: chargerId,
      p_start_time: winStart,
      p_end_time: winEnd,
    })
    assert.ifError(winErr)

    const s1 = new Date(now + 86400000 + 3600000 * 2).toISOString()
    const e1 = new Date(now + 86400000 + 3600000 * 4).toISOString()
    const s2 = new Date(now + 86400000 + 3600000 * 3).toISOString()
    const e2 = new Date(now + 86400000 + 3600000 * 5).toISOString()

    const { data: r1, error: r1Err } = await hostB.client.rpc('request_booking', {
      p_charger_id: chargerId,
      p_start_time: s1,
      p_end_time: e1,
      p_idempotency_key: crypto.randomUUID(),
    })
    assert.ifError(r1Err)

    const { data: r2, error: r2Err } = await hostB.client.rpc('request_booking', {
      p_charger_id: chargerId,
      p_start_time: s2,
      p_end_time: e2,
      p_idempotency_key: crypto.randomUUID(),
    })
    assert.ifError(r2Err)

    // Execute concurrent parallel acceptance
    const [res1, res2] = await Promise.allSettled([
      hostA.client.rpc('respond_to_booking', { p_booking_id: r1.id, p_expected_version: 1, p_decision: 'accept' }),
      hostA.client.rpc('respond_to_booking', { p_booking_id: r2.id, p_expected_version: 1, p_decision: 'accept' }),
    ])

    // Inspect race responses: both must fulfill and neither may produce a deadlock (PostgreSQL 40P01)
    assert.equal(res1.status, 'fulfilled')
    assert.equal(res2.status, 'fulfilled')

    const accept1Err = res1.value.error
    const accept2Err = res2.value.error
    assert.ok(accept1Err?.code !== '40P01' && !accept1Err?.message?.includes('deadlock'), 'PostgreSQL deadlock 40P01 detected on request 1')
    assert.ok(accept2Err?.code !== '40P01' && !accept2Err?.message?.includes('deadlock'), 'PostgreSQL deadlock 40P01 detected on request 2')

    const s1Success = res1.value.data?.success === true
    const s2Success = res2.value.data?.success === true
    assert.notEqual(s1Success, s2Success, 'Exactly one concurrent overlapping acceptance must succeed')

    // Inspect winning and losing responses
    const winner = s1Success ? res1.value : res2.value
    const loser = s1Success ? res2.value : res1.value

    assert.ifError(winner.error)
    assert.equal(winner.data?.state, 'accepted')

    // Losing request must fail closed with an expected business error (OCC version mismatch or auto-declined/no longer pending)
    assert.ok(loser.error || loser.data?.success === false, 'Losing response must fail')
    if (loser.error) {
      assert.ok(
        loser.error.message.includes('no longer pending host response') ||
        loser.error.message.includes('Version mismatch'),
        `Unexpected error message on losing acceptance: ${loser.error.message}`
      )
    }

    // Confirm database final state: 1 accepted, 1 declined
    const { data: finalRows, error: fErr } = await adminClient.from('bookings').select('state').in('id', [r1.id, r2.id])
    assert.ifError(fErr)
    const states = finalRows?.map((r) => r.state).sort()
    assert.deepEqual(states, ['accepted', 'declined'])
  })

  it('14. Real Concurrency: Acceptance vs. Cancellation', async () => {
    const { chargerId } = await createApprovedFixture()
    const now = Date.now()
    const winStart = new Date(now + 86400000).toISOString()
    const winEnd = new Date(now + 86400000 + 3600000 * 8).toISOString()

    const { error: winErr } = await hostA.client.rpc('set_charger_availability', {
      p_charger_id: chargerId,
      p_start_time: winStart,
      p_end_time: winEnd,
    })
    assert.ifError(winErr)

    // Scheduled 27 hours in advance (> 2h deadline, so cancellation is strictly standard, never late)
    const s = new Date(now + 86400000 + 3600000 * 3).toISOString()
    const e = new Date(now + 86400000 + 3600000 * 5).toISOString()

    const { data: req, error: reqErr } = await hostB.client.rpc('request_booking', {
      p_charger_id: chargerId,
      p_start_time: s,
      p_end_time: e,
      p_idempotency_key: crypto.randomUUID(),
    })
    assert.ifError(reqErr)

    // Parallel race: Host accepts while Driver cancels
    const [resAccept, resCancel] = await Promise.allSettled([
      hostA.client.rpc('respond_to_booking', { p_booking_id: req.id, p_expected_version: 1, p_decision: 'accept' }),
      hostB.client.rpc('cancel_booking', { p_booking_id: req.id, p_expected_version: 1 }),
    ])

    assert.equal(resAccept.status, 'fulfilled')
    assert.equal(resCancel.status, 'fulfilled')

    const acceptErr = resAccept.value.error
    const cancelErr = resCancel.value.error
    assert.ok(acceptErr?.code !== '40P01' && !acceptErr?.message?.includes('deadlock'), 'Deadlock detected on acceptance')
    assert.ok(cancelErr?.code !== '40P01' && !cancelErr?.message?.includes('deadlock'), 'Deadlock detected on cancellation')

    // Verify permitted business outcomes:
    // Outcome A: Acceptance commits first -> resAccept succeeds; resCancel fails OCC version mismatch (version bumped to 2).
    // Outcome B: Cancellation commits first -> resCancel succeeds as standard cancellation; resAccept fails OCC version mismatch or state check.
    if (resAccept.value.data?.success === true) {
      assert.ifError(acceptErr)
      assert.equal(resAccept.value.data?.state, 'accepted')
      assert.ok(cancelErr, 'Cancellation must fail after acceptance when expected_version is stale')
      assert.ok(
        cancelErr.message.includes('Version mismatch'),
        `Unexpected cancellation error after acceptance: ${cancelErr.message}`
      )
    } else {
      // Cancellation won first
      assert.ifError(cancelErr)
      assert.equal(resCancel.value.data?.state, 'cancelled_by_driver')
      assert.ok(acceptErr, 'Acceptance must fail if cancellation won first')
      assert.ok(
        acceptErr.message.includes('Version mismatch') ||
        acceptErr.message.includes('no longer pending host response'),
        `Unexpected acceptance error after cancellation: ${acceptErr.message}`
      )
    }

    // Database state must be cleanly serialized to either 'accepted' or 'cancelled_by_driver'
    const { data: bFinal, error: bErr } = await adminClient.from('bookings').select('state').eq('id', req.id).single()
    assert.ifError(bErr)
    assert.ok(
      bFinal.state === 'accepted' || bFinal.state === 'cancelled_by_driver',
      `State must serialize to accepted or cancelled_by_driver (got: ${bFinal.state})`
    )
  })

  it('15. Real Concurrency: Acceptance vs. Availability Removal', async () => {
    const { chargerId } = await createApprovedFixture()
    const now = Date.now()
    const winStart = new Date(now + 86400000 * 3).toISOString()
    const winEnd = new Date(now + 86400000 * 3 + 3600000 * 6).toISOString()

    const { data: winRes, error: winErr } = await hostA.client.rpc('set_charger_availability', {
      p_charger_id: chargerId,
      p_start_time: winStart,
      p_end_time: winEnd,
    })
    assert.ifError(winErr)

    const s = new Date(now + 86400000 * 3 + 3600000 * 1).toISOString()
    const e = new Date(now + 86400000 * 3 + 3600000 * 3).toISOString()

    const { data: req, error: reqErr } = await hostB.client.rpc('request_booking', {
      p_charger_id: chargerId,
      p_start_time: s,
      p_end_time: e,
      p_idempotency_key: crypto.randomUUID(),
    })
    assert.ifError(reqErr)

    // Parallel race: Host accepts booking while removing availability window
    const [acceptRes, removeRes] = await Promise.allSettled([
      hostA.client.rpc('respond_to_booking', { p_booking_id: req.id, p_expected_version: 1, p_decision: 'accept' }),
      hostA.client.rpc('remove_charger_availability', { p_window_id: winRes.id }),
    ])

    assert.equal(acceptRes.status, 'fulfilled')
    assert.equal(removeRes.status, 'fulfilled')

    const aErr = acceptRes.value.error
    const rErr = removeRes.value.error
    assert.ok(aErr?.code !== '40P01' && !aErr?.message?.includes('deadlock'), 'Deadlock detected on acceptance')
    assert.ok(rErr?.code !== '40P01' && !rErr?.message?.includes('deadlock'), 'Deadlock detected on availability removal')

    // Inspect business outcome:
    // If acceptance won first: acceptRes succeeds; removeRes fails with active reservation guard.
    // If removal won first: removeRes succeeds; acceptRes fails coverage check.
    if (acceptRes.value.data?.success === true) {
      assert.ifError(aErr)
      assert.ok(rErr, 'Availability removal must fail when booking was accepted first')
      assert.ok(
        rErr.message.includes('Cannot remove availability window covering confirmed active or retained reservations'),
        `Unexpected removal error: ${rErr.message}`
      )
    } else {
      assert.ifError(rErr)
      assert.ok(aErr, 'Booking acceptance must fail when availability was removed first')
      assert.ok(
        aErr.message.includes('Availability window for this timeslot was modified or removed'),
        `Unexpected acceptance error: ${aErr.message}`
      )
    }

    const { data: bFinal, error: bfErr } = await adminClient.from('bookings').select('state').eq('id', req.id).single()
    assert.ifError(bfErr)
    const { data: wFinal, error: wfErr } = await adminClient.from('charger_availability_windows').select('id').eq('id', winRes.id).maybeSingle()
    assert.ifError(wfErr)

    if (bFinal.state === 'accepted') {
      assert.ok(wFinal, 'Availability window must NOT be removed when booking was accepted first')
    } else {
      assert.ok(!wFinal || bFinal.state === 'requested', 'If window was removed first, booking acceptance must fail')
    }
  })

  it('16. Real Concurrency: Acceptance vs. Listing Withdrawal', async () => {
    const { chargerId, version } = await createApprovedFixture()
    const now = Date.now()
    const winStart = new Date(now + 86400000 * 4).toISOString()
    const winEnd = new Date(now + 86400000 * 4 + 3600000 * 6).toISOString()

    const { error: winErr } = await hostA.client.rpc('set_charger_availability', {
      p_charger_id: chargerId,
      p_start_time: winStart,
      p_end_time: winEnd,
    })
    assert.ifError(winErr)

    const s = new Date(now + 86400000 * 4 + 3600000 * 1).toISOString()
    const e = new Date(now + 86400000 * 4 + 3600000 * 3).toISOString()

    const { data: req, error: reqErr } = await hostB.client.rpc('request_booking', {
      p_charger_id: chargerId,
      p_start_time: s,
      p_end_time: e,
      p_idempotency_key: crypto.randomUUID(),
    })
    assert.ifError(reqErr)

    // Parallel race: Host accepts booking while withdrawing listing
    const [acceptRes, withdrawRes] = await Promise.allSettled([
      hostA.client.rpc('respond_to_booking', { p_booking_id: req.id, p_expected_version: 1, p_decision: 'accept' }),
      hostA.client.rpc('withdraw_charger', { p_charger_id: chargerId, p_expected_version: version }),
    ])

    assert.equal(acceptRes.status, 'fulfilled')
    assert.equal(withdrawRes.status, 'fulfilled')

    const aErr = acceptRes.value.error
    const wErr = withdrawRes.value.error
    assert.ok(aErr?.code !== '40P01' && !aErr?.message?.includes('deadlock'), 'Deadlock detected on acceptance')
    assert.ok(wErr?.code !== '40P01' && !wErr?.message?.includes('deadlock'), 'Deadlock detected on withdrawal')

    // Inspect business outcome:
    // If acceptance won first: acceptRes succeeds; withdrawRes fails with active reservation guard.
    // If withdrawal won first: withdrawRes succeeds; acceptRes fails listing approval revalidation.
    if (acceptRes.value.data?.success === true) {
      assert.ifError(aErr)
      assert.ok(wErr, 'Listing withdrawal must fail when booking was accepted first')
      assert.ok(
        wErr.message.includes('Cannot withdraw listing while active or future accepted bookings exist'),
        `Unexpected withdrawal error: ${wErr.message}`
      )
    } else {
      assert.ifError(wErr)
      assert.ok(aErr, 'Booking acceptance must fail when listing was withdrawn first')
      // Withdrawal auto-declines pending requests and increments booking version under the charger lock,
      // so unblocked acceptance encounters booking OCC version mismatch or state != 'requested' check
      assert.ok(
        aErr.message.includes('Version mismatch') ||
        aErr.message.includes('no longer pending host response'),
        `Unexpected acceptance error: ${aErr.message}`
      )
    }

    const { data: cFinal, error: cfErr } = await adminClient.from('chargers').select('state').eq('id', chargerId).single()
    assert.ifError(cfErr)
    const { data: bFinal, error: bfErr } = await adminClient.from('bookings').select('state, cancellation_reason').eq('id', req.id).single()
    assert.ifError(bfErr)

    if (bFinal.state === 'accepted') {
      assert.notEqual(cFinal.state, 'withdrawn', 'Withdrawal must fail if booking was accepted first')
      assert.equal(cFinal.state, 'approved', 'Charger must remain approved')
    } else if (cFinal.state === 'withdrawn') {
      assert.equal(bFinal.state, 'declined', 'Booking must be auto-declined by listing withdrawal')
      assert.equal(bFinal.cancellation_reason, 'Listing withdrawn by host', 'Cancellation reason must record listing withdrawal')
    }
  })

  it('17. Location disclosure deadline and audit preservation against deletion', async () => {
    const { chargerId } = await createApprovedFixture()
    const now = Date.now()
    const pastStart = new Date(now - 3600000 * 6).toISOString()
    const pastEnd = new Date(now - 3600000 * 3).toISOString() // Ended 3h ago (past 2h deadline)

    // Insert booking that ended 3 hours ago
    const { data: expiredLocBooking, error: insExpErr } = await adminClient
      .from('bookings')
      .insert({
        charger_id: chargerId,
        charger_version: 3,
        driver_id: hostB.userId,
        host_id: hostA.userId,
        idempotency_key: crypto.randomUUID(),
        start_time: pastStart,
        end_time: pastEnd,
        state: 'accepted',
        pricing_currency: 'PKR',
        pricing_rate: 65,
        pricing_unit: 'hour',
        expires_at: pastStart,
      })
      .select()
      .single()
    assert.ifError(insExpErr)

    // Location access past 2 hours after scheduled end must fail
    const { data: locData, error: locErr } = await hostB.client.rpc('get_booking_location', {
      p_booking_id: expiredLocBooking.id,
    })
    assert.ok(locErr?.message.includes('Access expired'), 'Location access past end_time + 2h must be expired')
    assert.ok(!locData)

    // Historical audit: establish a draft listing with historical booking references
    // 1. Create a draft charger
    const { data: draftId, error: draftErr } = await hostA.client.rpc('create_charger_draft', {
      p_name: 'Historical Draft Charger',
      p_city: 'Islamabad',
      p_area: 'F-10 Markaz',
      p_exact_lat: 33.699999,
      p_exact_lng: 73.011111,
      p_exact_address: 'Sector F-10, Islamabad',
      p_connector: 'Type 2',
      p_current_type: 'AC',
      p_power_kw: 22.0,
      p_access_type: 'public',
      p_pricing_rate: 55.0,
      p_pricing_unit: 'hour',
    })
    assert.ifError(draftErr)
    assert.ok(draftId, 'Setup: draft charger creation must succeed')
    createdChargerIds.push(draftId)

    // 2. Attach a historical booking reference to this draft charger
    const { data: histBooking, error: histErr } = await adminClient
      .from('bookings')
      .insert({
        charger_id: draftId,
        charger_version: 1,
        driver_id: hostB.userId,
        host_id: hostA.userId,
        idempotency_key: crypto.randomUUID(),
        start_time: pastStart,
        end_time: pastEnd,
        state: 'completed',
        pricing_currency: 'PKR',
        pricing_rate: 55,
        pricing_unit: 'hour',
        expires_at: pastStart,
        completed_at: pastEnd,
      })
      .select()
      .single()
    assert.ifError(histErr, 'Setup: inserting historical booking reference must succeed')
    assert.ok(histBooking?.id)

    // 3. Confirm listing is in draft state before calling delete_charger_draft
    const { data: draftRow, error: cRowErr } = await adminClient
      .from('chargers')
      .select('state, version')
      .eq('id', draftId)
      .single()
    assert.ifError(cRowErr)
    assert.equal(draftRow.state, 'draft', 'Target listing must be in draft state')

    // 4. Exercise history-deletion guard (must NOT fail on state check, but on historical bookings guard)
    const { error: delErr } = await hostA.client.rpc('delete_charger_draft', {
      p_charger_id: draftId,
      p_expected_version: draftRow.version,
    })
    assert.ok(delErr, 'delete_charger_draft must fail due to historical booking records')
    assert.ok(
      delErr.message.includes('Cannot delete charger: historical booking records reference this listing.'),
      `Expected 'historical booking records' guard error, got: ${delErr.message}`
    )
  })
})
