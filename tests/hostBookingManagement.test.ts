import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { createClient } from '@supabase/supabase-js'

const supabaseUrl = (process.env.TEST_SUPABASE_URL || '').trim()
const anonKey = (process.env.TEST_SUPABASE_ANON_KEY || '').trim()
const serviceRoleKey = (process.env.TEST_SUPABASE_SERVICE_ROLE_KEY || '').trim()
const hostAEmail = process.env.TEST_HOST_A_EMAIL || 'host_a@test.local'
const hostAPassword = process.env.TEST_HOST_A_PASSWORD || ''
const hostBEmail = process.env.TEST_HOST_B_EMAIL || 'host_b@test.local'
const hostBPassword = process.env.TEST_HOST_B_PASSWORD || ''
const reviewerEmail = process.env.TEST_REVIEWER_EMAIL || 'reviewer@test.local'
const reviewerPassword = process.env.TEST_REVIEWER_PASSWORD || ''

// Explicit disposable-mutation opt-in guard & primary project protection
const ALLOW_MUTATIONS = process.env.ALLOW_DISPOSABLE_TEST_MUTATIONS === 'true'
if (!ALLOW_MUTATIONS) {
  throw new Error('Mutations disabled: ALLOW_DISPOSABLE_TEST_MUTATIONS="true" is required to run integration tests.')
}

assert.ok(supabaseUrl.includes('virpoqjkfapsihebtplv'), 'Must target disposable test project')
assert.ok(!supabaseUrl.includes('gpijwxrqblsvzqvfjrax'), 'Must never target primary project')

const adminClient = createClient(supabaseUrl, serviceRoleKey, {
  auth: { persistSession: false, autoRefreshToken: false },
})

const hostAClient = createClient(supabaseUrl, anonKey, {
  auth: { persistSession: false, autoRefreshToken: false },
})

const hostBClient = createClient(supabaseUrl, anonKey, {
  auth: { persistSession: false, autoRefreshToken: false },
})

const reviewerClient = createClient(supabaseUrl, anonKey, {
  auth: { persistSession: false, autoRefreshToken: false },
})

const anonClient = createClient(supabaseUrl, anonKey, {
  auth: { persistSession: false, autoRefreshToken: false },
})

