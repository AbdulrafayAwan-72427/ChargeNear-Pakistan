import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { spawn, type ChildProcess } from 'node:child_process'
import { createClient } from '@supabase/supabase-js'

const supabaseUrl = (process.env.TEST_SUPABASE_URL || '').trim()
const anonKey = (process.env.TEST_SUPABASE_ANON_KEY || '').trim()
const serviceRoleKey = (process.env.TEST_SUPABASE_SERVICE_ROLE_KEY || '').trim()

if (process.env.ALLOW_DISPOSABLE_TEST_MUTATIONS !== 'true') {
  throw new Error('ALLOW_DISPOSABLE_TEST_MUTATIONS="true" is required.')
}
assert.ok(supabaseUrl.includes('virpoqjkfapsihebtplv'), 'Must target disposable test project')
assert.ok(!supabaseUrl.includes('gpijwxrqblsvzqvfjrax'), 'Must never target primary project')

const adminClient = createClient(supabaseUrl, serviceRoleKey, {
  auth: { autoRefreshToken: false, persistSession: false },
})

const CHROME_PATH = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'
const VITE_PORT = 5179
const CDP_PORT = 9229
const BASE_URL = `http://localhost:${VITE_PORT}`

interface CdpTraceEntry {
  scenario: string
  timestamp: string
  type: 'network_request' | 'network_response' | 'dom_assertion' | 'storage_assertion' | 'console' | 'step'
  detail: unknown
}

class CdpClient {
  private ws: WebSocket
  private nextId = 1
  private pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>()
  private listeners = new Map<string, Array<(params: unknown) => void>>()

  constructor(wsUrl: string) {
    this.ws = new WebSocket(wsUrl)
  }

  async connect(): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      this.ws.addEventListener('open', () => resolve(), { once: true })
      this.ws.addEventListener('error', () => reject(new Error('CDP WebSocket connection failed')), { once: true })
    })
    this.ws.addEventListener('message', (event) => {
      const msg = JSON.parse(String(event.data)) as {
        id?: number
        method?: string
        params?: unknown
        result?: unknown
        error?: { message: string }
      }
      if (typeof msg.id === 'number') {
        const p = this.pending.get(msg.id)
        if (p) {
          this.pending.delete(msg.id)
          if (msg.error) p.reject(new Error(msg.error.message))
          else p.resolve(msg.result)
        }
      } else if (msg.method) {
        const handlers = this.listeners.get(msg.method) || []
        for (const h of handlers) h(msg.params)
      }
    })
  }

  on(method: string, handler: (params: unknown) => void): void {
    const arr = this.listeners.get(method) || []
    arr.push(handler)
    this.listeners.set(method, arr)
  }

  async send(method: string, params: Record<string, unknown> = {}): Promise<unknown> {
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      this.ws.send(JSON.stringify({ id, method, params }))
    })
  }

  async evaluate<T = unknown>(expression: string): Promise<T> {
    const res = (await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    })) as { result?: { value?: T }; exceptionDetails?: { text?: string; exception?: { description?: string } } }
    if (res.exceptionDetails) {
      throw new Error(
        `CDP evaluate error: ${res.exceptionDetails.exception?.description || res.exceptionDetails.text || 'unknown'}`
      )
    }
    return res.result?.value as T
  }

  close(): void {
    this.ws.close()
  }
}

async function waitForHttp(url: string, timeoutMs = 20000): Promise<void> {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    try {
      const r = await fetch(url)
      if (r.ok) return
    } catch {}
    await new Promise((r) => setTimeout(r, 250))
  }
  throw new Error(`Timed out waiting for ${url}`)
}

async function waitForCondition(fn: () => Promise<boolean>, timeoutMs = 15000, label = 'condition'): Promise<void> {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    if (await fn()) return
    await new Promise((r) => setTimeout(r, 200))
  }
  throw new Error(`Timed out waiting for ${label}`)
}

function toPktInputValue(iso: string): string {
  const dt = new Date(iso)
  const pktMs = dt.getTime() + 5 * 60 * 60 * 1000
  const pkt = new Date(pktMs)
  const yyyy = pkt.getUTCFullYear()
  const mm = String(pkt.getUTCMonth() + 1).padStart(2, '0')
  const dd = String(pkt.getUTCDate()).padStart(2, '0')
  const hh = String(pkt.getUTCHours()).padStart(2, '0')
  const mi = String(pkt.getUTCMinutes()).padStart(2, '0')
  return `${yyyy}-${mm}-${dd}T${hh}:${mi}`
}

