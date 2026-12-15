/**
 * Teardown Verification Script
 * 
 * Verifies that all Phase 2B database objects are removed after running the rollback script.
 */

import { createClient } from '@supabase/supabase-js'

const url = process.env.TEST_SUPABASE_URL?.trim() ?? ''
const serviceRoleKey = process.env.TEST_SUPABASE_SERVICE_ROLE_KEY?.trim() ?? ''
const PRIMARY_PROJECT_ID = 'gpijwxrqblsvzqvfjrax'

if (!url || !serviceRoleKey) {
  console.error('Missing credentials')
  process.exit(1)
}

if (url.includes(PRIMARY_PROJECT_ID)) {
  console.error('FATAL: Refusing execution against primary project')
  process.exit(1)
}

const admin = createClient(url, serviceRoleKey, {
  auth: { persistSession: false, autoRefreshToken: false }
})

async function verify() {
  console.log('Verifying teardown of Phase 2B objects on disposable project...')

  // 1. Check chargers table
  const { error: chargersErr } = await admin.from('chargers').select('id').limit(1)
  const chargersRemoved = chargersErr !== null && chargersErr.code === 'PGRST205' // Table does not exist in schema cache
  console.log('public.chargers table removed:', chargersRemoved, chargersErr ? `(${chargersErr.message})` : '')

  // 2. Check public_chargers view
  const { error: viewErr } = await admin.from('public_chargers').select('id').limit(1)
  const viewRemoved = viewErr !== null && viewErr.code === 'PGRST205'
  console.log('public.public_chargers view removed:', viewRemoved, viewErr ? `(${viewErr.message})` : '')

  // 3. Check user_roles table
  const { error: rolesErr } = await admin.from('user_roles').select('user_id').limit(1)
  const rolesRemoved = rolesErr !== null && rolesErr.code === 'PGRST205'
  console.log('public.user_roles table removed:', rolesRemoved, rolesErr ? `(${rolesErr.message})` : '')

  // 4. Check create_charger_draft RPC
  const { error: rpcErr } = await admin.rpc('create_charger_draft', { p_name: 'test' } as any)
  const rpcRemoved = rpcErr !== null && (rpcErr.code === 'PGRST202' || rpcErr.message.includes('Could not find the function'))
  console.log('Phase 2B RPCs removed:', rpcRemoved, rpcErr ? `(${rpcErr.message})` : '')

  if (chargersRemoved && viewRemoved && rolesRemoved && rpcRemoved) {
    console.log('SUCCESS: All Phase 2B objects have been cleanly torn down.')
    process.exit(0)
  } else {
    console.error('FAILURE: Some objects still exist or returned unexpected errors.')
    process.exit(1)
  }
}

verify().catch(err => {
  console.error('Verification failed:', err)
  process.exit(1)
})