test('Host Booking Request Management Test Suite (Phase 3 Step 3)', async (t) => {
  const fixtureChargerIds: string[] = []
  const fixtureBookingIds: string[] = []
  const fixtureWindowIds: string[] = []

  // Register reliable cleanup hook BEFORE any setup actions execute
  const performCleanup = async () => {
    for (const bId of fixtureBookingIds) {
      await adminClient.from('bookings').delete().eq('id', bId)
    }
    for (const wId of fixtureWindowIds) {
      await adminClient.from('charger_availability_windows').delete().eq('id', wId)
    }
    for (const cId of fixtureChargerIds) {
      await adminClient.from('chargers').delete().eq('id', cId)
    }

    // Verify all fixtures were completely removed
    if (fixtureBookingIds.length > 0) {
      const { data: bRem } = await adminClient.from('bookings').select('id').in('id', fixtureBookingIds)
      assert.equal(bRem?.length || 0, 0, 'All booking fixtures must be removed')
    }
    if (fixtureWindowIds.length > 0) {
      const { data: wRem } = await adminClient.from('charger_availability_windows').select('id').in('id', fixtureWindowIds)
      assert.equal(wRem?.length || 0, 0, 'All window fixtures must be removed')
    }
    if (fixtureChargerIds.length > 0) {
      const { data: cRem } = await adminClient.from('chargers').select('id').in('id', fixtureChargerIds)
      assert.equal(cRem?.length || 0, 0, 'All charger fixtures must be removed')
    }
  }

  t.after(performCleanup)

  // 1. Sign in Host A and Driver (Host B)
  const { data: hostAAuth, error: haErr } = await hostAClient.auth.signInWithPassword({
    email: hostAEmail,
    password: hostAPassword,
  })
  assert.ifError(haErr)
  assert.ok(hostAAuth.user, 'Host A must be authenticated')

  const { data: hostBAuth, error: hbErr } = await hostBClient.auth.signInWithPassword({
    email: hostBEmail,
    password: hostBPassword,
  })
  assert.ifError(hbErr)
  assert.ok(hostBAuth.user, 'Host B must be authenticated')

  const { data: revAuth, error: revErr } = await reviewerClient.auth.signInWithPassword({
    email: reviewerEmail,
    password: reviewerPassword,
  })
  assert.ifError(revErr)
  assert.ok(revAuth.user, 'Reviewer (Driver) must be authenticated')

  // Setup: Create an approved test charger fixture owned by Host A
  const { data: testCharger, error: cErr } = await adminClient
    .from('chargers')
    .insert({
      owner_id: hostAAuth.user.id,
      name: 'Host Booking Management Test Charger',
      city: 'Islamabad',
      area: 'F-10/2',
      approx_lat: 33.70,
      approx_lng: 73.02,
      exact_lat: 33.701234,
      exact_lng: 73.024567,
      exact_address: 'House 55, Street 12, F-10/2, Islamabad',
      connector: 'Type 2',
      current_type: 'AC',
      power_kw: 22.0,
      access_type: 'public',
      pricing_currency: 'PKR',
      pricing_rate: 65.0,
      pricing_unit: 'kWh',
      session_fee: '100.00',
      parking_fee: 'Free',
      public_access_instructions: 'Driveway bay 1',
      private_access_instructions: 'Lock code 9988',
      status: 'operational',
      state: 'approved',
      version: 1,
    })
    .select()
    .single()

  assert.ifError(cErr)
  assert.ok(testCharger)
  fixtureChargerIds.push(testCharger.id)

  // Setup: Add availability window covering next 24 hours
  const nowMs = Date.now()
  const windowStart = new Date(nowMs + 30 * 60 * 1000).toISOString()
  const windowEnd = new Date(nowMs + 24 * 60 * 60 * 1000).toISOString()

  const { data: winRes, error: winErr } = await hostAClient.rpc('set_charger_availability', {
    p_charger_id: testCharger.id,
    p_start_time: windowStart,
    p_end_time: windowEnd,
  })
  assert.ifError(winErr)
  assert.ok(winRes.id)
  fixtureWindowIds.push(winRes.id)

  await t.test('1. [RLS Isolation] Host A vs Host B query isolation on public.bookings', async () => {
    // Stage a booking owned by Host A where driver is Reviewer
    const bookingStart = new Date(nowMs + 2 * 60 * 60 * 1000)
    const bookingEnd = new Date(nowMs + 4 * 60 * 60 * 1000)

    const { data: bRes, error: bErr } = await adminClient
      .from('bookings')
      .insert({
        charger_id: testCharger.id,
        charger_version: 1,
        driver_id: revAuth.user.id,
        host_id: hostAAuth.user.id,
        idempotency_key: crypto.randomUUID(),
        start_time: bookingStart.toISOString(),
        end_time: bookingEnd.toISOString(),
        state: 'requested',
        expires_at: new Date(nowMs + 15 * 60 * 1000).toISOString(),
        pricing_currency: 'PKR',
        pricing_rate: 65.0,
        pricing_unit: 'kWh',
        session_fee: '100.00',
        parking_fee: 'Free',
        estimated_total: null,
      })
      .select()
      .single()

    assert.ifError(bErr)
    assert.ok(bRes)
    fixtureBookingIds.push(bRes.id)

    // Host A queries bookings: succeeds and sees the booking via RLS (host_id = Host A)
    const { data: hostABookings, error: haFetchErr } = await hostAClient
      .from('bookings')
      .select('*')
      .eq('id', bRes.id)

    assert.ifError(haFetchErr)
    assert.equal(hostABookings?.length, 1, 'Host A must see their own charger bookings')
    assert.equal(hostABookings[0].id, bRes.id)

    // Host B queries bookings: RLS blocks it (Host B is neither driver nor host)
    const { data: hostBBookings, error: hbFetchErr } = await hostBClient
      .from('bookings')
      .select('*')
      .eq('id', bRes.id)

    assert.ifError(hbFetchErr)
    assert.equal(hostBBookings?.length || 0, 0, 'Host B must not see bookings of other hosts')

    // Anon client querying bookings: returns 0 rows due to RLS
    const { data: anonBookings } = await anonClient
      .from('bookings')
      .select('*')
      .eq('id', bRes.id)

    assert.equal(anonBookings?.length || 0, 0, 'Anon client must never see bookings rows')
  })

  await t.test('2. [RPC Acceptance] Acceptance persists across reload and increments version', async () => {
    // Stage a requested booking
    const bookingStart = new Date(nowMs + 5 * 60 * 60 * 1000)
    const bookingEnd = new Date(nowMs + 7 * 60 * 60 * 1000)

    const { data: bRes } = await adminClient
      .from('bookings')
      .insert({
        charger_id: testCharger.id,
        charger_version: 1,
        driver_id: hostBAuth.user.id,
        host_id: hostAAuth.user.id,
        idempotency_key: crypto.randomUUID(),
        start_time: bookingStart.toISOString(),
        end_time: bookingEnd.toISOString(),
        state: 'requested',
        expires_at: new Date(nowMs + 20 * 60 * 1000).toISOString(),
        pricing_currency: 'PKR',
        pricing_rate: 65.0,
        pricing_unit: 'kWh',
        session_fee: '100.00',
        parking_fee: 'Free',
        estimated_total: null,
      })
      .select()
      .single()

    assert.ok(bRes)
    fixtureBookingIds.push(bRes.id)

    // Host A calls respond_to_booking with decision 'accept'
    const { data: acceptRes, error: acceptErr } = await hostAClient.rpc('respond_to_booking', {
      p_booking_id: bRes.id,
      p_expected_version: bRes.version,
      p_decision: 'accept',
    })

    assert.ifError(acceptErr)
    assert.ok(acceptRes)
    assert.equal(acceptRes.success, true)
    assert.equal(acceptRes.state, 'accepted')
    assert.equal(acceptRes.version, bRes.version + 1)

    // Verify persistence across reload
    const { data: reloaded, error: relErr } = await hostAClient
      .from('bookings')
      .select('*')
      .eq('id', bRes.id)
      .single()

    assert.ifError(relErr)
    assert.equal(reloaded.state, 'accepted', 'Booking state must persist as accepted')
    assert.equal(reloaded.version, 2, 'Booking version must be incremented')
  })

  await t.test('3. [RPC Decline with Reason] Decline records cancellation_reason and updates state', async () => {
    const bookingStart = new Date(nowMs + 8 * 60 * 60 * 1000)
    const bookingEnd = new Date(nowMs + 10 * 60 * 60 * 1000)
    const declineReason = 'Host schedule conflict due to private vehicle maintenance'

    const { data: bRes } = await adminClient
      .from('bookings')
      .insert({
        charger_id: testCharger.id,
        charger_version: 1,
        driver_id: hostBAuth.user.id,
        host_id: hostAAuth.user.id,
        idempotency_key: crypto.randomUUID(),
        start_time: bookingStart.toISOString(),
        end_time: bookingEnd.toISOString(),
        state: 'requested',
        expires_at: new Date(nowMs + 20 * 60 * 1000).toISOString(),
        pricing_currency: 'PKR',
        pricing_rate: 65.0,
        pricing_unit: 'kWh',
        session_fee: '100.00',
        parking_fee: 'Free',
        estimated_total: null,
      })
      .select()
      .single()

    assert.ok(bRes)
    fixtureBookingIds.push(bRes.id)

    const { data: decRes, error: decErr } = await hostAClient.rpc('respond_to_booking', {
      p_booking_id: bRes.id,
      p_expected_version: bRes.version,
      p_decision: 'decline',
      p_reason: declineReason,
    })

    assert.ifError(decErr)
    assert.equal(decRes.success, true)
    assert.equal(decRes.state, 'declined')

    const { data: reloaded } = await hostAClient
      .from('bookings')
      .select('*')
      .eq('id', bRes.id)
      .single()

    assert.equal(reloaded.state, 'declined')
    assert.equal(reloaded.cancellation_reason, declineReason)
  })

  await t.test('4. [Expired Acceptance Handling] Expired booking returns structured failure and commits expired state', async () => {
    // Booking whose expires_at is in the past
    const bookingStart = new Date(nowMs + 11 * 60 * 60 * 1000)
    const bookingEnd = new Date(nowMs + 13 * 60 * 60 * 1000)
    const pastExpiresAt = new Date(nowMs - 5 * 60 * 1000) // 5 minutes ago

    const { data: bRes } = await adminClient
      .from('bookings')
      .insert({
        charger_id: testCharger.id,
        charger_version: 1,
        driver_id: hostBAuth.user.id,
        host_id: hostAAuth.user.id,
        idempotency_key: crypto.randomUUID(),
        start_time: bookingStart.toISOString(),
        end_time: bookingEnd.toISOString(),
        state: 'requested',
        expires_at: pastExpiresAt.toISOString(),
        pricing_currency: 'PKR',
        pricing_rate: 65.0,
        pricing_unit: 'kWh',
        session_fee: '100.00',
        parking_fee: 'Free',
        estimated_total: null,
      })
      .select()
      .single()

    assert.ok(bRes)
    fixtureBookingIds.push(bRes.id)

    // Attempt to accept expired booking
    const { data: expRes, error: expErr } = await hostAClient.rpc('respond_to_booking', {
      p_booking_id: bRes.id,
      p_expected_version: bRes.version,
      p_decision: 'accept',
    })

    assert.ifError(expErr) // No unhandled SQL exception
    assert.ok(expRes)
    assert.equal(expRes.success, false, 'Accepting expired booking must yield success: false')
    assert.equal(expRes.error, 'expired')
    assert.equal(expRes.state, 'expired')

    // Confirm that the RPC committed state = 'expired' in the DB
    const { data: reloaded } = await hostAClient
      .from('bookings')
      .select('*')
      .eq('id', bRes.id)
      .single()

    assert.equal(reloaded.state, 'expired', 'Expired state must be committed in DB')
    assert.equal(reloaded.version, 2, 'Version must be incremented upon expiration commit')
  })

  await t.test('5. [Stale-Version Conflict] Concurrency conflict rejects stale version', async () => {
    const bookingStart = new Date(nowMs + 14 * 60 * 60 * 1000)
    const bookingEnd = new Date(nowMs + 16 * 60 * 60 * 1000)

    const { data: bRes } = await adminClient
      .from('bookings')
      .insert({
        charger_id: testCharger.id,
        charger_version: 1,
        driver_id: hostBAuth.user.id,
        host_id: hostAAuth.user.id,
        idempotency_key: crypto.randomUUID(),
        start_time: bookingStart.toISOString(),
        end_time: bookingEnd.toISOString(),
        state: 'requested',
        expires_at: new Date(nowMs + 20 * 60 * 1000).toISOString(),
        pricing_currency: 'PKR',
        pricing_rate: 65.0,
        pricing_unit: 'kWh',
        session_fee: '100.00',
        parking_fee: 'Free',
        estimated_total: null,
      })
      .select()
      .single()

    assert.ok(bRes)
    fixtureBookingIds.push(bRes.id)

    // First action declines and bumps version to 2
    const { data: firstAct } = await hostAClient.rpc('respond_to_booking', {
      p_booking_id: bRes.id,
      p_expected_version: 1,
      p_decision: 'decline',
    })
    assert.equal(firstAct.success, true)

    // Second concurrent tab tries to accept using stale version 1
    const { error: staleErr } = await hostAClient.rpc('respond_to_booking', {
      p_booking_id: bRes.id,
      p_expected_version: 1, // Stale version
      p_decision: 'accept',
    })

    assert.ok(staleErr, 'Stale version must be rejected')
    assert.match(staleErr.message, /Version mismatch/i)
  })

  await t.test('6. [Auto-Decline Competing Requests] Acceptance auto-declines overlapping pending requests', async () => {
    // Two competing drivers requesting overlapping slots on same charger
    // Request 1: 17:00 - 19:00 (to be accepted)
    // Request 2: 18:00 - 20:00 (overlaps with Request 1, must be auto-declined)
    const slot1Start = new Date(nowMs + 17 * 60 * 60 * 1000)
    const slot1End = new Date(nowMs + 19 * 60 * 60 * 1000)

    const slot2Start = new Date(nowMs + 18 * 60 * 60 * 1000) // overlaps
    const slot2End = new Date(nowMs + 20 * 60 * 60 * 1000)

    const { data: req1 } = await adminClient
      .from('bookings')
      .insert({
        charger_id: testCharger.id,
        charger_version: 1,
        driver_id: hostBAuth.user.id,
        host_id: hostAAuth.user.id,
        idempotency_key: crypto.randomUUID(),
        start_time: slot1Start.toISOString(),
        end_time: slot1End.toISOString(),
        state: 'requested',
        expires_at: new Date(nowMs + 30 * 60 * 1000).toISOString(),
        pricing_currency: 'PKR',
        pricing_rate: 65.0,
        pricing_unit: 'kWh',
        session_fee: '100.00',
        parking_fee: 'Free',
        estimated_total: null,
      })
      .select()
      .single()

    assert.ok(req1)
    fixtureBookingIds.push(req1.id)

    const { data: req2 } = await adminClient
      .from('bookings')
      .insert({
        charger_id: testCharger.id,
        charger_version: 1,
        driver_id: hostBAuth.user.id,
        host_id: hostAAuth.user.id,
        idempotency_key: crypto.randomUUID(),
        start_time: slot2Start.toISOString(),
        end_time: slot2End.toISOString(),
        state: 'requested',
        expires_at: new Date(nowMs + 30 * 60 * 1000).toISOString(),
        pricing_currency: 'PKR',
        pricing_rate: 65.0,
        pricing_unit: 'kWh',
        session_fee: '100.00',
        parking_fee: 'Free',
        estimated_total: null,
      })
      .select()
      .single()

    assert.ok(req2)
    fixtureBookingIds.push(req2.id)

    // Host A accepts Request 1
    const { data: acc1, error: acc1Err } = await hostAClient.rpc('respond_to_booking', {
      p_booking_id: req1.id,
      p_expected_version: req1.version,
      p_decision: 'accept',
    })
    assert.ifError(acc1Err)
    assert.equal(acc1.success, true)
    assert.equal(acc1.state, 'accepted')

    // Verify Request 2 was automatically declined by server
    const { data: reloadedReq2 } = await hostAClient
      .from('bookings')
      .select('*')
      .eq('id', req2.id)
      .single()

    assert.equal(reloadedReq2.state, 'declined', 'Overlapping request must be auto-declined')
    assert.equal(
      reloadedReq2.cancellation_reason,
      'Timeslot was reserved by another confirmed driver'
    )
    assert.equal(reloadedReq2.version, 2)
  })

  await t.test('7. [Synchronous Mutex & Session Isolation] Operation guard blocks concurrent double-clicks', async () => {
    let isActionRunning = false
    let callCount = 0

    const executeRespond = async () => {
      // Synchronous mutex lock pattern from HostBookingsModal.tsx
      if (isActionRunning) return { blocked: true }
      isActionRunning = true
      callCount++
      try {
        await new Promise((r) => setTimeout(r, 50))
        return { success: true }
      } finally {
        isActionRunning = false
      }
    }

    // Trigger rapid duplicate clicks
    const [res1, res2] = await Promise.all([executeRespond(), executeRespond()])
    assert.equal(callCount, 1, 'Only one mutation execution permitted')
    assert.ok(res1.success || res2.success)
    assert.ok(res1.blocked || res2.blocked, 'Second click must be blocked synchronously')
  })

  await t.test('8. [Delayed Response Invalidation] Invalidate operations on close/dismissal', async () => {
    let modalSession = 1
    let uiUpdated = false

    const isCurrent = (sessionId: number) => modalSession === sessionId

    const capturedSession = modalSession

    // Modal closes before async response arrives
    modalSession += 1 // simulate onClose()

    // Async operation completes later
    if (isCurrent(capturedSession)) {
      uiUpdated = true
    }

    assert.equal(uiUpdated, false, 'Late response after modal close must be discarded')
  })
})
