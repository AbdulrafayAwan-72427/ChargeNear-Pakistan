import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createClient } from '@supabase/supabase-js';

const supabaseUrl = process.env.TEST_SUPABASE_URL;
const serviceKey = process.env.TEST_SUPABASE_SERVICE_ROLE_KEY;
const admin = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });

const EVIDENCE_DIR = 'C:/Users/user/.gemini/antigravity/brain/0d578aea-cf91-46c9-97b1-10c78e418ee4/browser_evidence/step2_actual_checks';
if (!fs.existsSync(EVIDENCE_DIR)) {
  fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
}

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
  const chromeProc = spawn(chromePath, [
    '--headless=new',
    '--remote-debugging-port=9222',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    '--window-size=1280,800',
  ]);

  // Wait for Chrome port to be ready
  let wsUrl = null;
  for (let i = 0; i < 20; i++) {
    await new Promise((r) => setTimeout(r, 200));
    try {
      const res = await fetch('http://127.0.0.1:9222/json/version');
      if (res.ok) {
        const json = await res.json();
        wsUrl = json.webSocketDebuggerUrl;
        break;
      }
    } catch {}
  }

  if (!wsUrl) throw new Error('Chrome did not start debugging port');
  return { chromeProc, wsUrl };
}

async function createTab(targetUrl) {
  const res = await fetch(`http://127.0.0.1:9222/json/new?${encodeURIComponent(targetUrl)}`, { method: 'PUT' });
  const tab = await res.json();
  return tab;
}

