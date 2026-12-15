import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createClient } from '@supabase/supabase-js';

const EVIDENCE_DIR = 'C:/Users/user/.gemini/antigravity/brain/0d578aea-cf91-46c9-97b1-10c78e418ee4/browser_evidence/step3_host_management';
if (!fs.existsSync(EVIDENCE_DIR)) {
  fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
}

const supabaseUrl = process.env.TEST_SUPABASE_URL;
const serviceKey = process.env.TEST_SUPABASE_SERVICE_ROLE_KEY;
const hostAEmail = process.env.TEST_HOST_A_EMAIL || 'host_a@test.local';
const hostAPassword = process.env.TEST_HOST_A_PASSWORD || '';
const admin = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });

class CDPClient {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.ws = null;
    this.msgId = 0;
    this.pending = new Map();
    this.eventHandlers = new Map();
  }

  async connect() {
    return new Promise((resolve, reject) => {
      this.ws = new WebSocket(this.wsUrl);
      this.ws.onopen = () => resolve();
      this.ws.onerror = (err) => reject(err);
      this.ws.onmessage = (event) => {
        const data = JSON.parse(event.data);
        if (data.id && this.pending.has(data.id)) {
          const { resolve, reject } = this.pending.get(data.id);
          this.pending.delete(data.id);
          if (data.error) reject(data.error);
          else resolve(data.result);
        } else if (data.method) {
          const handler = this.eventHandlers.get(data.method);
          if (handler) handler(data.params);
        }
      };
    });
  }

  send(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = ++this.msgId;
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  on(method, handler) {
    this.eventHandlers.set(method, handler);
  }

  async eval(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      throw new Error(`Eval error: ${JSON.stringify(res.exceptionDetails)}`);
    }
    return res.result?.value;
  }

  async screenshot(filename) {
    const res = await this.send('Page.captureScreenshot', { format: 'png' });
    const buffer = Buffer.from(res.data, 'base64');
    const outPath = path.join(EVIDENCE_DIR, filename);
    fs.writeFileSync(outPath, buffer);
    console.log(`Saved screenshot: ${outPath}`);
    return outPath;
  }

  async close() {
    if (this.ws) this.ws.close();
  }
}

async function startChrome() {
  const chromePath = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
  const tmpUserDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chrome-host-profile-'));
  const chromeProc = spawn(chromePath, [
    '--headless=new',
    '--remote-debugging-port=9222',
    `--user-data-dir=${tmpUserDataDir}`,
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    '--window-size=1280,800',
  ]);

  let wsUrl = null;
  for (let i = 0; i < 30; i++) {
    await new Promise((r) => setTimeout(r, 200));
    try {
      const res = await fetch('http://127.0.0.1:9222/json/version');
      if (res.ok) {
        wsUrl = (await res.json()).webSocketDebuggerUrl;
        break;
      }
    } catch {}
  }

  if (!wsUrl) throw new Error('Chrome did not start debugging port');
  return { chromeProc, wsUrl, tmpUserDataDir };
}

