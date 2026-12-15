import test from 'node:test'
import assert from 'node:assert/strict'
import { createClient } from '@supabase/supabase-js'

// Load environment variables
const supabaseUrl = process.env.TEST_SUPABASE_URL || ''
const anonKey = process.env.TEST_SUPABASE_ANON_KEY || ''
const serviceRoleKey = process.env.TEST_SUPABASE_SERVICE_ROLE_KEY || ''
const hostAEmail = process.env.TEST_HOST_A_EMAIL || ''
const hostAPassword = process.env.TEST_HOST_A_PASSWORD || ''
const hostBEmail = process.env.TEST_HOST_B_EMAIL || ''
const hostBPassword = process.env.TEST_HOST_B_PASSWORD || ''
const reviewerEmail = process.env.TEST_REVIEWER_EMAIL || ''
const reviewerPassword = process.env.TEST_REVIEWER_PASSWORD || ''

assert.ok(supabaseUrl.includes('virpoqjkfapsihebtplv'), 'Must target disposable test project')
assert.ok(!supabaseUrl.includes('gpijwxrqblsvzqvfjrax'), 'Must never target primary project')

const adminClient = createClient(supabaseUrl, serviceRoleKey, {
  auth: { persistSession: false, autoRefreshToken: false },
})

const hostAClient = createClient(supabaseUrl, anonKey)
const hostBClient = createClient(supabaseUrl, anonKey)
const reviewerClient = createClient(supabaseUrl, anonKey)

const createdChargerIds: string[] = []

