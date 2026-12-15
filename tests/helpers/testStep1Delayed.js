import { spawn } from 'node:child_process';
import { createClient } from '@supabase/supabase-js';

const supabaseUrl = process.env.TEST_SUPABASE_URL;
const serviceKey = process.env.TEST_SUPABASE_SERVICE_ROLE_KEY;
const admin = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });

const chromeProc = spawn('C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', [
  '--headless=new',
  '--remote-debugging-port=9222',
  '--disable-gpu',
  '--no-first-run',
  '--no-default-browser-check',
]);

let _wsUrl = null;
for (let i = 0; i < 30; i++) {
  await new Promise((r) => setTimeout(r, 200));
  try {
    const res = await fetch('http://127.0.0.1:9222/json/version');
    if (res.ok) {
      _wsUrl = (await res.json()).webSocketDebuggerUrl;
      break;
    }
  } catch {}
}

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

try {
  await send('Page.enable');
  await send('Runtime.enable');

  // Sign in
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
            passInput.value = ${JSON.stringify(process.env.TEST_HOST_B_PASSWORD)};
            passInput.dispatchEvent(new Event('input', { bubbles: true }));
            document.querySelector('button[type="submit"]').click();
            resolve();
          } else if (document.body.innerText.includes('host_b@test.local')) {
            resolve();
          } else {
            setTimeout(check, 100);
          }
        };
        check();
      })
    `,
    awaitPromise: true
  });

  await new Promise(r => setTimeout(r, 1500));

  // Navigate to charger with book=true
  const chargerId = '90c10c6a-d30d-4d97-ba1f-73f9d05205e8';
  await send('Page.navigate', { url: `http://localhost:5173/?charger=${chargerId}&book=true` });

  // Wait for dialog
  await send('Runtime.evaluate', {
    expression: `
      new Promise((resolve) => {
        const check = () => {
          if (document.querySelector('[role="dialog"]')) resolve();
          else setTimeout(check, 100);
        };
        check();
      })
    `,
    awaitPromise: true
  });
  console.log('Dialog opened');

  // Wait for submit button to be enabled
  await new Promise(r => setTimeout(r, 1500));

  // Intercept request_booking with 4000ms delay
  await send('Fetch.enable', {
    patterns: [{ urlPattern: '*request_booking*', requestStage: 'Request' }]
  });

  on('Fetch.requestPaused', async (params) => {
    console.log('[CDP] request_booking intercepted, delaying 4000ms...');
    setTimeout(async () => {
      try {
        await send('Fetch.continueRequest', { requestId: params.requestId });
        console.log('[CDP] Continued delayed request_booking');
      } catch (e) {
        console.log('[CDP] Error continuing:', e.message);
      }
    }, 4000);
  });

  // Click submit
  await send('Runtime.evaluate', {
    expression: `
      (() => {
        const btn = Array.from(document.querySelectorAll('button')).find(b => b.textContent.includes('Submit Booking Request'));
        btn.click();
      })()
    `
  });
  console.log('Submit clicked');

  await new Promise(r => setTimeout(r, 300));

  // Close modal
  await send('Runtime.evaluate', {
    expression: `
      (() => {
        const closeBtn = document.querySelector('button[aria-label="Close modal"]') || Array.from(document.querySelectorAll('button')).find(b => b.textContent.includes('Cancel') || b.textContent.includes('×'));
        closeBtn.click();
      })()
    `
  });
  console.log('Modal closed immediately');

  // Wait 5500ms
  await new Promise(r => setTimeout(r, 5500));

  // Check modal is hidden
  const isHidden = await send('Runtime.evaluate', {
    expression: `!document.querySelector('[role="dialog"]')`,
    returnByValue: true
  });
  console.log('Modal is still hidden after late response:', isHidden.result.value);

  await send('Fetch.disable');

  // Reopen modal
  await send('Page.navigate', { url: `http://localhost:5173/?charger=${chargerId}&book=true` });
  await new Promise(r => setTimeout(r, 2000));

  // Check unresolved discovery banner
  const bannerText = await send('Runtime.evaluate', {
    expression: `
      (() => {
        const b = document.querySelector('[role="region"][aria-label="Unresolved booking request recovery"]');
        return b ? b.innerText : null;
      })()
    `,
    returnByValue: true
  });
  console.log('Discovery banner:', bannerText.result.value);

  // Click Recover previous request
  await send('Runtime.evaluate', {
    expression: `
      (() => {
        const btn = Array.from(document.querySelectorAll('button')).find(b => b.textContent.includes('Recover previous request'));
        btn.click();
      })()
    `
  });
  console.log('Clicked recover button');

  // Wait for View B
  await send('Runtime.evaluate', {
    expression: `
      new Promise((resolve) => {
        const check = () => {
          const d = document.querySelector('[role="dialog"]');
          if (d && d.innerText.includes('Request sent · Awaiting host approval')) resolve();
          else setTimeout(check, 100);
        };
        setTimeout(resolve, 8000);
        check();
      })
    `,
    awaitPromise: true
  });

  // Query DB
  const { data: bks } = await admin.from('bookings').select('*');
  console.log('BOOKINGS IN DB:', bks?.length, bks);
} finally {
  ws.close();
  chromeProc.kill();
}