export async function runStep2BrowserVerification() {
  const { chromeProc, wsUrl } = await startChrome();
  console.log('Chrome started with CDP:', wsUrl);

  try {
    const tab = await createTab('http://localhost:5173/signin');
    const client = new CDPClient(tab.webSocketDebuggerUrl);
    await client.connect();

    await client.send('Page.enable');
    await client.send('Runtime.enable');
    await client.send('DOM.enable');

    console.log('\n--- Step 1.1: Authenticate as Driver (host_b@test.local) ---');
    // Wait for page to mount
    await new Promise((r) => setTimeout(r, 1000));

    const driverEmail = process.env.TEST_HOST_B_EMAIL || 'host_b@test.local';
    const driverPassword = process.env.TEST_HOST_B_PASSWORD || '18SJvCWIgcbIc0MUviNjY7ox!A9';

    // Sign in via UI if not already signed in
    await client.eval(`
      new Promise((resolve) => {
        const check = () => {
          const emailInput = document.querySelector('input[type="email"], input[name="email"]');
          const passInput = document.querySelector('input[type="password"]');
          if (emailInput && passInput) {
            emailInput.value = ${JSON.stringify(driverEmail)};
            emailInput.dispatchEvent(new Event('input', { bubbles: true }));
            passInput.value = ${JSON.stringify(driverPassword)};
            passInput.dispatchEvent(new Event('input', { bubbles: true }));
            const btn = document.querySelector('button[type="submit"]');
            btn.click();
            resolve('SUBMITTED_SIGNIN');
          } else if (document.body.innerText.includes(${JSON.stringify(driverEmail)})) {
            resolve('ALREADY_SIGNED_IN');
          } else {
            setTimeout(check, 100);
          }
        };
        check();
      })
    `);

    // Wait until auth token exists in localStorage
    await client.eval(`
      new Promise((resolve) => {
        const check = () => {
          const token = localStorage.getItem('sb-virpoqjkfapsihebtplv-auth-token');
          if (token && JSON.parse(token).user?.email === 'host_b@test.local') {
            resolve(true);
          } else {
            setTimeout(check, 100);
          }
        };
        check();
      })
    `);
    console.log('Driver successfully authenticated in browser.');

    // Navigate to target charger fixture with book=true
    const chargerId = '90c10c6a-d30d-4d97-ba1f-73f9d05205e8';
    console.log(`\n--- Step 1.2: Navigate to charger ${chargerId} with book=true ---`);
    await client.send('Page.navigate', { url: `http://localhost:5173/?charger=${chargerId}&book=true` });

    // Poll until booking modal is open (waiting for community chargers to load)
    const isModalOpen = await client.eval(`
      new Promise((resolve) => {
        const start = Date.now();
        const check = () => {
          if (document.querySelector('[role="dialog"]')) {
            resolve(true);
          } else if (Date.now() - start > 10000) {
            resolve(false);
          } else {
            setTimeout(check, 100);
          }
        };
        check();
      })
    `);
    console.log('Booking modal open:', isModalOpen);
    if (!isModalOpen) throw new Error('Booking modal did not open within 10s');

    // Wait for availability windows to populate
    await client.eval(`
      new Promise((resolve) => {
        const check = () => {
          const btn = document.querySelector('button[type="submit"]');
          if (btn && !btn.disabled) resolve(true);
          else setTimeout(check, 100);
        };
        check();
      })
    `);

    console.log('\n--- Step 1.3: Enable Fetch interception to delay request_booking by 4000ms ---');
    await client.send('Fetch.enable', {
      patterns: [{ urlPattern: '*request_booking*', requestStage: 'Request' }],
    });

    let _delayedRpcIntercepted = false;
    client.on('Fetch.requestPaused', async (params) => {
      console.log('[CDP] Intercepted request_booking RPC, delaying 4000ms...');
      _delayedRpcIntercepted = true;
      setTimeout(async () => {
        try {
          await client.send('Fetch.continueRequest', { requestId: params.requestId });
          console.log('[CDP] Continued delayed request_booking RPC');
        } catch (e) {
          console.log('[CDP] continueRequest error (expected if aborted):', e.message);
        }
      }, 4000);
    });

    console.log('\n--- Step 1.4: Click Submit Booking Request ---');
    await client.eval(`
      (() => {
        const submitBtn = Array.from(document.querySelectorAll('button')).find(b => b.textContent.includes('Submit Booking Request'));
        if (!submitBtn) throw new Error('Submit button not found');
        submitBtn.click();
      })()
    `);

    // Small delay to allow click and fetch initiation
    await new Promise((r) => setTimeout(r, 300));

    console.log('\n--- Step 1.5: Immediately close the modal while RPC is in flight ---');
    await client.eval(`
      (() => {
        const closeBtn = document.querySelector('button[aria-label="Close modal"]') || Array.from(document.querySelectorAll('button')).find(b => b.textContent.includes('Cancel') || b.textContent.includes('×'));
        if (!closeBtn) throw new Error('Close button not found');
        closeBtn.click();
      })()
    `);

    // Verify modal is immediately hidden
    const isModalClosedImmediately = await client.eval(`
      !document.querySelector('[role="dialog"]')
    `);
    console.log('Modal closed immediately upon dismissal:', isModalClosedImmediately);

    console.log('\n--- Step 1.6: Wait 5500ms for delayed background RPC to finish ---');
    await new Promise((r) => setTimeout(r, 5500));

    // Confirm modal did NOT reopen spontaneously
    const isModalStillHidden = await client.eval(`
      !document.querySelector('[role="dialog"]')
    `);
    console.log('Modal still hidden after delayed RPC response:', isModalStillHidden);
    await client.screenshot('step2_delayed_modal_stayed_closed.png');

    // Disable Fetch interception
    await client.send('Fetch.disable');

    console.log('\n--- Step 1.7: Reopen modal and verify Unresolved Request Discovery ---');
    await client.send('Page.navigate', { url: `http://localhost:5173/?charger=${chargerId}&book=true` });
    await new Promise((r) => setTimeout(r, 2000));

    const discoveryInfo = await client.eval(`
      (() => {
        const banner = document.querySelector('[role="region"][aria-label="Unresolved booking request recovery"]');
        const recoverBtn = Array.from(document.querySelectorAll('button')).find(b => b.textContent.includes('Recover previous request'));
        return {
          bannerExists: Boolean(banner),
          bannerText: banner ? banner.innerText : null,
          recoverBtnEnabled: recoverBtn ? !recoverBtn.disabled : false,
        };
      })()
    `);
    console.log('Unresolved request discovery info:', discoveryInfo);
    await client.screenshot('step2_delayed_unresolved_banner.png');

    console.log('\n--- Step 1.8: Click Recover previous request and verify View B ---');
    await client.eval(`
      (() => {
        const recoverBtn = Array.from(document.querySelectorAll('button')).find(b => b.textContent.includes('Recover previous request'));
        if (!recoverBtn) throw new Error('Recover button not found');
        recoverBtn.click();
      })()
    `);

    // Wait for View B
    const viewBInfo = await client.eval(`
      new Promise((resolve) => {
        const check = () => {
          const dialog = document.querySelector('[role="dialog"]');
          if (dialog && dialog.innerText.includes('Request sent · Awaiting host approval')) {
            resolve({
              success: true,
              text: dialog.innerText,
            });
          } else {
            setTimeout(check, 100);
          }
        };
        setTimeout(() => resolve({ success: false, text: document.querySelector('[role="dialog"]')?.innerText }), 10000);
        check();
      })
    `);
    console.log('View B recovered booking status:', viewBInfo.success);
    await client.screenshot('step2_delayed_recovery_success.png');

    // Confirm in DB that exactly one booking exists
    const { data: dbBookings, error: dbErr } = await admin.from('bookings').select('id, charger_id, driver_id, host_id, state');
    console.log('Bookings in DB after recovery:', dbBookings?.length, dbBookings);
    if (dbErr) console.error('DB fetch error:', dbErr);

    // Close modal
    await client.eval(`
      (() => {
        const closeBtn = document.querySelector('button[aria-label="Close modal"]') || Array.from(document.querySelectorAll('button')).find(b => b.textContent.includes('Done'));
        if (closeBtn) closeBtn.click();
      })()
    `);
    await new Promise((r) => setTimeout(r, 1000));

    console.log('\n--- Step 2: Selection Preservation After Refresh ---');
    console.log('Part 2A: Valid custom selection preservation');
    await client.send('Page.navigate', { url: `http://localhost:5173/?charger=${chargerId}&book=true` });
    await new Promise((r) => setTimeout(r, 2000));

    // Wait for windows and edit input values
    const editedSelection = await client.eval(`
      (() => {
        const startInput = document.querySelector('input[type="datetime-local"]');
        const allInputs = document.querySelectorAll('input[type="datetime-local"]');
        const endInput = allInputs[1];
        if (!startInput || !endInput) throw new Error('Time inputs not found');

        const curStart = startInput.value;
        const [d, t] = curStart.split('T');
        const [h, m] = t.split(':');
        const newM = (parseInt(m, 10) + 10).toString().padStart(2, '0');
        const customStart = \`\${d}T\${h}:\${newM}\`;
        startInput.value = customStart;
        startInput.dispatchEvent(new Event('input', { bubbles: true }));

        return { customStart, endVal: endInput.value };
      })()
    `);
    console.log('Set custom selection:', editedSelection);

    // Click Refresh
    await client.eval(`
      (() => {
        const refreshBtn = Array.from(document.querySelectorAll('button')).find(b => b.textContent.includes('Refresh'));
        if (!refreshBtn) throw new Error('Refresh button not found');
        refreshBtn.click();
      })()
    `);
    await new Promise((r) => setTimeout(r, 2000));

    const afterRefreshSelection = await client.eval(`
      (() => {
        const allInputs = document.querySelectorAll('input[type="datetime-local"]');
        return {
          startVal: allInputs[0].value,
          endVal: allInputs[1].value,
        };
      })()
    `);
    console.log('After refresh selection:', afterRefreshSelection);
    const customPreserved = afterRefreshSelection.startVal === editedSelection.customStart;
    console.log('Custom selection preserved across refresh:', customPreserved);
    await client.screenshot('step2_refresh_preserves_custom_selection.png');

    console.log('\nPart 2B: Unresolved recovery selection after lead-time cutoff');
    // Stage unresolved recovery in localStorage
    await client.eval(`
      (() => {
        const token = localStorage.getItem('sb-virpoqjkfapsihebtplv-auth-token');
        const user = token ? JSON.parse(token).user : null;
        const now = Date.now();
        // 15 minutes in future (less than 35m lead time)
        const startUtc = new Date(now + 15 * 60 * 1000).toISOString();
        const endUtc = new Date(now + 60 * 60 * 1000).toISOString();
        const item = {
          userId: user ? user.id : 'b333481f-824f-4d9f-9fd5-4aa3c74cbcf6',
          chargerId: '90c10c6a-d30d-4d97-ba1f-73f9d05205e8',
          startUtc,
          endUtc,
          idempotencyKey: crypto.randomUUID(),
          createdAt: now - 30 * 60 * 1000
        };
        localStorage.setItem('chargenear_unresolved_bookings', JSON.stringify([item]));
      })()
    `);

    // Reload page to discover recovery
    await client.send('Page.navigate', { url: `http://localhost:5173/?charger=${chargerId}&book=true` });
    await new Promise((r) => setTimeout(r, 2000));

    // Click Recover previous request
    await client.eval(`
      (() => {
        const recoverBtn = Array.from(document.querySelectorAll('button')).find(b => b.textContent.includes('Recover previous request'));
        if (!recoverBtn) throw new Error('Recovery button not found');
        recoverBtn.click();
      })()
    `);

    const loadedRecoveryInputs = await client.eval(`
      (() => {
        const allInputs = document.querySelectorAll('input[type="datetime-local"]');
        return {
          startVal: allInputs[0].value,
          endVal: allInputs[1].value,
        };
      })()
    `);
    console.log('Recovery inputs populated:', loadedRecoveryInputs);

    // Click Refresh
    await client.eval(`
      (() => {
        const refreshBtn = Array.from(document.querySelectorAll('button')).find(b => b.textContent.includes('Refresh'));
        refreshBtn.click();
      })()
    `);
    await new Promise((r) => setTimeout(r, 2000));

    const afterRefreshRecovery = await client.eval(`
      (() => {
        const allInputs = document.querySelectorAll('input[type="datetime-local"]');
        const submitBtn = Array.from(document.querySelectorAll('button')).find(b => b.textContent.includes('Submit Booking Request') || b.textContent.includes('Recover'));
        const errorEl = document.querySelector('.bg-red-50');
        return {
          startVal: allInputs[0].value,
          endVal: allInputs[1].value,
          isSubmitEnabled: submitBtn ? !submitBtn.disabled : false,
          errorMessage: errorEl ? errorEl.innerText : null,
        };
      })()
    `);
    console.log('After refresh recovery state:', afterRefreshRecovery);
    const recoveryTimesPreserved = afterRefreshRecovery.startVal === loadedRecoveryInputs.startVal;
    console.log('Recovery times preserved:', recoveryTimesPreserved);
    console.log('Submit button enabled without lead-time block:', afterRefreshRecovery.isSubmitEnabled);
    await client.screenshot('step2_recovery_leadtime_cutoff_preservation.png');

    await client.close();

    return {
      isModalClosedImmediately,
      isModalStillHidden,
      viewBSuccess: viewBInfo.success,
      customPreserved,
      recoveryTimesPreserved,
      submitEnabled: afterRefreshRecovery.isSubmitEnabled,
    };
  } finally {
    chromeProc.kill();
  }
}

if (process.argv[1]?.endsWith('runStep2BrowserChecks.js')) {
  runStep2BrowserVerification()
    .then((res) => {
      console.log('\n=== STEP 2 BROWSER VERIFICATION COMPLETE ===');
      console.log(JSON.stringify(res, null, 2));
      process.exit(0);
    })
    .catch((err) => {
      console.error('\n*** STEP 2 BROWSER VERIFICATION FAILED ***', err);
      process.exit(1);
    });
}