test('Host Availability Management Verification Suite', async (t) => {
  // 1. Sign in Host A, Host B, and Reviewer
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
  assert.ok(revAuth.user, 'Reviewer must be authenticated')

  // Setup: Create an approved charger fixture for Host A
  const { data: chargerRes, error: cErr } = await adminClient
    .from('chargers')
    .insert({
      owner_id: hostAAuth.user.id,
      name: 'Host A Availability Test Wallbox',
      city: 'Islamabad',
      area: 'F-7/2',
      approx_lat: 33.72,
      approx_lng: 73.05,
      exact_lat: 33.721234,
      exact_lng: 73.054321,
      exact_address: 'House 99, Street 88, F-7/2',
      connector: 'Type 2',
      current_type: 'AC',
      power_kw: 22.0,
      access_type: 'public',
      pricing_currency: 'PKR',
      pricing_rate: 65.0,
      pricing_unit: 'kWh',
      public_access_instructions: 'Driveway bay 1',
      private_access_instructions: 'Gate lock code 5678',
      status: 'operational',
      state: 'approved',
      version: 1,
    })
    .select()
    .single()

  assert.ifError(cErr)
  assert.ok(chargerRes, 'Test charger must be created')
  const testChargerId = chargerRes.id
  createdChargerIds.push(testChargerId)

  // Also create a draft charger fixture to test non-approved rejection
  const { data: draftRes, error: dErr } = await adminClient
    .from('chargers')
    .insert({
      owner_id: hostAAuth.user.id,
      name: 'Host A Draft Charger Fixture',
      city: 'Islamabad',
      area: 'F-8',
      approx_lat: 33.71,
      approx_lng: 73.04,
      exact_lat: 33.711111,
      exact_lng: 73.044444,
      exact_address: 'House 5, Street 1, F-8/1',
      connector: 'Type 2',
      current_type: 'AC',
      power_kw: 11.0,
      access_type: 'public',
      pricing_currency: 'PKR',
      pricing_rate: 55.0,
      pricing_unit: 'kWh',
      status: 'operational',
      state: 'draft',
      version: 1,
    })
    .select()
    .single()

  assert.ifError(dErr)
  assert.ok(draftRes, 'Draft charger must be created')
  const draftChargerId = draftRes.id
  createdChargerIds.push(draftChargerId)

  let window1Id = ''
  let window2Id = ''

  await t.test('1. Reject availability creation on non-approved listing', async () => {
    const { error } = await hostAClient.rpc('set_charger_availability', {
      p_charger_id: draftChargerId,
      p_start_time: '2026-12-05T04:00:00.000Z',
      p_end_time: '2026-12-05T06:00:00.000Z',
    })
    assert.ok(error, 'Should reject availability creation for draft listing')
    assert.match(error.message, /Availability can only be scheduled for approved listings/i)
  })

  await t.test('2. Create window 1 and confirm reload persistence', async () => {
    // 09:00 to 12:00 PKT on 2026-12-05 (04:00 to 07:00 UTC)
    const startUtc = '2026-12-05T04:00:00.000Z'
    const endUtc = '2026-12-05T07:00:00.000Z'

    const { data, error } = await hostAClient.rpc('set_charger_availability', {
      p_charger_id: testChargerId,
      p_start_time: startUtc,
      p_end_time: endUtc,
    })
    assert.ifError(error)
    assert.ok(data?.success, 'Creation must succeed')
    assert.ok(data?.id, 'Returned window ID')
    window1Id = data.id

    // Confirm reload persistence via select
    const { data: fetched, error: fetchErr } = await hostAClient
      .from('charger_availability_windows')
      .select('*')
      .eq('id', window1Id)
      .single()

    assert.ifError(fetchErr)
    assert.equal(fetched.id, window1Id)
    assert.equal(fetched.charger_id, testChargerId)
    assert.equal(new Date(fetched.start_time).toISOString(), startUtc)
    assert.equal(new Date(fetched.end_time).toISOString(), endUtc)
  })

  await t.test('3. Reject overlapping window (exclusion violation 23P01)', async () => {
    // Overlapping: 10:00 to 13:00 PKT (05:00 to 08:00 UTC) overlaps 04:00-07:00 UTC
    const { error } = await hostAClient.rpc('set_charger_availability', {
      p_charger_id: testChargerId,
      p_start_time: '2026-12-05T05:00:00.000Z',
      p_end_time: '2026-12-05T08:00:00.000Z',
    })
    assert.ok(error, 'Should reject overlapping window')
    assert.ok(
      error.message.includes('availability_no_overlapping_windows') ||
      error.message.includes('overlaps with an existing window') ||
      error.code === '23P01',
      `Expected exclusion violation, got: ${error.message}`
    )
  })

  await t.test('4. Accept adjacent window (boundary touch without overlap)', async () => {
    // Adjacent: exactly 12:00 to 15:00 PKT (07:00 to 10:00 UTC)
    const startUtc = '2026-12-05T07:00:00.000Z'
    const endUtc = '2026-12-05T10:00:00.000Z'

    const { data, error } = await hostAClient.rpc('set_charger_availability', {
      p_charger_id: testChargerId,
      p_start_time: startUtc,
      p_end_time: endUtc,
    })
    assert.ifError(error)
    assert.ok(data?.success, 'Adjacent window must succeed')
    assert.ok(data?.id, 'Returned window ID')
    window2Id = data.id

    // Check that both windows exist for the charger
    const { data: allWins, error: wErr } = await hostAClient
      .from('charger_availability_windows')
      .select('*')
      .eq('charger_id', testChargerId)
      .order('start_time', { ascending: true })

    assert.ifError(wErr)
    assert.equal(allWins?.length, 2, 'Should have exactly 2 availability windows')
  })

  await t.test('5. Remove an unreserved window', async () => {
    const { data, error } = await hostAClient.rpc('remove_charger_availability', {
      p_window_id: window1Id,
    })
    assert.ifError(error)
    assert.ok(data?.success, 'Removal of unreserved window must succeed')

    // Confirm window 1 is gone, window 2 remains
    const { data: w1Check } = await hostAClient
      .from('charger_availability_windows')
      .select('id')
      .eq('id', window1Id)

    assert.equal(w1Check?.length, 0, 'Window 1 must be removed')

    const { data: w2Check } = await hostAClient
      .from('charger_availability_windows')
      .select('id')
      .eq('id', window2Id)

    assert.equal(w2Check?.length, 1, 'Window 2 must remain intact')
  })

  await t.test('6. Confirm another host (Host B) cannot manage Host A availability', async () => {
    // Host B attempts to add window to Host A's charger
    const { error: bAddErr } = await hostBClient.rpc('set_charger_availability', {
      p_charger_id: testChargerId,
      p_start_time: '2026-12-06T04:00:00.000Z',
      p_end_time: '2026-12-06T06:00:00.000Z',
    })
    assert.ok(bAddErr, 'Host B must not be able to add availability to Host A charger')
    assert.match(bAddErr.message, /Access denied: you do not own this charger/i)

    // Host B attempts to remove Host A's window 2
    const { error: bRemErr } = await hostBClient.rpc('remove_charger_availability', {
      p_window_id: window2Id,
    })
    assert.ok(bRemErr, 'Host B must not be able to remove Host A window')
    assert.match(bRemErr.message, /Access denied/i)
  })

  // Cleanup fixtures
  await t.test('Cleanup: Targeted removal of test fixtures', async () => {
    if (createdChargerIds.length > 0) {
      // Delete availability windows
      await adminClient.from('charger_availability_windows').delete().in('charger_id', createdChargerIds)
      // Delete test chargers
      await adminClient.from('chargers').delete().in('id', createdChargerIds)
    }

    // Verify 0 test chargers remain
    const { data: remaining } = await adminClient.from('chargers').select('id').in('id', createdChargerIds)
    assert.equal(remaining?.length, 0, 'All test fixtures must be cleaned')

    // Verify pre-existing records intact
    const { data: preExisting } = await adminClient
      .from('chargers')
      .select('id')
      .in('id', ['a829b7cd-ab43-44c3-b182-87073490c2c8', 'bcfe2e68-b929-4406-8377-bfd2aca09179'])

    assert.equal(preExisting?.length, 2, 'Pre-existing chargers must remain intact')
  })
})
