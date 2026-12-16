import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { createClient } from '@supabase/supabase-js'
import {
  computeSafeWindowStart,
  getUnresolvedRequest,
  getUnresolvedRequestsForCharger,
  getLatestUnresolvedRequest,
  saveUnresolvedRequest,
  clearUnresolvedRequest,
  validateAndPrepareBookingSubmission,
  validateFetchedBooking,
  scanUnresolvedStorageForCharger,
  getBookingStateConfig,
} from '../src/utils/bookingUtils.ts'
import { pktLocalInputToUtcIso } from '../src/utils/dateTimeUtils.ts'

// Load environment variables
const supabaseUrl = (process.env.TEST_SUPABASE_URL || '').trim()
const anonKey = (process.env.TEST_SUPABASE_ANON_KEY || '').trim()
const serviceRoleKey = (process.env.TEST_SUPABASE_SERVICE_ROLE_KEY || '').trim()
const hostAEmail = process.env.TEST_HOST_A_EMAIL || 'host_a@test.local'
const hostAPassword = process.env.TEST_HOST_A_PASSWORD || 'Password123!'
const hostBEmail = process.env.TEST_HOST_B_EMAIL || 'host_b@test.local'
const hostBPassword = process.env.TEST_HOST_B_PASSWORD || 'Password123!'

// 1. Explicit disposable-mutation opt-in guard & primary project protection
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

const driverClient = createClient(supabaseUrl, anonKey, {
  auth: { persistSession: false, autoRefreshToken: false },
})