test('Driver Booking Flow — Executable Headless Chrome CDP Browser Verification', async () => {
  assert.ok(fs.existsSync(CHROME_PATH), `Chrome executable not found at ${CHROME_PATH}`)

  const traces: CdpTraceEntry[] = []
  let currentScenario = 'setup'
  const record = (type: CdpTraceEntry['type'], detail: unknown) => {
    traces.push({ scenario: currentScenario, timestamp: new Date().toISOString(), type, detail })
    if (type !== 'network_request') console.log(`[CDP:${currentScenario}] ${type}:`, JSON.stringify(detail))
  }

  const runId = crypto.randomUUID().slice(0, 8)
  const hostEmail = `cdp_host_${runId}@test.local`
  const driverAEmail = `cdp_driver_a_${runId}@test.local`
  const driverBEmail = `cdp_driver_b_${runId}@test.local`
  const password = 'Password123!'

  let hostId = ''
  let driverAId = ''
  let driverBId = ''
  let charger1Id = ''
  let charger2Id = ''
  const createdBookingIds: string[] = []

  let viteProc: ChildProcess | null = null
  let chromeProc: ChildProcess | null = null
  let cdp: CdpClient | null = null
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cn-cdp-'))

  try {
    // 1. Create disposable users & chargers in virpoqjkfapsihebtplv
    const { data: hostUser, error: hostErr } = await adminClient.auth.admin.createUser({
      email: hostEmail,
      password,
      email_confirm: true,
    })
    assert.ifError(hostErr)
    hostId = hostUser.user.id

    const { data: dAUser, error: dAErr } = await adminClient.auth.admin.createUser({
      email: driverAEmail,
      password,
      email_confirm: true,
    })
    assert.ifError(dAErr)
    driverAId = dAUser.user.id

    const { data: dBUser, error: dBErr } = await adminClient.auth.admin.createUser({
      email: driverBEmail,
      password,
      email_confirm: true,
    })
    assert.ifError(dBErr)
    driverBId = dBUser.user.id

    const { data: c1, error: c1Err } = await adminClient
      .from('chargers')
      .insert({
        owner_id: hostId,
        name: `CDP Test Charger 1 (${runId})`,
        city: 'Islamabad',
        area: 'F-8/3',
        exact_address: 'House 42, CDP Street, F-8/3, Islamabad',
        exact_lat: 33.712345,
        exact_lng: 73.045678,
        approx_lat: 33.71,
        approx_lng: 73.04,
        connector: 'Type 2',
        current_type: 'AC',
        access_type: 'public',
        power_kw: 7.4,
        pricing_currency: 'PKR',
        pricing_rate: 100,
        pricing_unit: 'hour',
        public_access_instructions: 'Public gate access',
        private_access_instructions: 'SECRET_PIN_9988_DO_NOT_LEAK',
        state: 'approved',
        status: 'operational',
        version: 1,
      })
      .select('id')
      .single()
    assert.ifError(c1Err)
    charger1Id = c1.id

    const { data: c2, error: c2Err } = await adminClient
      .from('chargers')
      .insert({
        owner_id: hostId,
        name: `CDP Empty Window Charger (${runId})`,
        city: 'Islamabad',
        area: 'F-6/1',
        exact_address: 'House 99, F-6/1, Islamabad',
        exact_lat: 33.722345,
        exact_lng: 73.055678,
        approx_lat: 33.72,
        approx_lng: 73.05,
        connector: 'CCS2',
        current_type: 'DC',
        access_type: 'public',
        power_kw: 22,
        pricing_currency: 'PKR',
        pricing_rate: 150,
        pricing_unit: 'hour',
        state: 'approved',
        status: 'operational',
        version: 1,
      })
      .select('id')
      .single()
    assert.ifError(c2Err)
    charger2Id = c2.id

    const now = Date.now()
    const winStart = new Date(now + 60 * 60 * 1000).toISOString()
    const winEnd = new Date(now + 8 * 60 * 60 * 1000).toISOString()
    const { error: winErr } = await adminClient.from('charger_availability_windows').insert({
      charger_id: charger1Id,
      start_time: winStart,
      end_time: winEnd,
    })
    assert.ifError(winErr)

    // 2. Start Vite dev server pointed strictly at disposable test DB
    const projectRoot = process.cwd()
    viteProc = spawn(
      process.execPath,
      [path.join(projectRoot, 'node_modules', 'vite', 'bin', 'vite.js'), '--port', String(VITE_PORT), '--strictPort'],
      {
        cwd: projectRoot,
        env: {
          ...process.env,
          VITE_SUPABASE_URL: supabaseUrl,
          VITE_SUPABASE_ANON_KEY: anonKey,
          VITE_IS_TEST_BACKEND: 'true',
          VITE_BACKEND_NAME: 'Disposable Test Backend',
        },
        stdio: 'ignore',
      }
    )
    await waitForHttp(BASE_URL, 25000)
    record('step', `Vite dev server started on ${BASE_URL}`)

    // 3. Launch headless Chrome with CDP
    chromeProc = spawn(
      CHROME_PATH,
      [
        `--remote-debugging-port=${CDP_PORT}`,
        `--user-data-dir=${userDataDir}`,
        '--headless=new',
        '--no-sandbox',
        '--disable-gpu',
        '--window-size=1280,900',
        'about:blank',
      ],
      { stdio: 'ignore' }
    )

    await waitForHttp(`http://127.0.0.1:${CDP_PORT}/json/list`, 15000)
    const targetsRes = await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)
    const targets = (await targetsRes.json()) as Array<{ type: string; webSocketDebuggerUrl: string }>
    const pageTarget = targets.find((t) => t.type === 'page')
    assert.ok(pageTarget?.webSocketDebuggerUrl, 'CDP page target must exist')

    cdp = new CdpClient(pageTarget.webSocketDebuggerUrl)
    await cdp.connect()
    await cdp.send('Page.enable')
    await cdp.send('Runtime.enable')
    await cdp.send('Network.enable')

    const rpcRequests: Array<{ url: string; postData?: string; scenario: string }> = []
    const finishedRequestIds = new Set<string>()
    cdp.on('Network.requestWillBeSent', (raw) => {
      const p = raw as { request?: { url?: string; method?: string; postData?: string } }
      const url = p.request?.url || ''
      if (url.includes('supabase.co/rest/v1/rpc/') || url.includes('charger_availability_windows')) {
        const entry = { url, method: p.request?.method, postData: p.request?.postData, scenario: currentScenario }
        if (url.includes('/rpc/request_booking')) {
          rpcRequests.push({ url, postData: p.request?.postData, scenario: currentScenario })
        }
        record('network_request', entry)
      }
    })
    cdp.on('Network.loadingFinished', (raw) => {
      const p = raw as { requestId?: string }
      if (p.requestId) finishedRequestIds.add(p.requestId)
    })

    // ── SCENARIO A: Deep-link /?charger=...&book=true & /map fallback ──────────
    currentScenario = 'deep_link_and_auth_redirect'
    await cdp.send('Page.navigate', { url: `${BASE_URL}/?charger=${charger1Id}&book=true` })
    await waitForCondition(async () => {
      const href = await cdp!.evaluate<string>('window.location.href')
      return href.includes('/signin') && href.includes('redirect=')
    }, 15000, 'redirect to /signin')
    const signinHref = await cdp.evaluate<string>('window.location.href')
    record('dom_assertion', { redirectedTo: signinHref })
    assert.ok(signinHref.includes('/signin?redirect='), 'Signed-out deep-link must redirect to /signin?redirect=...')

    // Sign in as Driver A via UI
    await waitForCondition(async () => {
      return await cdp!.evaluate<boolean>('Boolean(document.querySelector("input[type=email]"))')
    }, 10000, 'signin email input')
    await cdp.evaluate(`(() => {
      const setVal = (sel, val) => {
        const el = document.querySelector(sel);
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
        setter.call(el, val);
        el.dispatchEvent(new Event('input', { bubbles: true }));
      };
      setVal('input[type="email"]', ${JSON.stringify(driverAEmail)});
      setVal('input[type="password"]', ${JSON.stringify(password)});
      document.querySelector('form button[type="submit"]').click();
    })()`)

    await waitForCondition(async () => {
      return await cdp!.evaluate<boolean>(
        'Boolean(document.querySelector("[role=dialog]") && document.body.textContent.includes("Select Your Charging Timeslot"))'
      )
    }, 15000, 'BookingRequestModal opens after deep-link sign-in')
    record('dom_assertion', 'BookingRequestModal opened automatically for deep-linked charger after sign-in')

    // Verify /map route behavior (not a declared route -> Router redirects * to /)
    await cdp.send('Page.navigate', { url: `${BASE_URL}/map` })
    await waitForCondition(async () => {
      const p = await cdp!.evaluate<string>('window.location.pathname')
      return p === '/'
    }, 10000, '/map fallback to /')
    record('dom_assertion', '/map navigates to / via catch-all route in App.tsx')

    // ── SCENARIO B: Empty Availability Windows ────────────────────────────────
    currentScenario = 'empty_availability_windows'
    await cdp.send('Page.navigate', { url: `${BASE_URL}/?charger=${charger2Id}&book=true` })
    await waitForCondition(async () => {
      return await cdp!.evaluate<boolean>(
        'Boolean(document.body?.textContent?.includes("No upcoming availability windows published"))'
      )
    }, 15000, 'empty availability banner')
    const submitDisabled = await cdp.evaluate<boolean>(
      'Boolean(document.querySelector("[role=dialog] form button[type=submit]")?.disabled)'
    )
    assert.equal(submitDisabled, true, 'Submit button must be disabled when availability windows are empty')
    record('dom_assertion', { emptyAvailabilityRendered: true, submitDisabled })

    // ── SCENARIO C: Edit & Reopen Mismatch (Zero New UUID / Zero RPC) ──────────
    currentScenario = 'edit_and_reopen_mismatch_fail_closed'
    const pendingStart = new Date(now + 2 * 60 * 60 * 1000).toISOString()
    const pendingEnd = new Date(now + 3 * 60 * 60 * 1000).toISOString()
    const pendingKey = crypto.randomUUID()
    const storageKey = `cn_unresolved_booking:${driverAId}:${charger1Id}:${pendingStart}:${pendingEnd}`
    const pendingRecord = {
      userId: driverAId,
      chargerId: charger1Id,
      startUtc: pendingStart,
      endUtc: pendingEnd,
      idempotencyKey: pendingKey,
      createdAt: Date.now(),
    }

    await cdp.evaluate(`sessionStorage.setItem(${JSON.stringify(storageKey)}, ${JSON.stringify(JSON.stringify(pendingRecord))})`)
    await cdp.send('Page.navigate', { url: `${BASE_URL}/?charger=${charger1Id}&book=true` })
    await waitForCondition(async () => {
      return await cdp!.evaluate<boolean>(
        'Boolean(document.body?.textContent?.includes("Unresolved Booking Request Found")) && !document.querySelector("[role=dialog] form button[type=submit]")?.disabled'
      )
    }, 15000, 'unresolved discovery banner and enabled submit')

    const rpcCountBeforeEdit = rpcRequests.length
    const editedStartLocal = toPktInputValue(new Date(now + 2.5 * 60 * 60 * 1000).toISOString())
    await cdp.evaluate(`(() => {
      const el = document.getElementById('booking-start-time');
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      setter.call(el, ${JSON.stringify(editedStartLocal)});
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    })()`)
    await new Promise((r) => setTimeout(r, 100))
    await cdp.evaluate(`document.querySelector('[role="dialog"] form button[type="submit"]').click()`)

    await waitForCondition(async () => {
      return await cdp!.evaluate<boolean>('document.body.innerText.includes("unresolved booking request")')
    }, 5000, 'fail-closed edit mismatch error')
    assert.equal(rpcRequests.length, rpcCountBeforeEdit, 'Edit mismatch must trigger ZERO request_booking RPC calls')

    const storedAfterEdit = await cdp.evaluate<string | null>(`sessionStorage.getItem(${JSON.stringify(storageKey)})`)
    assert.ok(storedAfterEdit && JSON.parse(storedAfterEdit).idempotencyKey === pendingKey, 'Original pending record must be preserved')
    const allKeysAfterEdit = await cdp.evaluate<string[]>('Object.keys(sessionStorage).filter(k => k.startsWith("cn_unresolved_booking:"))')
    assert.equal(allKeysAfterEdit.length, 1, 'No fresh idempotency key may be written to sessionStorage on mismatch')
    record('storage_assertion', { editMismatchBlocked: true, rpcCalls: 0, storedKeys: allKeysAfterEdit })

    // Close & Reopen bypass attempt
    await cdp.evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`)
    await waitForCondition(async () => !(await cdp!.evaluate<boolean>('Boolean(document.querySelector("[role=dialog]"))')), 5000, 'modal closed')
    await cdp.send('Page.navigate', { url: `${BASE_URL}/?charger=${charger1Id}&book=true` })
    await waitForCondition(async () => {
      return await cdp!.evaluate<boolean>(
        'Boolean(document.body?.textContent?.includes("Select Your Charging Timeslot")) && !document.querySelector("[role=dialog] form button[type=submit]")?.disabled'
      )
    }, 15000, 'modal reopened with enabled submit')

    await cdp.evaluate(`(() => {
      const el = document.getElementById('booking-start-time');
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      setter.call(el, ${JSON.stringify(editedStartLocal)});
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    })()`)
    await new Promise((r) => setTimeout(r, 100))
    await cdp.evaluate(`document.querySelector('[role="dialog"] form button[type="submit"]').click()`)
    await waitForCondition(async () => {
      return await cdp!.evaluate<boolean>('document.body.innerText.includes("unresolved booking request")')
    }, 5000, 'fail-closed reopen mismatch error')
    assert.equal(rpcRequests.length, rpcCountBeforeEdit, 'Reopen mismatch must trigger ZERO request_booking RPC calls')
    record('dom_assertion', { reopenMismatchBlocked: true, rpcCalls: 0 })

    // Clear staged unresolved request, then verify malformed stored record in browser UI fails closed
    await cdp.evaluate(`sessionStorage.removeItem(${JSON.stringify(storageKey)})`)
    // Verify invalid JSON & null primitive in browser sessionStorage fail closed with 0 RPC calls
    const corruptJsonKey = `cn_unresolved_booking:${driverAId}:${charger1Id}:${pendingStart}:corrupt`
    await cdp.evaluate(`sessionStorage.setItem(${JSON.stringify(corruptJsonKey)}, "{broken-json")`)
    await cdp.evaluate(`document.querySelector('[role="dialog"] form button[type="submit"]').click()`)
    await waitForCondition(async () => {
      return await cdp!.evaluate<boolean>('Boolean(document.body?.textContent?.includes("Malformed unresolved booking record"))')
    }, 5000, 'fail-closed invalid JSON error')
    assert.equal(rpcRequests.length, rpcCountBeforeEdit, 'Invalid JSON in storage must trigger ZERO request_booking RPC calls')
    assert.equal(await cdp.evaluate<string | null>(`sessionStorage.getItem(${JSON.stringify(corruptJsonKey)})`), '{broken-json')
    await cdp.evaluate(`sessionStorage.removeItem(${JSON.stringify(corruptJsonKey)})`)

    await cdp.evaluate(`sessionStorage.setItem(${JSON.stringify(corruptJsonKey)}, "null")`)
    await cdp.evaluate(`document.querySelector('[role="dialog"] form button[type="submit"]').click()`)
    await waitForCondition(async () => {
      return await cdp!.evaluate<boolean>('Boolean(document.body?.textContent?.includes("Malformed unresolved booking record"))')
    }, 5000, 'fail-closed null primitive error')
    assert.equal(rpcRequests.length, rpcCountBeforeEdit, 'Null primitive in storage must trigger ZERO request_booking RPC calls')
    assert.equal(await cdp.evaluate<string | null>(`sessionStorage.getItem(${JSON.stringify(corruptJsonKey)})`), 'null')
    await cdp.evaluate(`sessionStorage.removeItem(${JSON.stringify(corruptJsonKey)})`)

    // Verify malformed banner recovery action ("Recover previous request") does NOT throw and fails closed
    const malformedKey = `cn_unresolved_booking:${driverAId}:${charger1Id}:not-a-date:bad-end`
    const malformedRec = {
      userId: driverAId,
      chargerId: charger1Id,
      startUtc: 'not-a-date',
      endUtc: 'bad-end',
      idempotencyKey: 'not-a-uuid',
      createdAt: Date.now(),
    }
    await cdp.evaluate(`sessionStorage.setItem(${JSON.stringify(malformedKey)}, ${JSON.stringify(JSON.stringify(malformedRec))})`)
    await cdp.send('Page.navigate', { url: `${BASE_URL}/?charger=${charger1Id}&book=true` })
    await waitForCondition(async () => {
      return await cdp!.evaluate<boolean>('Boolean(document.body?.textContent?.includes("Recover previous request"))')
    }, 15000, 'malformed recovery banner rendered')
    await cdp.evaluate(`(() => {
      const btns = Array.from(document.querySelectorAll('[role="dialog"] button'));
      btns.find(b => b.textContent.includes('Recover previous request')).click();
    })()`)
    await waitForCondition(async () => {
      return await cdp!.evaluate<boolean>(
        'Boolean(document.body?.textContent?.includes("Invalid date or time provided") || document.body?.textContent?.includes("Malformed unresolved booking record"))'
      )
    }, 5000, 'malformed banner recovery action failed closed without throwing')
    assert.equal(rpcRequests.length, rpcCountBeforeEdit, 'Malformed banner recovery must trigger ZERO request_booking RPC calls')
    const retainedMalformedBrowser = await cdp.evaluate<string | null>(`sessionStorage.getItem(${JSON.stringify(malformedKey)})`)
    assert.ok(retainedMalformedBrowser, 'Malformed stored record must be retained in sessionStorage without cleanup')
    record('storage_assertion', { invalidJsonBlocked: true, nullPrimitiveBlocked: true, malformedBannerRecoverySafe: true, rpcCalls: 0, retained: true })
    await cdp.evaluate(`sessionStorage.removeItem(${JSON.stringify(malformedKey)})`)

    // Verify browser read exception (getItem throws) fails closed with 0 RPC and no replacement keys
    const readProbeKey = `cn_unresolved_booking:${driverAId}:${charger1Id}:probe`
    await cdp.evaluate(`sessionStorage.setItem(${JSON.stringify(readProbeKey)}, "{}")`)
    await cdp.evaluate(`(() => {
      window.__origGetItem = Storage.prototype.getItem;
      Storage.prototype.getItem = function(k) {
        if (typeof k === 'string' && k.startsWith('cn_unresolved_booking:')) {
          throw new Error('BrowserReadFailure');
        }
        return window.__origGetItem.call(this, k);
      };
    })()`)
    // Set valid times in UI and submit
    const validWinStartLocal = toPktInputValue(new Date(now + 2 * 60 * 60 * 1000).toISOString())
    const validWinEndLocal = toPktInputValue(new Date(now + 3 * 60 * 60 * 1000).toISOString())
    await cdp.evaluate(`(() => {
      const setVal = (id, val) => {
        const el = document.getElementById(id);
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
        setter.call(el, val);
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
      };
      setVal('booking-start-time', ${JSON.stringify(validWinStartLocal)});
      setVal('booking-end-time', ${JSON.stringify(validWinEndLocal)});
    })()`)
    await new Promise((r) => setTimeout(r, 100))
    await waitForCondition(
      async () => await cdp!.evaluate<boolean>('!document.querySelector("[role=dialog] form button[type=submit]")?.disabled'),
      10000,
      'submit enabled before read exception test'
    )
    await cdp.evaluate(`document.querySelector('[role="dialog"] form button[type="submit"]').click()`)
    await waitForCondition(async () => {
      return await cdp!.evaluate<boolean>('Boolean(document.body?.textContent?.includes("BrowserReadFailure"))')
    }, 5000, 'browser read exception fail-closed error')
    assert.equal(rpcRequests.length, rpcCountBeforeEdit, 'Browser read exception must trigger ZERO request_booking RPC calls')
    await cdp.evaluate(`(() => { Storage.prototype.getItem = window.__origGetItem; delete window.__origGetItem; sessionStorage.removeItem(${JSON.stringify(readProbeKey)}); })()`)
    const keysAfterReadErr = await cdp.evaluate<string[]>('Object.keys(sessionStorage).filter(k => k.startsWith("cn_unresolved_booking:"))')
    assert.equal(keysAfterReadErr.length, 0, 'No replacement keys written on read failure')

    // Verify browser write exception (setItem throws) fails closed with 0 RPC and no replacement keys
    await cdp.evaluate(`(() => {
      window.__origSetItem = Storage.prototype.setItem;
      Storage.prototype.setItem = function(k, v) {
        if (typeof k === 'string' && k.startsWith('cn_unresolved_booking:')) {
          throw new Error('QuotaExceededError');
        }
        return window.__origSetItem.call(this, k, v);
      };
    })()`)
    await cdp.evaluate(`document.querySelector('[role="dialog"] form button[type="submit"]').click()`)
    await waitForCondition(async () => {
      return await cdp!.evaluate<boolean>('Boolean(document.body?.textContent?.includes("QuotaExceededError"))')
    }, 5000, 'browser write exception fail-closed error')
    assert.equal(rpcRequests.length, rpcCountBeforeEdit, 'Browser write exception must trigger ZERO request_booking RPC calls')
    await cdp.evaluate(`(() => { Storage.prototype.setItem = window.__origSetItem; delete window.__origSetItem; })()`)
    const keysAfterWriteErr = await cdp.evaluate<string[]>('Object.keys(sessionStorage).filter(k => k.startsWith("cn_unresolved_booking:"))')
    assert.equal(keysAfterWriteErr.length, 0, 'No replacement keys written on setItem failure')

    // Verify browser canonical-equivalent alias conflict (Z vs +05:00 with distinct UUIDs) fails closed with 0 RPC
    const aliasZStart = new Date(now + 2 * 60 * 60 * 1000).toISOString()
    const aliasZEnd = new Date(now + 3 * 60 * 60 * 1000).toISOString()
    const aliasPktStart = aliasZStart.replace('Z', '+00:00') // canonical-equivalent string
    const aliasPktEnd = aliasZEnd.replace('Z', '+00:00')
    const aliasKey1 = `cn_unresolved_booking:${driverAId}:${charger1Id}:${aliasZStart}:${aliasZEnd}`
    const aliasKey2 = `cn_unresolved_booking:${driverAId}:${charger1Id}:${aliasPktStart}:${aliasPktEnd}`
    await cdp.evaluate(`(() => {
      sessionStorage.setItem(${JSON.stringify(aliasKey1)}, ${JSON.stringify(JSON.stringify({
        userId: driverAId, chargerId: charger1Id, startUtc: aliasZStart, endUtc: aliasZEnd,
        idempotencyKey: crypto.randomUUID(), createdAt: Date.now()
      }))});
      sessionStorage.setItem(${JSON.stringify(aliasKey2)}, ${JSON.stringify(JSON.stringify({
        userId: driverAId, chargerId: charger1Id, startUtc: aliasPktStart, endUtc: aliasPktEnd,
        idempotencyKey: crypto.randomUUID(), createdAt: Date.now()
      }))});
    })()`)
    await cdp.evaluate(`document.querySelector('[role="dialog"] form button[type="submit"]').click()`)
    await waitForCondition(async () => {
      return await cdp!.evaluate<boolean>('Boolean(document.body?.textContent?.includes("Ambiguous duplicate unresolved booking records"))')
    }, 5000, 'browser canonical alias conflict fail-closed error')
    assert.equal(rpcRequests.length, rpcCountBeforeEdit, 'Canonical alias conflict must trigger ZERO request_booking RPC calls')
    const keysAfterAlias = await cdp.evaluate<string[]>('Object.keys(sessionStorage).filter(k => k.startsWith("cn_unresolved_booking:"))')
    assert.equal(keysAfterAlias.length, 2, 'Both ambiguous alias records must be retained')
    await cdp.evaluate(`(() => { sessionStorage.removeItem(${JSON.stringify(aliasKey1)}); sessionStorage.removeItem(${JSON.stringify(aliasKey2)}); })()`)
    record('storage_assertion', { browserReadExceptionBlocked: true, browserWriteExceptionBlocked: true, browserCanonicalAliasBlocked: true, rpcCalls: 0 })

    // ── SCENARIO D: Same-ID Refresh Selection Preservation ────────────────────
    currentScenario = 'same_id_refresh_selection_preservation'
    const customStartLocal = toPktInputValue(new Date(now + 2 * 60 * 60 * 1000).toISOString())
    const customEndLocal = toPktInputValue(new Date(now + 4 * 60 * 60 * 1000).toISOString())
    await cdp.evaluate(`(() => {
      const setVal = (id, val) => {
        const el = document.getElementById(id);
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
        setter.call(el, val);
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
      };
      setVal('booking-start-time', ${JSON.stringify(customStartLocal)});
      setVal('booking-end-time', ${JSON.stringify(customEndLocal)});
    })()`)
    // Trigger window refresh via clicking Refresh button if present, or verify values persist after async tick
    await cdp.evaluate(`(() => {
      const btns = Array.from(document.querySelectorAll('[role="dialog"] button'));
      const refreshBtn = btns.find(b => b.textContent && b.textContent.toLowerCase().includes('refresh'));
      if (refreshBtn) refreshBtn.click();
    })()`)
    await new Promise((r) => setTimeout(r, 800))
    const preservedStart = await cdp.evaluate<string>('document.getElementById("booking-start-time")?.value')
    const preservedEnd = await cdp.evaluate<string>('document.getElementById("booking-end-time")?.value')
    assert.equal(preservedStart, customStartLocal, 'Custom start time must be preserved across window refresh')
    assert.equal(preservedEnd, customEndLocal, 'Custom end time must be preserved across window refresh')
    record('dom_assertion', { preservedStart, preservedEnd })

    // ── SCENARIO E: Delayed Close Session Invalidation (Deterministic Fetch Interception) ─
    currentScenario = 'delayed_close_session_invalidation'
    let pausedFetchId: string | null = null
    let pausedNetworkId: string | null = null
    cdp.on('Fetch.requestPaused', (raw) => {
      const p = raw as { requestId: string; networkId?: string; request?: { url?: string; method?: string } }
      if (p.request?.url?.includes('request_booking')) {
        if (p.request.method === 'OPTIONS') {
          void cdp!.send('Fetch.continueResponse', { requestId: p.requestId })
          return
        }
        pausedFetchId = p.requestId
        pausedNetworkId = p.networkId || null
      }
    })
    await cdp.send('Fetch.enable', {
      patterns: [{ urlPattern: '*request_booking*', requestStage: 'Response' }],
    })

    // Ensure submit button is enabled after Scenario D refresh before clicking Submit
    await waitForCondition(
      async () => await cdp!.evaluate<boolean>('!document.querySelector("[role=dialog] form button[type=submit]")?.disabled'),
      10000,
      'submit enabled in Scenario E'
    )
    // Click Submit and wait deterministically until /rpc/request_booking response is paused in-flight
    await cdp.evaluate(`document.querySelector('[role="dialog"] form button[type="submit"]').click()`)
    await waitForCondition(async () => pausedFetchId !== null, 15000, 'request_booking response paused via CDP Fetch')

    // While RPC response is deterministically paused in-flight, press real Escape key via CDP Input.dispatchKeyEvent
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
    await waitForCondition(async () => !(await cdp!.evaluate<boolean>('Boolean(document.querySelector("[role=dialog]"))')), 5000, 'modal dismissed while RPC paused')

    // Now release the paused RPC response and wait deterministically for network completion
    await cdp.send('Fetch.continueResponse', { requestId: pausedFetchId! })
    if (pausedNetworkId) {
      await waitForCondition(async () => finishedRequestIds.has(pausedNetworkId!), 10000, 'paused RPC Network.loadingFinished')
    }
    await cdp.send('Fetch.disable')
    await new Promise((r) => setTimeout(r, 150))

    const stillClosed = await cdp.evaluate<boolean>('!document.querySelector("[role=dialog]")')
    assert.equal(stillClosed, true, 'Modal must remain closed after deterministic delayed RPC completion')
    // Record any created booking for cleanup
    const { data: createdRows } = await adminClient.from('bookings').select('id').eq('driver_id', driverAId)
    for (const row of createdRows || []) createdBookingIds.push(row.id)
    record('dom_assertion', { deterministicFetchPaused: true, modalRemainedClosedAfterDelayedRpc: stillClosed, createdBookings: createdBookingIds.length })

    // ── SCENARIO F: Auth Identity Switch ──────────────────────────────────────
    currentScenario = 'auth_identity_switch'
    await cdp.evaluate(`sessionStorage.setItem(${JSON.stringify(storageKey)}, ${JSON.stringify(JSON.stringify(pendingRecord))})`)
    await cdp.send('Page.navigate', { url: `${BASE_URL}/?charger=${charger1Id}&book=true` })
    await waitForCondition(async () => await cdp!.evaluate<boolean>('Boolean(document.body?.textContent?.includes("Unresolved Booking Request Found"))'), 15000, 'driver A banner visible')
    // Switch auth to Driver B via localStorage clear + sign in
    await cdp.evaluate(`localStorage.clear();`)
    await cdp.send('Page.navigate', { url: `${BASE_URL}/signin?redirect=${encodeURIComponent(`/?charger=${charger1Id}&book=true`)}` })
    await waitForCondition(async () => await cdp!.evaluate<boolean>('Boolean(document.querySelector("input[type=email]"))'), 10000, 'signin for driver B')
    await cdp.evaluate(`(() => {
      const setVal = (sel, val) => {
        const el = document.querySelector(sel);
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
        setter.call(el, val);
        el.dispatchEvent(new Event('input', { bubbles: true }));
      };
      setVal('input[type="email"]', ${JSON.stringify(driverBEmail)});
      setVal('input[type="password"]', ${JSON.stringify(password)});
      document.querySelector('form button[type="submit"]').click();
    })()`)
    await waitForCondition(async () => await cdp!.evaluate<boolean>('Boolean(document.body?.textContent?.includes("Select Your Charging Timeslot"))'), 15000, 'modal opened as Driver B')
    const driverASeenByB = await cdp.evaluate<boolean>('document.body.innerText.includes("Unresolved Booking Request Found")')
    assert.equal(driverASeenByB, false, 'Driver B must NOT see Driver A unresolved booking banner')
    record('dom_assertion', { authSwitchIsolated: true, driverABannerVisibleToB: driverASeenByB })

    // ── SCENARIO G: Location Permission Rendering (requested vs accepted) ─────
    currentScenario = 'location_permission_rendering'
    await waitForCondition(
      async () => await cdp!.evaluate<boolean>('!document.querySelector("[role=dialog] form button[type=submit]")?.disabled'),
      15000,
      'submit enabled for Driver B'
    )
    await cdp.evaluate(`(() => {
      const setVal = (id, val) => {
        const el = document.getElementById(id);
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
        setter.call(el, val);
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
      };
      setVal('booking-start-time', ${JSON.stringify(toPktInputValue(new Date(now + 5 * 60 * 60 * 1000).toISOString()))});
      setVal('booking-end-time', ${JSON.stringify(toPktInputValue(new Date(now + 6 * 60 * 60 * 1000).toISOString()))});
    })()`)
    await new Promise((r) => setTimeout(r, 100))
    await cdp.evaluate(`document.querySelector('[role="dialog"] form button[type="submit"]').click()`)
    await waitForCondition(async () => await cdp!.evaluate<boolean>('document.body.textContent.includes("Host Privacy Protected")'), 15000, 'View B requested state rendered')
    const requestedDomText = await cdp.evaluate<string>('document.querySelector("[role=dialog]")?.textContent || ""')
    assert.ok(requestedDomText.includes('Request Expiry Deadline'), 'Request Expiry Deadline MUST render in requested state')
    assert.ok(!requestedDomText.includes('House 42, CDP Street'), 'Exact address must NOT render in requested state')
    assert.ok(!requestedDomText.includes('SECRET_PIN_9988'), 'Private instructions must NEVER render')
    record('dom_assertion', { state: 'requested', expiryDeadlineRendered: true, privacyShieldVisible: true, addressHidden: true })

    // Host accepts Driver B's booking
    const { data: bRows } = await adminClient.from('bookings').select('id, version').eq('driver_id', driverBId)
    assert.ok(bRows && bRows.length > 0, 'Driver B booking must exist')
    const bId = bRows[0].id
    createdBookingIds.push(bId)

    const hostClient = createClient(supabaseUrl, anonKey, { auth: { autoRefreshToken: false, persistSession: false } })
    await hostClient.auth.signInWithPassword({ email: hostEmail, password })
    const { error: acceptErr } = await hostClient.rpc('respond_to_booking', {
      p_booking_id: bId,
      p_expected_version: bRows[0].version,
      p_decision: 'accept',
      p_reason: 'CDP test acceptance',
    })
    assert.ifError(acceptErr)

    // Stage recovery for the accepted booking and recover in UI to verify accepted location rendering
    const { data: bFull } = await adminClient.from('bookings').select('*').eq('id', bId).single()
    const acceptedRecKey = `cn_unresolved_booking:${driverBId}:${charger1Id}:${bFull.start_time}:${bFull.end_time}`
    const acceptedRec = {
      userId: driverBId,
      chargerId: charger1Id,
      startUtc: bFull.start_time,
      endUtc: bFull.end_time,
      idempotencyKey: bFull.idempotency_key,
      bookingId: bId,
      createdAt: Date.now(),
    }
    await cdp.evaluate(`sessionStorage.setItem(${JSON.stringify(acceptedRecKey)}, ${JSON.stringify(JSON.stringify(acceptedRec))})`)
    await cdp.send('Page.navigate', { url: `${BASE_URL}/?charger=${charger1Id}&book=true` })
    await waitForCondition(async () => await cdp!.evaluate<boolean>('Boolean(document.body?.textContent?.includes("Recover previous request"))'), 15000, 'recovery banner for accepted booking')
    await cdp.evaluate(`(() => {
      const btns = Array.from(document.querySelectorAll('[role="dialog"] button'));
      btns.find(b => b.textContent.includes('Recover previous request')).click();
    })()`)
    await waitForCondition(async () => await cdp!.evaluate<boolean>('document.body.textContent.includes("House 42, CDP Street, F-8/3, Islamabad")'), 15000, 'Confirmed Location & exact address rendered for accepted booking')
    const acceptedDomText = await cdp.evaluate<string>('document.querySelector("[role=dialog]")?.textContent || ""')
    assert.ok(acceptedDomText.includes('Booking Confirmed · Accepted by Host'), 'Accepted status title must render on non-requested recovery')
    assert.ok(!acceptedDomText.includes('Request Expiry Deadline'), 'Request Expiry Deadline MUST NOT render on non-requested (accepted) state')
    assert.ok(acceptedDomText.includes('House 42, CDP Street, F-8/3, Islamabad'), 'Exact street address must render when accepted')
    assert.ok(!acceptedDomText.includes('SECRET_PIN_9988'), 'Private instructions must NEVER leak in accepted state')
    record('dom_assertion', { state: 'accepted', expiryDeadlineHidden: true, confirmedAddressRendered: true, privateInstructionsLeaked: false })

    // Write raw CDP trace file
    const traceOutPath = path.join(projectRoot, 'review-phase3', 'step2', 'cdp-raw-traces.json')
    fs.writeFileSync(traceOutPath, JSON.stringify({ runId, baseUrl: BASE_URL, traces }, null, 2), 'utf-8')
  } catch (err) {
    try {
      const url = await cdp?.evaluate<string>('window.location.href')
      const txt = await cdp?.evaluate<string>('document.body.innerText.slice(0, 500)')
      console.error('[CDP:ERROR]', currentScenario, { url, txt }, err)
    } catch {
      console.error('[CDP:ERROR]', currentScenario, err)
    }
    throw err
  } finally {
    if (cdp) cdp.close()
    if (chromeProc) chromeProc.kill()
    if (viteProc) viteProc.kill()
    await new Promise((r) => setTimeout(r, 400))
    try { fs.rmSync(userDataDir, { recursive: true, force: true }) } catch {}

    // Disposable DB teardown
    if (driverAId) await adminClient.from('bookings').delete().eq('driver_id', driverAId)
    if (driverBId) await adminClient.from('bookings').delete().eq('driver_id', driverBId)
    if (charger1Id) {
      await adminClient.from('charger_availability_windows').delete().eq('charger_id', charger1Id)
      await adminClient.from('chargers').delete().eq('id', charger1Id)
    }
    if (charger2Id) {
      await adminClient.from('charger_availability_windows').delete().eq('charger_id', charger2Id)
      await adminClient.from('chargers').delete().eq('id', charger2Id)
    }
    if (hostId) await adminClient.auth.admin.deleteUser(hostId)
    if (driverAId) await adminClient.auth.admin.deleteUser(driverAId)
    if (driverBId) await adminClient.auth.admin.deleteUser(driverBId)
  }
})
