/**
 * Test Account Provisioning Script
 * 
 * Safely provisions confirmed test users and assigns the reviewer role.
 * Only executes against the isolated disposable test project.
 */

import { createClient } from '@supabase/supabase-js'

const url = process.env.TEST_SUPABASE_URL?.trim() ?? ''
const serviceRoleKey = process.env.TEST_SUPABASE_SERVICE_ROLE_KEY?.trim() ?? ''
const PRIMARY_PROJECT_ID = 'gpijwxrqblsvzqvfjrax'

if (!url || !serviceRoleKey) {
  console.error('Missing TEST_SUPABASE_URL or TEST_SUPABASE_SERVICE_ROLE_KEY')
  process.exit(1)
}

if (url.includes(PRIMARY_PROJECT_ID)) {
  console.error('FATAL: Attempted execution against primary project!')
  process.exit(1)
}

const admin = createClient(url, serviceRoleKey, {
  auth: { persistSession: false, autoRefreshToken: false }
})

const accounts = [
  {
    role: 'host_a',
    email: process.env.TEST_HOST_A_EMAIL?.trim() ?? '',
    password: process.env.TEST_HOST_A_PASSWORD?.trim() ?? '',
    isReviewer: false
  },
  {
    role: 'host_b',
    email: process.env.TEST_HOST_B_EMAIL?.trim() ?? '',
    password: process.env.TEST_HOST_B_PASSWORD?.trim() ?? '',
    isReviewer: false
  },
  {
    role: 'reviewer',
    email: process.env.TEST_REVIEWER_EMAIL?.trim() ?? '',
    password: process.env.TEST_REVIEWER_PASSWORD?.trim() ?? '',
    isReviewer: true
  }
]

async function provision() {
  console.log('Connecting to disposable test project...')

  // Fetch existing users
  const { data: userList, error: listErr } = await admin.auth.admin.listUsers()
  if (listErr) {
    console.error('Failed to list existing users:', listErr.message)
    process.exit(1)
  }

  for (const acc of accounts) {
    if (!acc.email || !acc.password) {
      console.error(`Missing credentials for ${acc.role}`)
      process.exit(1)
    }

    let userId: string | null = null
    const existing = userList.users.find(u => u.email?.toLowerCase() === acc.email.toLowerCase())

    if (existing) {
      userId = existing.id
      // Update password to ensure it matches current .env.test.local
      const { error: updErr } = await admin.auth.admin.updateUserById(userId, {
        password: acc.password,
        email_confirm: true
      })
      if (updErr) {
        console.error(`Failed to update ${acc.role}:`, updErr.message)
        process.exit(1)
      }
      console.log(`Updated existing user: ${acc.role}`)
    } else {
      const { data: created, error: createErr } = await admin.auth.admin.createUser({
        email: acc.email,
        password: acc.password,
        email_confirm: true
      })
      if (createErr || !created.user) {
        console.error(`Failed to create ${acc.role}:`, createErr?.message)
        process.exit(1)
      }
      userId = created.user.id
      console.log(`Created confirmed user: ${acc.role}`)
    }

    if (acc.isReviewer && userId) {
      // Upsert into user_roles
      const { error: roleErr } = await admin.from('user_roles').upsert({
        user_id: userId,
        role: 'reviewer'
      }, { onConflict: 'user_id' })

      if (roleErr) {
        console.error(`Failed to assign reviewer role for ${acc.role}:`, roleErr.message)
        process.exit(1)
      }
      console.log(`Assigned reviewer role in public.user_roles`)
    }
  }

  console.log('All test accounts provisioned successfully.')
}

provision().catch(err => {
  console.error('Provisioning failed:', err)
  process.exit(1)
})