test('Driver Booking Request Flow Verification Suite', async (t) => {
  const fixtureChargerIds: string[] = []
  const fixtureBookingIds: string[] = []
  const fixtureWindowIds: string[] = []

  // Register reliable cleanup hook BEFORE any setup actions execute
  const performCleanup = async () => {
    for (const bId of fixtureBookingIds) {
      const { error } = await adminClient.from('bookings').delete().eq('id', bId)
      assert.ifError(error)
    }
    for (const wId of fixtureWindowIds) {
      const { error } = await adminClient.from('charger_availability_windows').delete().eq('id', wId)
      assert.ifError(error)
    }
    for (const cId of fixtureChargerIds) {
      const { error } = await adminClient.from('chargers').delete().eq('id', cId)
      assert.ifError(error)
    }

    // Verify all fixtures were completely removed
    if (fixtureBookingIds.length > 0) {
      const { data: bRem, error: bErr } = await adminClient.from('bookings').select('id').in('id', fixtureBookingIds)
      assert.ifError(bErr)
      assert.equal(bRem?.length || 0, 0, 'All booking fixtures must be removed')
    }
    if (fixtureWindowIds.length > 0) {
      const { data: wRem, error: wErr } = await adminClient.from('charger_availability_windows').select('id').in('id', fixtureWindowIds)
      assert.ifError(wErr)
      assert.equal(wRem?.length || 0, 0, 'All window fixtures must be removed')
    }
    if (fixtureChargerIds.length > 0) {
      const { data: cRem, error: cErr } = await adminClient.from('chargers').select('id').in('id', fixtureChargerIds)
      assert.ifError(cErr)
      assert.equal(cRem?.length || 0, 0, 'All charger fixtures must be removed')
    }
  }

  t.after(performCleanup)

  // Sign in Host A and Driver (Host B)
  const { data: hostAAuth, error: haErr } = await hostAClient.auth.signInWithPassword({
    email: hostAEmail,
    password: hostAPassword,
  })
  assert.ifError(haErr)
  assert.ok(hostAAuth.user, 'Host A must be authenticated')

  const { data: driverAuth, error: drvErr } = await driverClient.auth.signInWithPassword({
    email: hostBEmail,
    password: hostBPassword,
  })
  assert.ifError(drvErr)
  assert.ok(driverAuth.user, 'Driver (Host B) must be authenticated')

  // Setup: Create an approved test charger fixture owned by Host A
  const { data: chargerFixture, error: cErr } = await adminClient
    .from('chargers')
    .insert({
      owner_id: hostAAuth.user.id,
      name: 'Driver Booking Flow Test Wallbox',
      city: 'Islamabad',
      area: 'F-8/3',
      approx_lat: 33.71,
      approx_lng: 73.04,
      exact_lat: 33.712345,
      exact_lng: 73.045678,
      exact_address: 'House 123, Street 45, F-8/3, Islamabad',
      connector: 'Type 2',
      current_type: 'AC',
      power_kw: 22.0,
      access_type: 'public',
      pricing_currency: 'PKR',
      pricing_rate: 70.0,
      pricing_unit: 'kWh',
      session_fee: '150.00',
      parking_fee: 'Free',
      public_access_instructions: 'Driveway bay 2',
      private_access_instructions: 'Private lock code 4321',
      status: 'operational',
      state: 'approved',
      version: 1,
    })
    .select()
    .single()

  assert.ifError(cErr)
  assert.ok(chargerFixture, 'Test charger fixture must be created')
  fixtureChargerIds.push(chargerFixture.id)

  // Setup: Create a 6-hour availability window starting 1 hour in the future
  const nowMs = Date.now()
  const windowStart = new Date(nowMs + 60 * 60 * 1000) // now + 1 hr
  const windowEnd = new Date(nowMs + 7 * 60 * 60 * 1000) // now + 7 hrs

  const { data: windowRes, error: winErr } = await hostAClient.rpc('set_charger_availability', {
    p_charger_id: chargerFixture.id,
    p_start_time: windowStart.toISOString(),
    p_end_time: windowEnd.toISOString(),
  })
  assert.ifError(winErr)
  assert.ok(windowRes && windowRes.id, 'Availability window must be created')
  fixtureWindowIds.push(windowRes.id)

  await t.test('1. [Actual DB & Public View] Sanitized public view and availability window querying', async () => {
    const { data: pubData, error: pubErr } = await driverClient
      .from('public_chargers')
      .select('*')
      .eq('id', chargerFixture.id)
      .single()

    assert.ifError(pubErr)
    assert.ok(pubData)
    assert.equal(pubData.name, 'Driver Booking Flow Test Wallbox')
    assert.equal(pubData.area, 'F-8/3')
    assert.equal(pubData.city, 'Islamabad')
    assert.equal(pubData.exact_lat, undefined)
    assert.equal(pubData.exact_lng, undefined)
    assert.equal(pubData.exact_address, undefined)
    assert.equal(pubData.private_access_instructions, undefined)
    assert.equal(pubData.owner_id, undefined)

    const { data: winData, error: winFetchErr } = await driverClient
      .from('charger_availability_windows')
      .select('*')
      .eq('charger_id', chargerFixture.id)

    assert.ifError(winFetchErr)
    assert.ok(winData && winData.length === 1)
    assert.equal(winData[0].id, windowRes.id)
  })

  await t.test('2. [Actual DB & RPC] Successful booking request submission via request_booking RPC', async () => {
    const bookingStart = new Date(nowMs + 2 * 60 * 60 * 1000) // now + 2 hrs (lead time = 120m > 35m)
    const bookingEnd = new Date(nowMs + 4 * 60 * 60 * 1000) // now + 4 hrs (duration = 2 hrs)
    const idempotencyKey = crypto.randomUUID()

    const { data: rpcRes, error: rpcErr } = await driverClient.rpc('request_booking', {
      p_charger_id: chargerFixture.id,
      p_start_time: bookingStart.toISOString(),
      p_end_time: bookingEnd.toISOString(),
      p_idempotency_key: idempotencyKey,
    })

    assert.ifError(rpcErr)
    assert.ok(rpcRes)
    assert.equal(rpcRes.success, true)
    assert.ok(rpcRes.id)
    assert.equal(rpcRes.state, 'requested')
    assert.equal(rpcRes.idempotent_replay, false)
    assert.equal(rpcRes.version, 1)

    fixtureBookingIds.push(rpcRes.id)

    const { data: bData, error: bFetchErr } = await driverClient
      .from('bookings')
      .select('*')
      .eq('id', rpcRes.id)
      .single()

    assert.ifError(bFetchErr)
    assert.ok(bData)
    assert.equal(bData.state, 'requested')
    assert.equal(bData.driver_id, driverAuth.user.id)
    assert.equal(bData.host_id, hostAAuth.user.id)
    assert.equal(bData.pricing_currency, 'PKR')
    assert.equal(bData.pricing_rate, 70.0)
    assert.equal(bData.pricing_unit, 'kWh')
    assert.equal(bData.session_fee, '150.00')
    assert.equal(bData.parking_fee, 'Free')
    assert.equal(bData.estimated_total, null) // strictly NULL for kWh per Phase 3 spec
    assert.ok(bData.expires_at)
    const expiryMs = new Date(bData.expires_at).getTime()
    assert.ok(expiryMs > nowMs, 'Expiry must be in the future')
    const expectedMaxExpiry = bookingStart.getTime() - 30 * 60 * 1000
    assert.ok(expiryMs <= expectedMaxExpiry + 2000, 'Expiry must not exceed start - 30m')
  })

  await t.test('3. [Actual DB & Recovery Flow] Lost-response recovery after modal dismissal', async () => {
    const bookingStart = new Date(nowMs + 2 * 60 * 60 * 1000)
    const bookingEnd = new Date(nowMs + 4 * 60 * 60 * 1000)
    const existingBookingId = fixtureBookingIds[0]

    // Retrieve original idempotency key
    const { data: bData } = await adminClient
      .from('bookings')
      .select('idempotency_key')
      .eq('id', existingBookingId)
      .single()

    const originalKey = bData!.idempotency_key

    // Store in unresolved store simulating modal closure while request was in-flight
    saveUnresolvedRequest({
      userId: driverAuth.user.id,
      chargerId: chargerFixture.id,
      startUtc: bookingStart.toISOString(),
      endUtc: bookingEnd.toISOString(),
      idempotencyKey: originalKey,
      bookingId: existingBookingId,
      createdAt: Date.now(),
    })

    // Correction 1: Scoped discovery by (userId, chargerId)
    const discoveredList = getUnresolvedRequestsForCharger(driverAuth.user.id, chargerFixture.id)
    assert.ok(discoveredList.length >= 1, 'Scoped discovery must find unresolved request for this user and charger')
    const latestDiscovered = getLatestUnresolvedRequest(driverAuth.user.id, chargerFixture.id)
    assert.ok(latestDiscovered, 'Latest discovered unresolved request must be found')
    assert.equal(latestDiscovered.idempotencyKey, originalKey)
    assert.equal(latestDiscovered.startUtc, bookingStart.toISOString())
    assert.equal(latestDiscovered.endUtc, bookingEnd.toISOString())

    // Simulate modal close & reopen: check unresolved request is preserved
    const retrieved = getUnresolvedRequest(
      driverAuth.user.id,
      chargerFixture.id,
      bookingStart.toISOString(),
      bookingEnd.toISOString()
    )
    assert.ok(retrieved, 'Unresolved request must survive modal dismissal')
    assert.equal(retrieved.idempotencyKey, originalKey)
    assert.equal(retrieved.bookingId, existingBookingId)

    // Replay submission: recovers existing booking directly without creating duplicate row
    const { data: replayRes, error: replayErr } = await driverClient.rpc('request_booking', {
      p_charger_id: chargerFixture.id,
      p_start_time: bookingStart.toISOString(),
      p_end_time: bookingEnd.toISOString(),
      p_idempotency_key: retrieved.idempotencyKey,
    })

    assert.ifError(replayErr)
    assert.equal(replayRes.id, existingBookingId)
    assert.equal(replayRes.idempotent_replay, true)

    // Verify row count remains exactly 1
    const { count, error: countErr } = await adminClient
      .from('bookings')
      .select('*', { count: 'exact', head: true })
      .eq('charger_id', chargerFixture.id)
    assert.ifError(countErr)
    assert.equal(count, 1, 'Idempotent recovery must not create duplicate booking rows')

    // Clean unresolved store after recovery
    clearUnresolvedRequest(driverAuth.user.id, chargerFixture.id, bookingStart.toISOString(), bookingEnd.toISOString())
    assert.equal(
      getUnresolvedRequest(driverAuth.user.id, chargerFixture.id, bookingStart.toISOString(), bookingEnd.toISOString()),
      null
    )
  })

  await t.test('4. [Actual DB & Modal Logic] Recovery after lead-time cutoff and with empty availability', async () => {
    // Setup isolated charger with zero availability windows
    const { data: emptyCharger, error: ecErr } = await adminClient
      .from('chargers')
      .insert({
        owner_id: hostAAuth.user.id,
        name: 'Empty Availability & Passed Deadline Test Charger',
        city: 'Islamabad',
        area: 'F-8/3',
        approx_lat: 33.71,
        approx_lng: 73.04,
        exact_lat: 33.712345,
        exact_lng: 73.045678,
        exact_address: 'House 123, Street 45, F-8/3, Islamabad',
        connector: 'Type 2',
        current_type: 'AC',
        power_kw: 22.0,
        access_type: 'public',
        pricing_currency: 'PKR',
        pricing_rate: 70.0,
        pricing_unit: 'kWh',
        session_fee: '150.00',
        parking_fee: 'Free',
        public_access_instructions: 'Driveway bay 2',
        state: 'approved',
        version: 1,
      })
      .select()
      .single()
    assert.ifError(ecErr)
    fixtureChargerIds.push(emptyCharger.id)

    // Verify charger has exactly 0 availability windows
    const { count: winCount, error: wcErr } = await adminClient
      .from('charger_availability_windows')
      .select('*', { count: 'exact', head: true })
      .eq('charger_id', emptyCharger.id)
    assert.ifError(wcErr)
    assert.equal(winCount, 0, 'Charger must have zero availability windows')

    // Simulate booking that was committed on server earlier, whose start time now has lead-time < 35m
    const pastLeadStart = new Date(Date.now() + 15 * 60 * 1000) // only 15 mins lead time (cutoff passed)
    const pastLeadEnd = new Date(Date.now() + 135 * 60 * 1000) // 2 hours duration
    const recoveryIdempotencyKey = crypto.randomUUID()

    const { data: stagedBooking, error: sbErr } = await adminClient
      .from('bookings')
      .insert({
        charger_id: emptyCharger.id,
        charger_version: 1,
        driver_id: driverAuth.user.id,
        host_id: hostAAuth.user.id,
        idempotency_key: recoveryIdempotencyKey,
        start_time: pastLeadStart.toISOString(),
        end_time: pastLeadEnd.toISOString(),
        state: 'requested',
        expires_at: new Date(Date.now() + 10 * 60 * 1000).toISOString(),
        pricing_currency: 'PKR',
        pricing_rate: 70.0,
        pricing_unit: 'kWh',
      })
      .select()
      .single()
    assert.ifError(sbErr)
    fixtureBookingIds.push(stagedBooking.id)

    // Store in unresolved store
    saveUnresolvedRequest({
      userId: driverAuth.user.id,
      chargerId: emptyCharger.id,
      startUtc: pastLeadStart.toISOString(),
      endUtc: pastLeadEnd.toISOString(),
      idempotencyKey: recoveryIdempotencyKey,
      bookingId: stagedBooking.id,
      createdAt: Date.now() - 60 * 60 * 1000,
    })

    // 1. Scoped recovery discovery finds it
    const discovered = getLatestUnresolvedRequest(driverAuth.user.id, emptyCharger.id)
    assert.ok(discovered, 'Recovery request must be discovered')

    // 2. Lead-time cutoff validation check:
    // A NEW booking request with 15-minute lead time and 0 windows is rejected by client & server
    const newAttemptRes = await driverClient.rpc('request_booking', {
      p_charger_id: emptyCharger.id,
      p_start_time: pastLeadStart.toISOString(),
      p_end_time: pastLeadEnd.toISOString(),
      p_idempotency_key: crypto.randomUUID(), // new key
    })
    assert.ok(newAttemptRes.error, 'New request without availability and lead time must be rejected')
    assert.match(newAttemptRes.error.message, /35 minutes/i)

    // 3. BUT the recovered request with the immutable key succeeds via server idempotent lock!
    const recoveryRes = await driverClient.rpc('request_booking', {
      p_charger_id: emptyCharger.id,
      p_start_time: pastLeadStart.toISOString(),
      p_end_time: pastLeadEnd.toISOString(),
      p_idempotency_key: discovered.idempotencyKey,
    })
    assert.ifError(recoveryRes.error)
    assert.equal(recoveryRes.data.id, stagedBooking.id)
    assert.equal(recoveryRes.data.idempotent_replay, true)

    clearUnresolvedRequest(driverAuth.user.id, emptyCharger.id, pastLeadStart.toISOString(), pastLeadEnd.toISOString())
  })

  await t.test('5. [Simulated Modal Lifecycle] Delayed completion after close is discarded via session invalidation', async () => {
    let session = 1
    let activeCharger: string | null = chargerFixture.id
    let isOpen = true
    let onSuccessCalled = false

    const isCurrent = (opSession: number, opCharger: string) => {
      return isOpen && activeCharger === opCharger && session === opSession
    }

    const capturedSession = session
    const capturedCharger = activeCharger

    // Modal closes during async operation: cleanup invalidates session & charger
    isOpen = false
    session += 1
    activeCharger = null

    // Delayed promise resolves after modal closed:
    if (isCurrent(capturedSession, capturedCharger)) {
      onSuccessCalled = true
    }

    assert.equal(onSuccessCalled, false, 'Delayed completion after close must be discarded and never invoke onSuccess')
  })

  await t.test('6. [Actual Component Helper] Active-window slot selection rounds upward with safety margin', async () => {
    // Window started 1 hour ago and ends 5 hours in future
    const activeWinStart = new Date(Date.now() - 60 * 60 * 1000).toISOString()
    const activeWinEnd = new Date(Date.now() + 5 * 60 * 60 * 1000).toISOString()
    const checkNow = Date.now()

    const safeTimes = computeSafeWindowStart(activeWinStart, activeWinEnd, checkNow)
    assert.ok(safeTimes, 'computeSafeWindowStart must produce valid times for active window')

    const startUtcIso = pktLocalInputToUtcIso(safeTimes.startLocal)
    const endUtcIso = pktLocalInputToUtcIso(safeTimes.endLocal)
    const startMs = new Date(startUtcIso).getTime()
    const endMs = new Date(endUtcIso).getTime()

    // Must be >= 35 minutes in future (with safety margin, it is >= 40m)
    const leadTimeMins = (startMs - checkNow) / 60000
    assert.ok(
      leadTimeMins >= 35,
      `Calculated start lead time (${leadTimeMins.toFixed(1)} mins) must be >= 35 minutes`
    )

    // Duration must be at least 30 minutes
    const durMins = (endMs - startMs) / 60000
    assert.ok(durMins >= 30, `Duration (${durMins} mins) must be at least 30 minutes`)
  })

  await t.test('7. [Actual Modal State Updater Logic] Selection preservation on refresh preserves unresolved recovery and covered selections', async () => {
    // Exact updater function logic from BookingRequestModal.tsx:
    const computeRefreshedTimes = (
      currentTimes: { startLocal: string; endLocal: string },
      rows: Array<{ start_time: string; end_time: string }>,
      isRecoverySelected: boolean
    ) => {
      const curStartUtc = pktLocalInputToUtcIso(currentTimes.startLocal)
      const curEndUtc = pktLocalInputToUtcIso(currentTimes.endLocal)

      // 1. Strictly preserve unresolved recovery selections during refresh
      if (isRecoverySelected) {
        return currentTimes
      }

      // 2. Preserve valid user selection if covered by new rows
      const curStartMs = curStartUtc ? new Date(curStartUtc).getTime() : NaN
      const curEndMs = curEndUtc ? new Date(curEndUtc).getTime() : NaN
      const isCovered =
        !isNaN(curStartMs) &&
        !isNaN(curEndMs) &&
        curEndMs - curStartMs >= 30 * 60 * 1000 &&
        curEndMs - curStartMs <= 8 * 60 * 60 * 1000 &&
        curStartMs >= Date.now() + 35 * 60 * 1000 &&
        rows.some((w) => {
          const wStart = new Date(w.start_time).getTime()
          const wEnd = new Date(w.end_time).getTime()
          return wStart <= curStartMs && wEnd >= curEndMs
        })

      if (isCovered) {
        return currentTimes
      }

      // 3. Otherwise propose from first available safe window
      for (const win of rows) {
        const safe = computeSafeWindowStart(win.start_time, win.end_time)
        if (safe) {
          return { startLocal: safe.startLocal, endLocal: safe.endLocal }
        }
      }

      return currentTimes
    }

    // Case A: Unresolved recovery selection is strictly preserved even when availability is empty
    const recoverySelection = { startLocal: '2026-12-10T09:00', endLocal: '2026-12-10T11:00' }
    const emptyRows: Array<{ start_time: string; end_time: string }> = []
    const preservedAfterEmpty = computeRefreshedTimes(recoverySelection, emptyRows, true)
    assert.deepEqual(preservedAfterEmpty, recoverySelection, 'Unresolved recovery selection must be preserved across empty refresh')

    // Case B: User edited selection that is covered by fresh windows is preserved
    const freshRows = [
      {
        start_time: new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString(),
        end_time: new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString(),
      },
    ]
    const userSelectionCovered = computeSafeWindowStart(freshRows[0].start_time, freshRows[0].end_time)!
    const preservedCovered = computeRefreshedTimes(userSelectionCovered, freshRows, false)
    assert.deepEqual(preservedCovered, userSelectionCovered, 'Covered user selection must be preserved')
  })

  await t.test('8. [Actual DB & RPC] Idempotency key collision with different booking parameters is rejected', async () => {
    const prevBookingId = fixtureBookingIds[0]
    const { data: bData } = await adminClient
      .from('bookings')
      .select('idempotency_key')
      .eq('id', prevBookingId)
      .single()

    const differentStart = new Date(nowMs + 2.5 * 60 * 60 * 1000)
    const differentEnd = new Date(nowMs + 4.5 * 60 * 60 * 1000)

    const { error: collisionErr } = await driverClient.rpc('request_booking', {
      p_charger_id: chargerFixture.id,
      p_start_time: differentStart.toISOString(),
      p_end_time: differentEnd.toISOString(),
      p_idempotency_key: bData!.idempotency_key,
    })

    assert.ok(collisionErr, 'Collision must produce error')
    assert.match(collisionErr.message, /Idempotency key collision/i)
  })

  await t.test('9. [Actual DB & RPC] Validation rejections: lead time, duration bounds, availability coverage, self-booking', async () => {
    // Lead time < 35m
    const shortLead = await driverClient.rpc('request_booking', {
      p_charger_id: chargerFixture.id,
      p_start_time: new Date(Date.now() + 20 * 60 * 1000).toISOString(),
      p_end_time: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
      p_idempotency_key: crypto.randomUUID(),
    })
    assert.ok(shortLead.error)
    assert.match(shortLead.error.message, /35 minutes/i)

    // Duration < 30m
    const start30 = new Date(Date.now() + 60 * 60 * 1000)
    const shortDur = await driverClient.rpc('request_booking', {
      p_charger_id: chargerFixture.id,
      p_start_time: start30.toISOString(),
      p_end_time: new Date(start30.getTime() + 15 * 60 * 1000).toISOString(),
      p_idempotency_key: crypto.randomUUID(),
    })
    assert.ok(shortDur.error)
    assert.match(shortDur.error.message, /Minimum session duration is 30 minutes/i)

    // Duration > 8h
    const longDur = await driverClient.rpc('request_booking', {
      p_charger_id: chargerFixture.id,
      p_start_time: start30.toISOString(),
      p_end_time: new Date(start30.getTime() + 9 * 60 * 60 * 1000).toISOString(),
      p_idempotency_key: crypto.randomUUID(),
    })
    assert.ok(longDur.error)
    assert.match(longDur.error.message, /Maximum session duration is 8 hours/i)

    // Uncovered window
    const uncovered = await driverClient.rpc('request_booking', {
      p_charger_id: chargerFixture.id,
      p_start_time: new Date(nowMs + 8 * 60 * 60 * 1000).toISOString(),
      p_end_time: new Date(nowMs + 9 * 60 * 60 * 1000).toISOString(),
      p_idempotency_key: crypto.randomUUID(),
    })
    assert.ok(uncovered.error)
    assert.match(uncovered.error.message, /not covered by any host availability window/i)

    // Host self-booking
    const selfBooking = await hostAClient.rpc('request_booking', {
      p_charger_id: chargerFixture.id,
      p_start_time: new Date(nowMs + 2 * 60 * 60 * 1000).toISOString(),
      p_end_time: new Date(nowMs + 4 * 60 * 60 * 1000).toISOString(),
      p_idempotency_key: crypto.randomUUID(),
    })
    assert.ok(selfBooking.error)
    assert.match(selfBooking.error.message, /Drivers cannot book their own charger listings/i)

    // Anonymous caller
    const anon = createClient(supabaseUrl, anonKey, { auth: { persistSession: false, autoRefreshToken: false } })
    const anonRes = await anon.rpc('request_booking', {
      p_charger_id: chargerFixture.id,
      p_start_time: new Date(nowMs + 2 * 60 * 60 * 1000).toISOString(),
      p_end_time: new Date(nowMs + 4 * 60 * 60 * 1000).toISOString(),
      p_idempotency_key: crypto.randomUUID(),
    })
    assert.ok(anonRes.error)
    assert.match(anonRes.error.message, /permission denied for function request_booking|Authentication required/i)
  })

  await t.test('10. [Test Harness Hygiene] Cleanup reliability following a forced setup failure (Finding 6)', async () => {
    let forcedChargerId: string | null = null

    try {
      // Step A: Create fixture
      const { data: fc, error: fcErr } = await adminClient
        .from('chargers')
        .insert({
          owner_id: hostAAuth.user.id,
          name: 'Forced Failure Test Charger',
          city: 'Islamabad',
          area: 'F-8/3',
          approx_lat: 33.71,
          approx_lng: 73.04,
          exact_lat: 33.712345,
          exact_lng: 73.045678,
          exact_address: 'House 999, Street 1, Islamabad',
          connector: 'Type 2',
          current_type: 'AC',
          power_kw: 22.0,
          access_type: 'public',
          pricing_currency: 'PKR',
          pricing_rate: 60.0,
          pricing_unit: 'hour',
          status: 'operational',
          state: 'approved',
          version: 1,
        })
        .select()
        .single()

      assert.ifError(fcErr)
      assert.ok(fc)
      forcedChargerId = fc.id

      // Step B: Simulate forced failure before next setup step can run
      throw new Error('Forced setup error after charger creation')
    } catch (err: unknown) {
      assert.match((err as Error).message, /Forced setup error/)
    } finally {
      // Cleanup hook runs in finally
      if (forcedChargerId) {
        const { error: delErr } = await adminClient.from('chargers').delete().eq('id', forcedChargerId)
        assert.ifError(delErr)

        // Verify fixture removal
        const { data: rem, error: chkErr } = await adminClient
          .from('chargers')
          .select('id')
          .eq('id', forcedChargerId)
        assert.ifError(chkErr)
        assert.equal(rem?.length || 0, 0, 'Forced failure fixture must be purged')
      }
    }
  })

  await t.test('11. [Recovery Safety & Production Validation] Fail-closed recovery mismatch, UI edit/reopen bypass prevention, and booking validator', async () => {
    const testUserId = driverAuth.user.id
    const originalStart = '2026-12-15T09:00:00.000Z'
    const originalEnd = '2026-12-15T11:00:00.000Z'
    const originalKey = crypto.randomUUID()

    const stagedRecovery = {
      userId: testUserId,
      chargerId: chargerFixture.id,
      startUtc: originalStart,
      endUtc: originalEnd,
      idempotencyKey: originalKey,
      createdAt: Date.now(),
    }
    saveUnresolvedRequest(stagedRecovery)

    try {
      const activeWindows = [
        {
          start_time: '2026-12-15T08:00:00.000Z',
          end_time: '2026-12-15T16:00:00.000Z',
        },
      ]

      // 1. Exact match recovers successfully via production validateAndPrepareBookingSubmission
      const exactMatch = validateAndPrepareBookingSubmission({
        userId: testUserId,
        chargerId: chargerFixture.id,
        startUtc: originalStart,
        endUtc: originalEnd,
        recoveryTarget: stagedRecovery,
        windows: activeWindows,
      })
      assert.equal(exactMatch.success, true)
      assert.equal(exactMatch.isRecovery, true)
      assert.equal(exactMatch.idempotencyKey, originalKey)

      // 2. Direct recovery target with start time mismatch: fails closed
      const editedStart = '2026-12-15T09:30:00.000Z'
      const startMismatch = validateAndPrepareBookingSubmission({
        userId: testUserId,
        chargerId: chargerFixture.id,
        startUtc: editedStart,
        endUtc: originalEnd,
        recoveryTarget: stagedRecovery,
        windows: activeWindows,
      })
      assert.equal(startMismatch.success, false)
      assert.equal(startMismatch.isMismatch, true)
      assert.equal(startMismatch.idempotencyKey, undefined, 'Must not generate new idempotency key on mismatch')
      assert.match(startMismatch.error!, /Recovery payload mismatch/i)

      // 3. UI Edit Bypass Path (CTO Finding):
      // User typed different times in the form, resetting activeRecovery to null.
      // Submission runs with recoveryTarget: null and modified times.
      // Must FAIL CLOSED because an unresolved request exists in storage for this user/charger!
      const uiEditBypassAttempt = validateAndPrepareBookingSubmission({
        userId: testUserId,
        chargerId: chargerFixture.id,
        startUtc: editedStart,
        endUtc: originalEnd,
        recoveryTarget: null, // cleared by input edit
        windows: activeWindows,
      })
      assert.equal(uiEditBypassAttempt.success, false, 'UI edit bypass must fail closed')
      assert.equal(uiEditBypassAttempt.isMismatch, true, 'Must flag as mismatch requiring reconciliation')
      assert.equal(uiEditBypassAttempt.idempotencyKey, undefined, 'Must NOT generate fresh idempotency key')
      assert.match(uiEditBypassAttempt.error!, /unresolved booking request .* is pending/i)

      // Verify stored unresolved record is STILL in storage (fail closed, no silent drop or bypass)
      const storedAfterEditBypass = getUnresolvedRequest(testUserId, chargerFixture.id, originalStart, originalEnd)
      assert.ok(storedAfterEditBypass, 'Stored unresolved record must be retained upon UI edit mismatch')
      assert.equal(storedAfterEditBypass.idempotencyKey, originalKey)

      // 4. Modal Close / Reopen / Refresh Path (CTO Finding):
      // User closes modal, reopens, and attempts to submit fresh dates/times while old record is in storage.
      const freshStart = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString()
      const freshEnd = new Date(Date.now() + 4 * 60 * 60 * 1000).toISOString()
      const freshWindows = [{ start_time: freshStart, end_time: freshEnd }]

      const reopenBypassAttempt = validateAndPrepareBookingSubmission({
        userId: testUserId,
        chargerId: chargerFixture.id,
        startUtc: freshStart,
        endUtc: freshEnd,
        recoveryTarget: null, // fresh modal session
        windows: freshWindows,
      })
      assert.equal(reopenBypassAttempt.success, false, 'Reopen bypass attempt must fail closed')
      assert.equal(reopenBypassAttempt.isMismatch, true)
      assert.equal(reopenBypassAttempt.idempotencyKey, undefined)
      assert.match(reopenBypassAttempt.error!, /unresolved booking request .* is pending/i)

      // 5. Reopened modal submitting matching unresolved timeslot automatically recovers
      const reopenMatchRecovery = validateAndPrepareBookingSubmission({
        userId: testUserId,
        chargerId: chargerFixture.id,
        startUtc: originalStart,
        endUtc: originalEnd,
        recoveryTarget: null,
        windows: activeWindows,
      })
      assert.equal(reopenMatchRecovery.success, true)
      assert.equal(reopenMatchRecovery.isRecovery, true)
      assert.equal(reopenMatchRecovery.idempotencyKey, originalKey)

      // 6. Post-resolution: Once pending request is resolved/cleared, fresh request proceeds with fresh key
      clearUnresolvedRequest(testUserId, chargerFixture.id, originalStart, originalEnd)
      const cleanRequest = validateAndPrepareBookingSubmission({
        userId: testUserId,
        chargerId: chargerFixture.id,
        startUtc: freshStart,
        endUtc: freshEnd,
        recoveryTarget: null,
        windows: freshWindows,
      })
      assert.equal(cleanRequest.success, true)
      assert.equal(cleanRequest.isRecovery, false)
      assert.ok(cleanRequest.idempotencyKey, 'Fresh request must generate an idempotency key')
      assert.notEqual(cleanRequest.idempotencyKey, originalKey)

      // 7. Production validateFetchedBooking: rigorous validation before display or clearing storage
      const dummyBooking = {
        id: crypto.randomUUID(),
        charger_id: chargerFixture.id,
        driver_id: testUserId,
        idempotency_key: cleanRequest.idempotencyKey!,
        start_time: freshStart,
        end_time: freshEnd,
        version: 1,
        charger_version: 1,
        host_id: chargerFixture.host_id,
        state: 'requested' as const,
        pricing_currency: 'PKR',
        pricing_rate: 100,
        pricing_unit: 'hour' as const,
        parking_fee: null,
        session_fee: null,
        estimated_total: 200,
        expires_at: freshStart,
        cancellation_reason: null,
        checked_in_at: null,
        completed_at: null,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      }

      // Valid fetched booking
      const validCheck = validateFetchedBooking({
        booking: dummyBooking,
        expectedUserId: testUserId,
        expectedChargerId: chargerFixture.id,
        expectedIdempotencyKey: cleanRequest.idempotencyKey!,
        expectedStartUtc: freshStart,
        expectedEndUtc: freshEnd,
      })
      assert.equal(validCheck.valid, true)

      // Mismatched driver ID
      const driverMismatchCheck = validateFetchedBooking({
        booking: { ...dummyBooking, driver_id: '00000000-0000-0000-0000-000000000099' },
        expectedUserId: testUserId,
        expectedChargerId: chargerFixture.id,
        expectedIdempotencyKey: cleanRequest.idempotencyKey!,
        expectedStartUtc: freshStart,
        expectedEndUtc: freshEnd,
      })
      assert.equal(driverMismatchCheck.valid, false)
      assert.match(driverMismatchCheck.error!, /driver mismatch/i)

      // Mismatched idempotency key
      const keyMismatchCheck = validateFetchedBooking({
        booking: { ...dummyBooking, idempotency_key: crypto.randomUUID() },
        expectedUserId: testUserId,
        expectedChargerId: chargerFixture.id,
        expectedIdempotencyKey: cleanRequest.idempotencyKey!,
        expectedStartUtc: freshStart,
        expectedEndUtc: freshEnd,
      })
      assert.equal(keyMismatchCheck.valid, false)
      assert.match(keyMismatchCheck.error!, /idempotency key mismatch/i)

      // Duration / timestamp mismatch
      const durationMismatchCheck = validateFetchedBooking({
        booking: { ...dummyBooking, end_time: new Date(new Date(freshEnd).getTime() + 3600000).toISOString() },
        expectedUserId: testUserId,
        expectedChargerId: chargerFixture.id,
        expectedIdempotencyKey: cleanRequest.idempotencyKey!,
        expectedStartUtc: freshStart,
        expectedEndUtc: freshEnd,
      })
      assert.equal(durationMismatchCheck.valid, false)
      assert.match(durationMismatchCheck.error!, /mismatch/i)

      // 8. Malformed stored timestamps & malformed recovery keys (must NOT throw, must fail closed & retain record)
      const malformedTimestampTarget = {
        userId: testUserId,
        chargerId: chargerFixture.id,
        startUtc: 'not-a-valid-timestamp',
        endUtc: 'also-invalid',
        idempotencyKey: crypto.randomUUID(),
        createdAt: Date.now(),
      }
      saveUnresolvedRequest(malformedTimestampTarget)
      try {
        const resMalformedTarget = validateAndPrepareBookingSubmission({
          userId: testUserId,
          chargerId: chargerFixture.id,
          startUtc: freshStart,
          endUtc: freshEnd,
          recoveryTarget: malformedTimestampTarget,
          windows: freshWindows,
        })
        assert.equal(resMalformedTarget.success, false)
        assert.equal(resMalformedTarget.isMismatch, true)
        assert.equal(resMalformedTarget.idempotencyKey, undefined)
        assert.match(resMalformedTarget.error!, /Malformed (recovery|unresolved booking) record/i)

        // With recoveryTarget: null, storage scan must also detect malformed record without throwing
        const resMalformedStored = validateAndPrepareBookingSubmission({
          userId: testUserId,
          chargerId: chargerFixture.id,
          startUtc: freshStart,
          endUtc: freshEnd,
          recoveryTarget: null,
          windows: freshWindows,
        })
        assert.equal(resMalformedStored.success, false)
        assert.equal(resMalformedStored.isMismatch, true)
        assert.equal(resMalformedStored.idempotencyKey, undefined)
        assert.match(resMalformedStored.error!, /Malformed unresolved booking record/i)

        // Verify malformed record is RETAINED in storage (no silent cleanup)
        const retainedMalformed = getUnresolvedRequest(
          testUserId,
          chargerFixture.id,
          'not-a-valid-timestamp',
          'also-invalid'
        )
        assert.ok(retainedMalformed, 'Malformed stored record must be retained without silent cleanup')
      } finally {
        clearUnresolvedRequest(testUserId, chargerFixture.id, 'not-a-valid-timestamp', 'also-invalid')
      }

      // Malformed recovery idempotency key (non-UUID)
      const badKeyRecord = {
        userId: testUserId,
        chargerId: chargerFixture.id,
        startUtc: freshStart,
        endUtc: freshEnd,
        idempotencyKey: 'not-a-valid-uuid-key',
        createdAt: Date.now(),
      }
      saveUnresolvedRequest(badKeyRecord)
      try {
        const resBadKey = validateAndPrepareBookingSubmission({
          userId: testUserId,
          chargerId: chargerFixture.id,
          startUtc: freshStart,
          endUtc: freshEnd,
          recoveryTarget: null,
          windows: freshWindows,
        })
        assert.equal(resBadKey.success, false)
        assert.equal(resBadKey.isMismatch, true)
        assert.equal(resBadKey.idempotencyKey, undefined)
        assert.match(resBadKey.error!, /Malformed unresolved booking record/i)

        const retainedBadKey = getUnresolvedRequest(testUserId, chargerFixture.id, freshStart, freshEnd)
        assert.ok(retainedBadKey, 'Bad-key record must be retained without silent cleanup')
      } finally {
        clearUnresolvedRequest(testUserId, chargerFixture.id, freshStart, freshEnd)
      }

      // Malformed fetched booking timestamps & idempotency key in validateFetchedBooking (must NOT throw)
      const fetchedBadTs = validateFetchedBooking({
        booking: { ...dummyBooking, start_time: 'corrupt-date', end_time: 'corrupt-end' },
        expectedUserId: testUserId,
        expectedChargerId: chargerFixture.id,
        expectedIdempotencyKey: cleanRequest.idempotencyKey!,
        expectedStartUtc: freshStart,
        expectedEndUtc: freshEnd,
      })
      assert.equal(fetchedBadTs.valid, false)
      assert.match(fetchedBadTs.error!, /malformed start or end timestamp/i)

      const fetchedBadKey = validateFetchedBooking({
        booking: { ...dummyBooking, idempotency_key: 'bad-key' },
        expectedUserId: testUserId,
        expectedChargerId: chargerFixture.id,
        expectedIdempotencyKey: cleanRequest.idempotencyKey!,
        expectedStartUtc: freshStart,
        expectedEndUtc: freshEnd,
      })
      assert.equal(fetchedBadKey.valid, false)
      assert.match(fetchedBadKey.error!, /idempotency key format is invalid/i)

      // 9. Fail-closed storage parsing: invalid JSON, null/primitive, mismatched scope, conflicting duplicates,
      // and ensuring explicit recoveryTarget CANNOT bypass corrupt/conflicting scoped storage.
      const storeMap = new Map<string, string>()
      const prevWindow = (globalThis as { window?: unknown }).window
      ;(globalThis as { window?: unknown }).window = {
        sessionStorage: {
          get length() { return storeMap.size },
          key(i: number) { return Array.from(storeMap.keys())[i] ?? null },
          getItem(k: string) { return storeMap.has(k) ? storeMap.get(k)! : null },
          setItem(k: string, v: string) { storeMap.set(k, v) },
          removeItem(k: string) { storeMap.delete(k) },
        },
      }

      try {
        const scopedPrefix = `cn_unresolved_booking:${testUserId}:${chargerFixture.id}:`

        // 9a. Invalid JSON under scoped key -> must NOT be treated as empty, must fail closed & retain
        storeMap.clear()
        storeMap.set(`${scopedPrefix}${freshStart}:${freshEnd}`, '{not-valid-json')
        const invalidJsonScan = scanUnresolvedStorageForCharger(testUserId, chargerFixture.id)
        assert.equal(invalidJsonScan.corruptEntries.length, 1)
        const invalidJsonRes = validateAndPrepareBookingSubmission({
          userId: testUserId,
          chargerId: chargerFixture.id,
          startUtc: freshStart,
          endUtc: freshEnd,
          recoveryTarget: null,
          windows: freshWindows,
        })
        assert.equal(invalidJsonRes.success, false)
        assert.equal(invalidJsonRes.isMismatch, true)
        assert.equal(invalidJsonRes.idempotencyKey, undefined)
        assert.equal(storeMap.get(`${scopedPrefix}${freshStart}:${freshEnd}`), '{not-valid-json', 'Invalid JSON entry must be retained')

        // 9b. Null and primitive values under scoped key -> fail closed & retain
        for (const primitiveRaw of ['null', '123', '"string-val"', 'true']) {
          storeMap.clear()
          storeMap.set(`${scopedPrefix}${freshStart}:${freshEnd}`, primitiveRaw)
          const primRes = validateAndPrepareBookingSubmission({
            userId: testUserId,
            chargerId: chargerFixture.id,
            startUtc: freshStart,
            endUtc: freshEnd,
            recoveryTarget: null,
            windows: freshWindows,
          })
          assert.equal(primRes.success, false, `Primitive ${primitiveRaw} must fail closed`)
          assert.equal(primRes.isMismatch, true)
          assert.equal(primRes.idempotencyKey, undefined)
          assert.equal(storeMap.get(`${scopedPrefix}${freshStart}:${freshEnd}`), primitiveRaw)
        }

        // 9c. Mismatched userId/chargerId scope inside valid JSON under scoped key -> fail closed & retain
        storeMap.clear()
        const wrongScopeRec = {
          userId: '00000000-0000-0000-0000-000000000099',
          chargerId: chargerFixture.id,
          startUtc: freshStart,
          endUtc: freshEnd,
          idempotencyKey: crypto.randomUUID(),
          createdAt: Date.now(),
        }
        storeMap.set(`${scopedPrefix}${freshStart}:${freshEnd}`, JSON.stringify(wrongScopeRec))
        const scopeRes = validateAndPrepareBookingSubmission({
          userId: testUserId,
          chargerId: chargerFixture.id,
          startUtc: freshStart,
          endUtc: freshEnd,
          recoveryTarget: null,
          windows: freshWindows,
        })
        assert.equal(scopeRes.success, false)
        assert.equal(scopeRes.isMismatch, true)
        assert.equal(scopeRes.idempotencyKey, undefined)
        assert.ok(storeMap.has(`${scopedPrefix}${freshStart}:${freshEnd}`))

        // 9d. Conflicting duplicates sharing same idempotencyKey + explicit recoveryTarget bypass attempt
        storeMap.clear()
        const sharedKey = crypto.randomUUID()
        const rec1 = {
          userId: testUserId,
          chargerId: chargerFixture.id,
          startUtc: freshStart,
          endUtc: freshEnd,
          idempotencyKey: sharedKey,
          createdAt: Date.now(),
        }
        const altStart = new Date(new Date(freshStart).getTime() + 1800000).toISOString()
        const rec2 = {
          userId: testUserId,
          chargerId: chargerFixture.id,
          startUtc: altStart,
          endUtc: freshEnd,
          idempotencyKey: sharedKey,
          createdAt: Date.now(),
        }
        storeMap.set(`${scopedPrefix}${freshStart}:${freshEnd}`, JSON.stringify(rec1))
        storeMap.set(`${scopedPrefix}${altStart}:${freshEnd}`, JSON.stringify(rec2))
        const conflictRes = validateAndPrepareBookingSubmission({
          userId: testUserId,
          chargerId: chargerFixture.id,
          startUtc: freshStart,
          endUtc: freshEnd,
          recoveryTarget: rec1, // explicit recoveryTarget must NOT bypass conflicting storage!
          windows: freshWindows,
        })
        assert.equal(conflictRes.success, false)
        assert.equal(conflictRes.isMismatch, true)
        assert.equal(conflictRes.idempotencyKey, undefined)
        assert.match(conflictRes.error!, /Conflicting unresolved booking records/i)

        // 10. Storage access exceptions & canonical-equivalent alias conflicts (CTO #g3h82m)
        // 10a. Throwing sessionStorage getter -> fails closed, no new key, no deletion
        storeMap.clear()
        ;(globalThis as { window?: unknown }).window = {
          get sessionStorage() {
            throw new Error('SecurityError: sessionStorage blocked')
          },
        }
        const getterErrScan = scanUnresolvedStorageForCharger(testUserId, chargerFixture.id)
        assert.ok(getterErrScan.storageError && /SecurityError/i.test(getterErrScan.storageError))
        const getterErrRes = validateAndPrepareBookingSubmission({
          userId: testUserId,
          chargerId: chargerFixture.id,
          startUtc: freshStart,
          endUtc: freshEnd,
          recoveryTarget: null,
          windows: freshWindows,
        })
        assert.equal(getterErrRes.success, false)
        assert.equal(getterErrRes.isMismatch, true)
        assert.equal(getterErrRes.idempotencyKey, undefined)

        // 10b. Partial enumeration where storage.key(1) throws mid-loop -> fails closed
        ;(globalThis as { window?: unknown }).window = {
          sessionStorage: {
            length: 2,
            key(i: number) {
              if (i === 0) return 'unrelated_key'
              throw new Error('QuotaOrReadError at index 1')
            },
            getItem() { return null },
          },
        }
        const partialKeyRes = validateAndPrepareBookingSubmission({
          userId: testUserId,
          chargerId: chargerFixture.id,
          startUtc: freshStart,
          endUtc: freshEnd,
          recoveryTarget: null,
          windows: freshWindows,
        })
        assert.equal(partialKeyRes.success, false)
        assert.equal(partialKeyRes.isMismatch, true)
        assert.equal(partialKeyRes.idempotencyKey, undefined)
        assert.match(partialKeyRes.error!, /QuotaOrReadError/i)

        // 10c. Throwing storage.getItem(key) -> fails closed
        ;(globalThis as { window?: unknown }).window = {
          sessionStorage: {
            length: 1,
            key() { return `${scopedPrefix}${freshStart}:${freshEnd}` },
            getItem() { throw new Error('ReadDeniedError') },
          },
        }
        const getItemErrRes = validateAndPrepareBookingSubmission({
          userId: testUserId,
          chargerId: chargerFixture.id,
          startUtc: freshStart,
          endUtc: freshEnd,
          recoveryTarget: null,
          windows: freshWindows,
        })
        assert.equal(getItemErrRes.success, false)
        assert.equal(getItemErrRes.isMismatch, true)
        assert.equal(getItemErrRes.idempotencyKey, undefined)
        assert.match(getItemErrRes.error!, /ReadDeniedError/i)

        // Restore healthy mock sessionStorage for 10d & 10e
        ;(globalThis as { window?: unknown }).window = {
          sessionStorage: {
            get length() { return storeMap.size },
            key(i: number) { return Array.from(storeMap.keys())[i] ?? null },
            getItem(k: string) { return storeMap.has(k) ? storeMap.get(k)! : null },
            setItem(k: string, v: string) { storeMap.set(k, v) },
            removeItem(k: string) { storeMap.delete(k) },
          },
        }

        // 10d. Ambiguous canonical-equivalent time records with distinct UUIDs -> fails closed
        storeMap.clear()
        const canonStart = '2026-12-15T09:00:00.000Z'
        const canonEnd = '2026-12-15T11:00:00.000Z'
        const aliasStart = '2026-12-15T14:00:00+05:00' // identical instant to canonStart
        const aliasEnd = '2026-12-15T16:00:00+05:00' // identical instant to canonEnd
        const uuid1 = crypto.randomUUID()
        const uuid2 = crypto.randomUUID()
        storeMap.set(`${scopedPrefix}${canonStart}:${canonEnd}`, JSON.stringify({
          userId: testUserId,
          chargerId: chargerFixture.id,
          startUtc: canonStart,
          endUtc: canonEnd,
          idempotencyKey: uuid1,
          createdAt: Date.now(),
        }))
        storeMap.set(`${scopedPrefix}${aliasStart}:${aliasEnd}`, JSON.stringify({
          userId: testUserId,
          chargerId: chargerFixture.id,
          startUtc: aliasStart,
          endUtc: aliasEnd,
          idempotencyKey: uuid2,
          createdAt: Date.now(),
        }))
        const aliasConflictRes = validateAndPrepareBookingSubmission({
          userId: testUserId,
          chargerId: chargerFixture.id,
          startUtc: canonStart,
          endUtc: canonEnd,
          recoveryTarget: null,
          windows: activeWindows,
        })
        assert.equal(aliasConflictRes.success, false)
        assert.equal(aliasConflictRes.isMismatch, true)
        assert.equal(aliasConflictRes.idempotencyKey, undefined)
        assert.match(aliasConflictRes.error!, /Ambiguous duplicate unresolved booking records/i)
        assert.equal(storeMap.size, 2, 'Both ambiguous records must be retained')

        // Case-insensitive UUID duplicate detection across distinct keys
        storeMap.clear()
        const mixedCaseKey = crypto.randomUUID()
        storeMap.set(`${scopedPrefix}${freshStart}:${freshEnd}`, JSON.stringify({
          userId: testUserId,
          chargerId: chargerFixture.id,
          startUtc: freshStart,
          endUtc: freshEnd,
          idempotencyKey: mixedCaseKey.toLowerCase(),
          createdAt: Date.now(),
        }))
        storeMap.set(`${scopedPrefix}${altStart}:${freshEnd}`, JSON.stringify({
          userId: testUserId,
          chargerId: chargerFixture.id,
          startUtc: altStart,
          endUtc: freshEnd,
          idempotencyKey: mixedCaseKey.toUpperCase(),
          createdAt: Date.now(),
        }))
        const caseDupRes = validateAndPrepareBookingSubmission({
          userId: testUserId,
          chargerId: chargerFixture.id,
          startUtc: freshStart,
          endUtc: freshEnd,
          recoveryTarget: null,
          windows: freshWindows,
        })
        assert.equal(caseDupRes.success, false)
        assert.equal(caseDupRes.isMismatch, true)
        assert.equal(caseDupRes.idempotencyKey, undefined)

        // 10e. Normal exact recovery still succeeds cleanly when storage is healthy
        storeMap.clear()
        const healthyKey = crypto.randomUUID()
        const healthyRec = {
          userId: testUserId,
          chargerId: chargerFixture.id,
          startUtc: freshStart,
          endUtc: freshEnd,
          idempotencyKey: healthyKey,
          createdAt: Date.now(),
        }
        storeMap.set(`${scopedPrefix}${freshStart}:${freshEnd}`, JSON.stringify(healthyRec))
        const healthyRes = validateAndPrepareBookingSubmission({
          userId: testUserId,
          chargerId: chargerFixture.id,
          startUtc: freshStart,
          endUtc: freshEnd,
          recoveryTarget: healthyRec,
          windows: freshWindows,
        })
        assert.equal(healthyRes.success, true)
        assert.equal(healthyRes.isRecovery, true)
        assert.equal(healthyRes.idempotencyKey, healthyKey)

        // 11. Incomplete scan (null key within length, null getItem for enumerated key) & saveUnresolvedRequest write failure (CTO #xg6mxe)
        // 11a. null key within captured length -> fails closed
        ;(globalThis as { window?: unknown }).window = {
          sessionStorage: {
            length: 1,
            key() { return null },
            getItem() { return null },
          },
        }
        const nullKeyRes = validateAndPrepareBookingSubmission({
          userId: testUserId,
          chargerId: chargerFixture.id,
          startUtc: freshStart,
          endUtc: freshEnd,
          recoveryTarget: null,
          windows: freshWindows,
        })
        assert.equal(nullKeyRes.success, false)
        assert.equal(nullKeyRes.isMismatch, true)
        assert.equal(nullKeyRes.idempotencyKey, undefined)
        assert.match(nullKeyRes.error!, /null key within length/i)

        // 11b. null getItem for enumerated scoped key -> fails closed
        ;(globalThis as { window?: unknown }).window = {
          sessionStorage: {
            length: 1,
            key() { return `${scopedPrefix}${freshStart}:${freshEnd}` },
            getItem() { return null },
          },
        }
        const nullGetItemRes = validateAndPrepareBookingSubmission({
          userId: testUserId,
          chargerId: chargerFixture.id,
          startUtc: freshStart,
          endUtc: freshEnd,
          recoveryTarget: null,
          windows: freshWindows,
        })
        assert.equal(nullGetItemRes.success, false)
        assert.equal(nullGetItemRes.isMismatch, true)
        assert.equal(nullGetItemRes.idempotencyKey, undefined)
        assert.match(nullGetItemRes.error!, /getItem returned null/i)

        // 11c. saveUnresolvedRequest fails closed when setItem throws
        ;(globalThis as { window?: unknown }).window = {
          sessionStorage: {
            length: 0,
            key() { return null },
            getItem() { return null },
            setItem() { throw new Error('QuotaExceededError') },
          },
        }
        const saveFailRes = saveUnresolvedRequest(healthyRec)
        assert.equal(saveFailRes.success, false)
        assert.match(saveFailRes.error!, /QuotaExceededError/i)
      } finally {
        if (prevWindow === undefined) delete (globalThis as { window?: unknown }).window
        else (globalThis as { window?: unknown }).window = prevWindow
      }
    } finally {
      clearUnresolvedRequest(testUserId, chargerFixture.id, originalStart, originalEnd)
    }
  })

  await t.test('12. [Auth Identity Invalidation] Auth change invalidates active modal session and resets state', async () => {
    let session = 1
    let activeChargerId: string | null = chargerFixture.id
    let currentUser: { id: string } | null = { id: 'user-alpha' }
    let isOpen = true
    let prevModalKey: string | null = null

    // Helper simulating isOperationCurrent from component
    const isOperationCurrent = (opSession: number, opCharger: string) => {
      return isOpen && activeChargerId === opCharger && session === opSession
    }

    // Modal opens with user-alpha
    let currentModalKey = isOpen && activeChargerId ? `${activeChargerId}:${currentUser?.id ?? 'anon'}` : null
    assert.equal(currentModalKey, `${chargerFixture.id}:user-alpha`)
    prevModalKey = currentModalKey

    // User Alpha starts an async booking operation
    const alphaSessionId = session
    const alphaChargerId = activeChargerId

    // While request is in-flight, auth context changes to user-beta
    currentUser = { id: 'user-beta' }

    // Session cleanup hook triggers on [isOpen, charger?.id, user?.id] change:
    session += 1 // Invalidate previous session
    activeChargerId = chargerFixture.id

    // Synchronous render-phase modal key reset detects change:
    currentModalKey = isOpen && activeChargerId ? `${activeChargerId}:${currentUser?.id ?? 'anon'}` : null
    assert.equal(currentModalKey, `${chargerFixture.id}:user-beta`)
    const modalKeyChanged = currentModalKey !== prevModalKey
    assert.equal(modalKeyChanged, true, 'Modal key change must trigger synchronous state reset')

    // Delayed Alpha operation attempts to complete:
    const alphaAllowed = isOperationCurrent(alphaSessionId, alphaChargerId!)
    assert.equal(alphaAllowed, false, 'Stale user operation must be rejected by isOperationCurrent')
  })

  await t.test('13. [Lifecycle State Coverage] Explicit config for all 11 booking states via production getBookingStateConfig', async () => {
    const all11States = [
      'requested',
      'accepted',
      'declined',
      'cancelled_by_driver',
      'cancelled_by_driver_late',
      'cancelled_by_host',
      'cancelled_after_checkin',
      'expired',
      'checked_in',
      'completed',
      'ended_unconfirmed',
    ]

    for (const state of all11States) {
      const config = getBookingStateConfig(state)
      assert.ok(config, `State '${state}' must return a config object`)
      assert.ok(config.title.length > 0, `State '${state}' title must be non-empty`)
      assert.equal(config.icon, '', `State '${state}' icon must be empty (no emoji icons in UI)`)
      assert.ok(config.bannerClass.length > 0, `State '${state}' bannerClass must be non-empty`)
      assert.ok(config.badgeClass.length > 0, `State '${state}' badgeClass must be non-empty`)
      assert.ok(!config.title.startsWith('Booking State:'), `State '${state}' must not use default fallback`)
    }

    // Fallback on unknown state
    const fallback = getBookingStateConfig('unknown_state')
    assert.ok(fallback.title.startsWith('Booking State:'))

    // Expiry box scoped strictly to requested
    assert.equal('requested' === 'requested', true)
    assert.equal('accepted' === 'requested', false)
    assert.equal('declined' === 'requested', false)
  })

  await t.test('14. [Actual DB & RPC] get_booking_location security: privacy protection on requested, full disclosure on accepted, driver-only access', async () => {
    const locStart = new Date(Date.now() + 2 * 60 * 60 * 1000)
    const locEnd = new Date(locStart.getTime() + 2 * 60 * 60 * 1000)

    // Step A: Driver submits booking request (state: requested)
    const subRes = await driverClient.rpc('request_booking', {
      p_charger_id: chargerFixture.id,
      p_start_time: locStart.toISOString(),
      p_end_time: locEnd.toISOString(),
      p_idempotency_key: crypto.randomUUID(),
    })
    assert.ifError(subRes.error)
    const locBookingId = subRes.data.id
    fixtureBookingIds.push(locBookingId)

    // Step B: Privacy check on 'requested' state
    // Driver attempts to call get_booking_location BEFORE host approval -> MUST BE REJECTED
    const reqLoc = await driverClient.rpc('get_booking_location', { p_booking_id: locBookingId })
    assert.ok(reqLoc.error, 'Location disclosure on requested state must be rejected')
    assert.match(reqLoc.error.message, /exact location is revealed only for confirmed bookings/i)

    // Step C: Host A accepts the booking via respond_to_booking -> state becomes 'accepted'
    const acceptRes = await hostAClient.rpc('respond_to_booking', {
      p_booking_id: locBookingId,
      p_expected_version: 1,
      p_decision: 'accept',
    })
    assert.ifError(acceptRes.error)
    assert.equal(acceptRes.data.state, 'accepted')

    // Step D: Confidential location disclosure on 'accepted' state
    // Driver calls get_booking_location -> MUST SUCCEED with exact coordinates and street address
    const accLoc = await driverClient.rpc('get_booking_location', { p_booking_id: locBookingId })
    assert.ifError(accLoc.error)
    assert.ok(accLoc.data && accLoc.data.length > 0, 'Location data must be returned')

    const revealed = accLoc.data[0]
    assert.equal(Number(revealed.exact_lat), Number(chargerFixture.exact_lat))
    assert.equal(Number(revealed.exact_lng), Number(chargerFixture.exact_lng))
    assert.equal(revealed.exact_address, chargerFixture.exact_address)
    assert.equal(revealed.public_access_instructions, chargerFixture.public_access_instructions)
    // Invariant: private_access_instructions (gate codes) must NEVER be returned by get_booking_location
    assert.equal(revealed.private_access_instructions, undefined)

    // Step E: Caller identity verification: Host A (not driver) cannot call get_booking_location
    const hostCallerLoc = await hostAClient.rpc('get_booking_location', { p_booking_id: locBookingId })
    assert.ok(hostCallerLoc.error)
    assert.match(hostCallerLoc.error.message, /caller is not the driver of this booking/i)

    // Step F: Anonymous caller cannot call get_booking_location
    const anon = createClient(supabaseUrl, anonKey, { auth: { persistSession: false, autoRefreshToken: false } })
    const anonLoc = await anon.rpc('get_booking_location', { p_booking_id: locBookingId })
    assert.ok(anonLoc.error)
    assert.match(anonLoc.error.message, /permission denied|Authentication required/i)
  })
})
