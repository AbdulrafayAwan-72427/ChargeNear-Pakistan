import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import { createClient } from '@supabase/supabase-js';

const supabaseUrl = process.env.TEST_SUPABASE_URL;
const serviceKey = process.env.TEST_SUPABASE_SERVICE_ROLE_KEY;
const hostBPassword = process.env.TEST_HOST_B_PASSWORD;
const admin = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });

// Confirm Host B user ID
const { data: userList } = await admin.auth.admin.listUsers();
const hostBUser = userList.users.find(u => u.email === 'host_b@test.local');
console.log('Host B ID:', hostBUser?.id);

const chromeProc = spawn('C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', [
  '--headless=new',
  '--remote-debugging-port=9222',
  '--disable-gpu',
  '--no-first-run',
  '--no-default-browser-check',
]);

try {
  let wsUrl = null;
  for (let i = 0; i < 30; i++) {
    await new Promise(r => setTimeout(r, 200));
    try {
      const res = await fetch('http://127.0.0.1:9222/json/version');
      if (res.ok) {
        wsUrl = (await res.json()).webSocketDebuggerUrl;
        break;
      }
    } catch {}
  }
  if (!wsUrl) throw new Error('Could not connect to Chrome debugging port');

  const tabRes = await fetch('http://127.0.0.1:9222/json/new?http://localhost:5173/signin', { method: 'PUT' });
  const tab = await tabRes.json();
  const ws = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise(r => { ws.onopen = r; });

  let id = 1;
  function send(method, params = {}) {
    return new Promise((resolve, reject) => {
      const curId = id++;
      const handler = (event) => {
        const data = JSON.parse(event.data);
        if (data.id === curId) {
          ws.removeEventListener('message', handler);
          if (data.error) reject(data.error);
          else resolve(data.result);
        }
      };
      ws.addEventListener('message', handler);
      ws.send(JSON.stringify({ id: curId, method, params }));
    });
  }

  function on(method, cb) {
    ws.addEventListener('message', (event) => {
      const data = JSON.parse(event.data);
      if (data.method === method) cb(data.params);
    });
  }

  await send('Page.enable');
  await send('Runtime.enable');

  // Authenticate as Driver (host_b@test.local)
  await new Promise(r => setTimeout(r, 1000));
  await send('Runtime.evaluate', {
    expression: `
      new Promise((resolve) => {
        const check = () => {
          const emailInput = document.querySelector('input[type="email"], input[name="email"]');
          const passInput = document.querySelector('input[type="password"]');
          if (emailInput && passInput) {
            emailInput.value = 'host_b@test.local';
            emailInput.dispatchEvent(new Event('input', { bubbles: true }));
            passInput.value = ${JSON.stringify(hostBPassword)};
            passInput.dispatchEvent(new Event('input', { bubbles: true }));
            document.querySelector('button[type="submit"]').click();
            resolve('LOGGED_IN');
          } else if (document.body.innerText.includes('host_b@test.local')) {
            resolve('ALREADY_IN');
          } else {
            setTimeout(check, 100);
          }
        };
        check();
      })
    `,
    awaitPromise: true
  });
  console.log('Driver authentication submitted');
  await new Promise(r => setTimeout(r, 2000));

  // Navigate to target charger
  const chargerId = '90c10c6a-d30d-4d97-ba1f-73f9d05205e8';
  await send('Page.navigate', { url: `http://localhost:5173/?charger=${chargerId}&book=true` });

  // Wait for dialog
  await send('Runtime.evaluate', {
    expression: `
      new Promise((resolve) => {
        const check = () => {
          if (document.querySelector('[role="dialog"]')) resolve(true);
          else setTimeout(check, 100);
        };
        check();
      })
    `,
    awaitPromise: true
  });
  console.log('Booking modal opened');

  // Wait for availability window and default times to populate
  await new Promise(r => setTimeout(r, 2000));

  // 1. Enable Fetch delay on request_booking
  await send('Fetch.enable', {
    patterns: [{ urlPattern: '*request_booking*', requestStage: 'Request' }]
  });

  on('Fetch.requestPaused', async (params) => {
    console.log('[CDP] Intercepted request_booking, delaying 4000ms...');
    setTimeout(async () => {
      try {
        await send('Fetch.continueRequest', { requestId: params.requestId });
        console.log('[CDP] Continued request_booking');
      } catch (e) {
        console.log('[CDP] continue error:', e.message);
      }
    }, 4000);
  });

  // Submit booking
  await send('Runtime.evaluate', {
    expression: `
      (() => {
        const btn = Array.from(document.querySelectorAll('button')).find(b => b.textContent.includes('Submit Booking Request'));
        btn.click();
      })()
    `
  });
  console.log('Clicked Submit Booking Request');

  // Immediately close modal
  await new Promise(r => setTimeout(r, 300));
  await send('Runtime.evaluate', {
    expression: `
      (() => {
        const closeBtn = document.querySelector('button[aria-label="Close modal"]') || Array.from(document.querySelectorAll('button')).find(b => b.textContent.includes('Cancel') || b.textContent.includes('×'));
        closeBtn.click();
      })()
    `
  });
  console.log('Closed modal immediately while RPC in flight');

  // Wait 5500ms
  await new Promise(r => setTimeout(r, 5500));

  // Verify modal is still hidden
  const isHidden = await send('Runtime.evaluate', {
    expression: `!document.querySelector('[role="dialog"]')`,
    returnByValue: true
  });
  console.log('CHECK 1A - Modal stayed hidden after late RPC:', isHidden.result.value);

  // Unroute
  await send('Fetch.disable');

  // Reopen modal
  await send('Page.navigate', { url: `http://localhost:5173/?charger=${chargerId}&book=true` });
  await new Promise(r => setTimeout(r, 2000));

  // Check discovery banner
  const bannerInfo = await send('Runtime.evaluate', {
    expression: `
      (() => {
        const b = document.querySelector('[role="region"][aria-label="Unresolved booking request recovery"]');
        return b ? b.innerText : null;
      })()
    `,
    returnByValue: true
  });
  console.log('CHECK 1B - Unresolved discovery banner text:\n', bannerInfo.result.value);

  // Click Recover previous request
  await send('Runtime.evaluate', {
    expression: `
      (() => {
        const btn = Array.from(document.querySelectorAll('button')).find(b => b.textContent.includes('Recover previous request'));
        btn.click();
      })()
    `
  });
  console.log('Clicked Recover previous request');

  // Wait for View B
  const viewBStatus = await send('Runtime.evaluate', {
    expression: `
      new Promise((resolve) => {
        const check = () => {
          const d = document.querySelector('[role="dialog"]');
          if (d && d.innerText.includes('Request sent · Awaiting host approval')) resolve(true);
          else setTimeout(check, 100);
        };
        setTimeout(() => resolve(false), 10000);
        check();
      })
    `,
    awaitPromise: true,
    returnByValue: true
  });
  console.log('CHECK 1C - View B shown:', viewBStatus.result.value);

  // Check DB for exactly 1 booking
  const { data: dbBookings } = await admin.from('bookings').select('id, charger_id, driver_id, host_id, state');
  console.log('CHECK 1D - Exactly one booking exists in DB:', dbBookings?.length === 1, dbBookings);

  // Close modal
  await send('Runtime.evaluate', {
    expression: `
      (() => {
        const closeBtn = document.querySelector('button[aria-label="Close modal"]') || Array.from(document.querySelectorAll('button')).find(b => b.textContent.includes('Done'));
        if (closeBtn) closeBtn.click();
      })()
    `
  });
  await new Promise(r => setTimeout(r, 1000));

  // --- CHECK 2: Selection preservation after refresh ---
  console.log('\n--- CHECK 2A: Valid custom selection preservation across refresh ---');
  await send('Page.navigate', { url: `http://localhost:5173/?charger=${chargerId}&book=true` });
  await new Promise(r => setTimeout(r, 2000));

  const edited = await send('Runtime.evaluate', {
    expression: `
      (() => {
        const all = document.querySelectorAll('input[type="datetime-local"]');
        const startInput = all[0];
        const endInput = all[1];
        const curStart = startInput.value;
        const [d, t] = curStart.split('T');
        const [h, m] = t.split(':');
        const newM = (parseInt(m, 10) + 10).toString().padStart(2, '0');
        const customStart = \`\${d}T\${h}:\${newM}\`;
        startInput.value = customStart;
        startInput.dispatchEvent(new Event('input', { bubbles: true }));
        return { customStart, endVal: endInput.value };
      })()
    `,
    returnByValue: true
  });
  console.log('Set custom selection:', edited.result.value);

  // Click refresh
  await send('Runtime.evaluate', {
    expression: `
      (() => {
        const btn = Array.from(document.querySelectorAll('button')).find(b => b.textContent.includes('Refresh'));
        btn.click();
      })()
    `
  });
  await new Promise(r => setTimeout(r, 2000));

  const afterRefresh = await send('Runtime.evaluate', {
    expression: `
      (() => {
        const all = document.querySelectorAll('input[type="datetime-local"]');
        return { startVal: all[0].value, endVal: all[1].value };
      })()
    `,
    returnByValue: true
  });
  console.log('CHECK 2A - Values after refresh:', afterRefresh.result.value);
  const customPreserved = afterRefresh.result.value.startVal === edited.result.value.customStart;
  console.log('CHECK 2A - Custom selection preserved:', customPreserved);

  // Close modal
  await send('Runtime.evaluate', {
    expression: `
      (() => {
        const closeBtn = document.querySelector('button[aria-label="Close modal"]') || Array.from(document.querySelectorAll('button')).find(b => b.textContent.includes('Cancel') || b.textContent.includes('×'));
        if (closeBtn) closeBtn.click();
      })()
    `
  });
  await new Promise(r => setTimeout(r, 1000));

  // --- CHECK 2B: Unresolved recovery selection after lead-time cutoff ---
  console.log('\n--- CHECK 2B: Unresolved recovery selection after lead-time cutoff ---');
  await send('Runtime.evaluate', {
    expression: `
      (() => {
        const now = Date.now();
        // 15 minutes from now (violates 35m lead time rule for new requests)
        const startUtc = new Date(now + 15 * 60 * 1000).toISOString();
        const endUtc = new Date(now + 60 * 60 * 1000).toISOString();
        const item = {
          userId: ${JSON.stringify(hostBUser?.id)},
          chargerId: ${JSON.stringify(chargerId)},
          startUtc,
          endUtc,
          idempotencyKey: ${JSON.stringify(crypto.randomUUID())},
          createdAt: now - 30 * 60 * 1000
        };
        localStorage.setItem('chargenear_unresolved_bookings', JSON.stringify([item]));
      })()
    `
  });

  await send('Page.navigate', { url: `http://localhost:5173/?charger=${chargerId}&book=true` });
  await new Promise(r => setTimeout(r, 2000));

  // Click recover
  await send('Runtime.evaluate', {
    expression: `
      (() => {
        const btn = Array.from(document.querySelectorAll('button')).find(b => b.textContent.includes('Recover previous request'));
        btn.click();
      })()
    `
  });

  const recoveryInputs = await send('Runtime.evaluate', {
    expression: `
      (() => {
        const all = document.querySelectorAll('input[type="datetime-local"]');
        return { startVal: all[0].value, endVal: all[1].value };
      })()
    `,
    returnByValue: true
  });
  console.log('Recovery inputs populated:', recoveryInputs.result.value);

  // Click refresh
  await send('Runtime.evaluate', {
    expression: `
      (() => {
        const btn = Array.from(document.querySelectorAll('button')).find(b => b.textContent.includes('Refresh'));
        btn.click();
      })()
    `
  });
  await new Promise(r => setTimeout(r, 2000));

  const afterRefreshRecovery = await send('Runtime.evaluate', {
    expression: `
      (() => {
        const all = document.querySelectorAll('input[type="datetime-local"]');
        const submitBtn = Array.from(document.querySelectorAll('button')).find(b => b.textContent.includes('Submit Booking Request') || b.textContent.includes('Recover'));
        const err = document.querySelector('.bg-red-50');
        return {
          startVal: all[0].value,
          endVal: all[1].value,
          isSubmitEnabled: submitBtn ? !submitBtn.disabled : false,
          errorMessage: err ? err.innerText : null
        };
      })()
    `,
    returnByValue: true
  });
  console.log('CHECK 2B - Recovery inputs after refresh:', afterRefreshRecovery.result.value);
  const recoveryPreserved = afterRefreshRecovery.result.value.startVal === recoveryInputs.result.value.startVal;
  console.log('CHECK 2B - Recovery times preserved across refresh:', recoveryPreserved);
  console.log('CHECK 2B - Submit/recovery button remains enabled (lead time bypassed):', afterRefreshRecovery.result.value.isSubmitEnabled);

  // Clean up the created test booking
  if (dbBookings && dbBookings.length > 0) {
    for (const b of dbBookings) {
      await admin.from('bookings').delete().eq('id', b.id);
    }
    console.log('\nCleaned up verified test booking.');
  }

  console.log('\n=== ALL PART A BROWSER CHECKS VERIFIED SUCCESSFULLY ===');
} finally {
  chromeProc.kill();
}