export async function runHostBookingBrowserChecks() {
  const { chromeProc, wsUrl, tmpUserDataDir } = await startChrome();
  console.log('Chrome started with CDP:', wsUrl);

  const testBookingIds = [];

  try {
    // Look up Host A user and Reviewer (driver)
    const { data: userList } = await admin.auth.admin.listUsers();
    const hostAUser = userList.users.find((u) => u.email === hostAEmail);
    const driverUser = userList.users.find((u) => u.email === 'host_b@test.local') || userList.users[0];

    // Ensure charger fixture exists
    const chargerId = '90c10c6a-d30d-4d97-ba1f-73f9d05205e8';

    // Stage 2 test requested bookings for Host A strictly inside the active availability window
    const nowMs = Date.now();
    const { data: windows } = await admin
      .from('charger_availability_windows')
      .select('*')
      .eq('charger_id', chargerId);
    if (!windows || windows.length === 0) {
      throw new Error(`Fixture charger ${chargerId} has no availability window staged`);
    }
    const win = windows[0];
    const winStartMs = new Date(win.start_time).getTime();
    const b1Start = new Date(winStartMs + 10 * 60 * 1000).toISOString();
    const b1End = new Date(winStartMs + 70 * 60 * 1000).toISOString();
    const b2Start = new Date(winStartMs + 80 * 60 * 1000).toISOString();
    const b2End = new Date(winStartMs + 140 * 60 * 1000).toISOString();

    const { data: b1 } = await admin
      .from('bookings')
      .insert({
        charger_id: chargerId,
        charger_version: 1,
        driver_id: driverUser.id,
        host_id: hostAUser.id,
        idempotency_key: crypto.randomUUID(),
        start_time: b1Start,
        end_time: b1End,
        state: 'requested',
        expires_at: new Date(nowMs + 30 * 60 * 1000).toISOString(),
        pricing_currency: 'PKR',
        pricing_rate: 70.0,
        pricing_unit: 'kWh',
        session_fee: '150.00',
        parking_fee: 'Free',
        estimated_total: null,
      })
      .select()
      .single();

    testBookingIds.push(b1.id);

    const { data: b2 } = await admin
      .from('bookings')
      .insert({
        charger_id: chargerId,
        charger_version: 1,
        driver_id: driverUser.id,
        host_id: hostAUser.id,
        idempotency_key: crypto.randomUUID(),
        start_time: b2Start,
        end_time: b2End,
        state: 'requested',
        expires_at: new Date(nowMs + 30 * 60 * 1000).toISOString(),
        pricing_currency: 'PKR',
        pricing_rate: 70.0,
        pricing_unit: 'kWh',
        session_fee: '150.00',
        parking_fee: 'Free',
        estimated_total: null,
      })
      .select()
      .single();

    testBookingIds.push(b2.id);

    console.log(`Staged 2 requested bookings for Host A: ${b1.id}, ${b2.id}`);

    const tabRes = await fetch('http://127.0.0.1:9222/json/new?http://localhost:5173/signin', { method: 'PUT' });
    const tab = await tabRes.json();
    const client = new CDPClient(tab.webSocketDebuggerUrl);
    await client.connect();

    await client.send('Page.enable');
    await client.send('Runtime.enable');
    await client.send('DOM.enable');

    console.log('\n--- Step 1: Sign in as Host A (host_a@test.local) ---');
    await new Promise((r) => setTimeout(r, 1000));
    await client.eval(`
      new Promise((resolve) => {
        const check = () => {
          const emailInput = document.querySelector('input[type="email"], input[name="email"]');
          const passInput = document.querySelector('input[type="password"]');
          if (emailInput && passInput) {
            const nativeSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
            nativeSetter.call(emailInput, ${JSON.stringify(hostAEmail)});
            emailInput.dispatchEvent(new Event('input', { bubbles: true }));
            nativeSetter.call(passInput, ${JSON.stringify(hostAPassword)});
            passInput.dispatchEvent(new Event('input', { bubbles: true }));
            document.querySelector('button[type="submit"]').click();
            resolve('LOGGED_IN');
          } else {
            setTimeout(check, 100);
          }
        };
        check();
      })
    `);

    // Wait until navigated away from /signin
    await client.eval(`
      new Promise((resolve) => {
        const check = () => {
          if (!window.location.pathname.includes('/signin')) {
            resolve(true);
          } else {
            setTimeout(check, 100);
          }
        };
        check();
      })
    `);
    console.log('Host A authenticated successfully in browser.');
    await new Promise((r) => setTimeout(r, 2000));

    console.log('\n--- Step 2: Navigate to /my-chargers ---');
    await client.send('Page.navigate', { url: 'http://localhost:5173/my-chargers' });
    await new Promise((r) => setTimeout(r, 2000));

    // Confirm Manage Bookings entry points are present
    const entryPoints = await client.eval(`
      (() => {
        const buttons = Array.from(document.querySelectorAll('button'));
        const headerBtn = buttons.find(b => b.textContent.includes('Manage Bookings'));
        const cardBookingsBtns = buttons.filter(b => b.textContent.trim() === 'Bookings' || b.textContent.includes('Bookings'));
        return {
          hasHeaderManageBtn: Boolean(headerBtn),
          cardBookingsBtnsCount: cardBookingsBtns.length,
        };
      })()
    `);
    console.log('Entry point check:', entryPoints);

    console.log('\n--- Step 3: Open HostBookingsModal from Header ---');
    await client.eval(`
      (() => {
        const btn = Array.from(document.querySelectorAll('button')).find(b => b.textContent.includes('Manage Bookings'));
        btn.click();
      })()
    `);
    await new Promise((r) => setTimeout(r, 1500));

    // Verify modal is open and displays bookings
    const modalCheck = await client.eval(`
      (() => {
        const dialog = document.querySelector('[role="dialog"]');
        if (!dialog) return { isOpen: false };
        const text = dialog.innerText;
        return {
          isOpen: true,
          hasAwaitingDecision: text.includes('Awaiting Your Decision') || text.includes('Pending Decision'),
          hasTotalUnavailable: text.includes('Total unavailable'),
          hasBookingCards: dialog.querySelectorAll('.bg-white.border.border-gray-200.rounded-xl').length,
        };
      })()
    `);
    console.log('Host Bookings modal check:', modalCheck);
    await client.screenshot('step3_host_bookings_modal_open.png');

    console.log('\n--- Step 4: Accept Booking Request (with confirmation) ---');
    // Click Accept Request on the first booking
    await client.eval(`
      (() => {
        const acceptBtn = Array.from(document.querySelectorAll('button')).find(b => b.textContent.includes('Accept Request'));
        acceptBtn.click();
      })()
    `);
    await new Promise((r) => setTimeout(r, 500));

    // Verify Confirmation Dialog
    const confirmDialogCheck = await client.eval(`
      (() => {
        const alertdialog = document.querySelector('[role="alertdialog"]');
        return {
          isConfirmationOpen: Boolean(alertdialog),
          title: alertdialog ? alertdialog.querySelector('h3')?.innerText : null,
          hasWarning: alertdialog ? alertdialog.innerText.includes('automatically decline') : false,
        };
      })()
    `);
    console.log('Accept confirmation dialog check:', confirmDialogCheck);
    await client.screenshot('step3_accept_confirmation_dialog.png');

    // Confirm Acceptance
    await client.eval(`
      (() => {
        const confirmBtn = Array.from(document.querySelectorAll('button')).find(b => b.textContent.includes('Confirm Acceptance'));
        confirmBtn.click();
      })()
    `);
    await new Promise((r) => setTimeout(r, 2000));

    // Verify success banner and accepted state in UI
    const acceptResultCheck = await client.eval(`
      (() => {
        const dialog = document.querySelector('[role="dialog"]');
        const text = dialog ? dialog.innerText : '';
        return {
          hasSuccessBanner: text.includes('accepted!'),
          hasConfirmedBadge: text.includes('Confirmed Reservation'),
        };
      })()
    `);
    console.log('Acceptance result in UI:', acceptResultCheck);
    await client.screenshot('step3_accept_success_persisted.png');

    console.log('\n--- Step 5: Decline Booking Request with Reason ---');
    // Click Decline on the second booking
    await client.eval(`
      (() => {
        const declineBtn = Array.from(document.querySelectorAll('button')).find(b => b.textContent.includes('Decline...'));
        declineBtn.click();
      })()
    `);
    await new Promise((r) => setTimeout(r, 500));

    // Enter decline reason
    const customDeclineReason = 'Host schedule conflict: circuit maintenance scheduled during slot';
    await client.eval(`
      (() => {
        const textarea = document.querySelector('#decline-reason');
        const nativeSetter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
        nativeSetter.call(textarea, ${JSON.stringify(customDeclineReason)});
        textarea.dispatchEvent(new Event('input', { bubbles: true }));
      })()
    `);
    await client.screenshot('step3_decline_reason_prompt.png');

    // Submit Decline
    await client.eval(`
      (() => {
        const submitBtn = Array.from(document.querySelectorAll('button')).find(b => b.textContent.includes('Decline Request'));
        submitBtn.click();
      })()
    `);
    await new Promise((r) => setTimeout(r, 2000));

    const declineResultCheck = await client.eval(`
      (() => {
        const dialog = document.querySelector('[role="dialog"]');
        const text = dialog ? dialog.innerText : '';
        return {
          hasDeclinedBadge: text.includes('Declined'),
          hasDeclineNote: text.includes(${JSON.stringify(customDeclineReason)}),
        };
      })()
    `);
    console.log('Decline result in UI:', declineResultCheck);
    await client.screenshot('step3_decline_success_with_reason.png');

    console.log('\n--- Step 6: Keyboard & Escape Handling ---');
    // Press Escape to close modal
    await client.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape' });
    await client.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape' });
    await new Promise((r) => setTimeout(r, 800));

    const isModalClosed = await client.eval(`!document.querySelector('[role="dialog"]')`);
    console.log('Modal dismissed via Escape key:', isModalClosed);

    console.log('\n--- Step 7: Mobile Viewport & Responsiveness Check (375x667) ---');
    await client.send('Emulation.setDeviceMetricsOverride', {
      width: 375,
      height: 667,
      deviceScaleFactor: 2,
      mobile: true,
    });

    // Reopen modal on mobile
    await client.eval(`
      (() => {
        const btn = Array.from(document.querySelectorAll('button')).find(b => b.textContent.includes('Manage Bookings'));
        btn.click();
      })()
    `);
    await new Promise((r) => setTimeout(r, 1500));

    const mobileCheck = await client.eval(`
      (() => {
        const dialog = document.querySelector('[role="dialog"]');
        return {
          isOpen: Boolean(dialog),
          scrollWidth: document.documentElement.scrollWidth,
          clientWidth: document.documentElement.clientWidth,
          hasHorizontalOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
        };
      })()
    `);
    console.log('Mobile layout check:', mobileCheck);
    await client.screenshot('step3_mobile_responsive_layout.png');

    // Close modal on mobile
    await client.eval(`
      (() => {
        const closeBtn = document.querySelector('[role="dialog"] button[aria-label="Close modal"]');
        if (closeBtn) closeBtn.click();
      })()
    `);

    await client.close();

    return {
      entryPoints,
      modalCheck,
      confirmDialogCheck,
      acceptResultCheck,
      declineResultCheck,
      isModalClosed,
      mobileCheck,
    };
  } finally {
    // Teardown test bookings
    for (const id of testBookingIds) {
      await admin.from('bookings').delete().eq('id', id);
    }
    console.log(`Cleaned up ${testBookingIds.length} test bookings.`);
    chromeProc.kill();
    if (tmpUserDataDir) {
      try {
        fs.rmSync(tmpUserDataDir, { recursive: true, force: true });
      } catch {}
    }
  }
}

if (process.argv[1]?.endsWith('runHostBookingBrowserChecks.js')) {
  runHostBookingBrowserChecks()
    .then((res) => {
      console.log('\n=== STEP 3 HOST BOOKINGS BROWSER VERIFICATION COMPLETE ===');
      console.log(JSON.stringify(res, null, 2));
      process.exit(0);
    })
    .catch((err) => {
      console.error('\n*** STEP 3 BROWSER CHECKS FAILED ***', err);
      process.exit(1);
    });
}
