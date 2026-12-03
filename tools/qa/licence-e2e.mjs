// End-to-end check of the signed-licence unlock: real page in headless Chrome, real worker.mjs in Node, and either
// Polar's sandbox (default) or an in-process fake Polar (--mock).
//
//   node tools/qa/licence-e2e.mjs --mock
//   node tools/qa/licence-e2e.mjs --mock --wrangler   # the worker runs in local workerd via `npx wrangler dev`
//   node tools/qa/licence-e2e.mjs                 # sandbox: reads ~/.yapstats/polar-sandbox.env
//   node tools/qa/licence-e2e.mjs --headed        # sandbox, but you type the test card yourself in the opened window
//
// ~/.yapstats/polar-sandbox.env holds POLAR_SANDBOX_TOKEN=<sandbox organization access token> and optionally
// POLAR_SANDBOX_PRODUCT_ID=<a one-time product>; without it a £2.99 test product is created in the sandbox.
// The licence key pair is made fresh for each run. The production key is never used. No email is sent: the Resend call
// is answered here. The chat is a synthetic export written by this script.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir, homedir } from 'node:os';
import { join } from 'node:path';
import { rewritePage, startLocalWorker } from './local-worker.mjs';

const MOCK = process.argv.includes('--mock');
const WRANGLER = process.argv.includes('--wrangler'); // run the worker under `wrangler dev` (workerd) instead of Node
const HEADED = process.argv.includes('--headed');
const PORT = WRANGLER ? 8787 : 8788;
const FAKE_PORT = 8789;
const FAKE_ORIGIN = `http://127.0.0.1:${FAKE_PORT}`;
const ORIGIN = `http://127.0.0.1:${PORT}`;
const API = 'https://sandbox-api.polar.sh';
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const results = [];
async function step(name, action) {
  const started = Date.now();
  try {
    const detail = await action();
    results.push({ name, ok: true, ms: Date.now() - started, detail });
    console.log(`PASS ${name}${detail ? ` (${detail})` : ''}`);
  } catch (error) {
    results.push({ name, ok: false, ms: Date.now() - started, detail: error.message });
    console.log(`FAIL ${name}: ${error.message}`);
  }
}

// ---------- the licence key pair for this run ----------
const pair = generateKeyPairSync('ed25519');
const privateKey = pair.privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64');
const publicKey = pair.publicKey.export({ format: 'jwk' }).x;

// ---------- Polar: sandbox or fake ----------
let token = '', productId = '', checkoutLinkUrl = '';
const realFetch = globalThis.fetch;
const sentMail = [];
const fake = { checkouts: new Map() };

function readSandboxEnv() {
  const file = join(homedir(), '.yapstats', 'polar-sandbox.env');
  if (!existsSync(file)) throw new Error(`Missing ${file}. Put POLAR_SANDBOX_TOKEN=... in it (see the header of this script).`);
  const vars = Object.fromEntries(readFileSync(file, 'utf8').split('\n').map(l => l.trim()).filter(l => l && !l.startsWith('#'))
    .map(l => [l.slice(0, l.indexOf('=')).trim(), l.slice(l.indexOf('=') + 1).trim().replace(/^["']|["']$/g, '')]));
  return vars;
}
const polar = async (path, body, method = body ? 'POST' : 'GET') => {
  const response = await realFetch(API + path, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined });
  const text = await response.text();
  if (!response.ok) throw new Error(`Polar ${method} ${path} → ${response.status}: ${text.slice(0, 300)}`);
  return JSON.parse(text);
};

function fakeCheckout({ products, metadata = {}, success_url }) {
  const id = randomUUID();
  const checkout = { id, status: 'open', product_id: products[0], metadata, success_url, url: `https://sandbox.polar.sh/__fake-polar/pay/${id}`, // the worker only accepts Polar hosts
    expires_at: new Date(Date.now() + 3600_000).toISOString(), customer_email: null };
  fake.checkouts.set(id, checkout);
  return checkout;
}

// In Node, the worker's Resend call is answered here, so no email goes out. Under wrangler dev the fake buyer has no
// email, so the worker never calls Resend at all.
globalThis.fetch = async (input, init = {}) => {
  const url = new URL(input instanceof Request ? input.url : input);
  if (url.hostname === 'api.resend.com') {
    sentMail.push(JSON.parse(init.body));
    return new Response('{"id":"e2e"}', { status: 201 });
  }
  if (url.hostname === 'api.polar.sh') throw new Error('The worker called production Polar during a test');
  return realFetch(input, init);
};

// Fake Polar (--mock): its API and hosted pages on FAKE_ORIGIN. The worker reaches it through POLAR_API_ORIGIN, which
// only takes effect when POLAR_SANDBOX is "true". Checkout URLs carry a Polar host because the worker accepts no other.
const localPay = url => url.replace('https://sandbox.polar.sh/__fake-polar', FAKE_ORIGIN);
async function fakePolar(request) {
  const url = new URL(request.url);
  if (url.pathname === '/v1/checkouts/' && request.method === 'POST') return Response.json(fakeCheckout(await request.json()), { status: 201 });
  const apiId = url.pathname.match(/^\/v1\/checkouts\/([0-9a-f-]{36})$/)?.[1];
  if (apiId) {
    if (request.headers.get('authorization') !== `Bearer ${token}`) return Response.json({ detail: 'Unauthorized' }, { status: 401 });
    const checkout = fake.checkouts.get(apiId);
    return checkout ? Response.json(checkout) : Response.json({ detail: 'Not found' }, { status: 404 });
  }
  if (url.pathname === '/link') {
    const checkout = fakeCheckout({ products: [productId], success_url: `${ORIGIN}/?checkout_id={CHECKOUT_ID}` });
    return Response.redirect(localPay(checkout.url), 303);
  }
  const id = url.pathname.match(/^\/pay\/([0-9a-f-]{36})$/)?.[1];
  const checkout = fake.checkouts.get(id);
  if (!checkout) return new Response('no checkout', { status: 404 });
  if (request.method === 'POST') {
    checkout.status = 'succeeded';
    checkout.customer_email = WRANGLER ? null : 'buyer@example.com';
    return Response.redirect(checkout.success_url.replace('{CHECKOUT_ID}', id), 303);
  }
  return new Response(`<!doctype html><form method="post"><button id="pay">Pay £2.99</button></form>`, { headers: { 'content-type': 'text/html' } });
}
async function startFakePolar() {
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const response = await fakePolar(new Request(FAKE_ORIGIN + req.url, { method: req.method, headers: req.headers,
      body: ['GET', 'HEAD'].includes(req.method) ? undefined : Buffer.concat(chunks) }));
    res.writeHead(response.status, Object.fromEntries(response.headers));
    res.end(Buffer.from(await response.arrayBuffer()));
  });
  await new Promise(resolve => server.listen(FAKE_PORT, '127.0.0.1', resolve));
  return server;
}

// Run the real worker under `wrangler dev` (local workerd), with a copy of public/ whose page carries this run's public key.
async function startWrangler(vars, secrets, constants) {
  const repo = new URL('../../', import.meta.url).pathname;
  const dir = join(repo, '.wrangler', 'e2e');
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  cpSync(join(repo, 'public'), join(dir, 'public'), { recursive: true });
  writeFileSync(join(dir, 'public', 'index.html'), rewritePage(readFileSync(join(repo, 'public', 'index.html'), 'utf8'), constants));
  const config = JSON.parse(readFileSync(join(repo, 'wrangler.jsonc'), 'utf8'));
  config.main = join(repo, 'worker.mjs');
  config.assets.directory = join(dir, 'public');
  config.vars = { ...config.vars, ...vars };
  delete config.triggers; // no social-poster cron during the test
  writeFileSync(join(dir, 'wrangler.jsonc'), JSON.stringify(config, null, 2));
  writeFileSync(join(dir, '.dev.vars'), Object.entries(secrets).map(([k, v]) => `${k}=${v}`).join('\n') + '\n', { mode: 0o600 });
  const child = spawn('npx', ['--yes', 'wrangler@4', 'dev', '--config', join(dir, 'wrangler.jsonc'), '--ip', '127.0.0.1', '--port', String(PORT),
    '--persist-to', join(dir, 'state'), '--show-interactive-dev-session=false'], { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  let output = '';
  child.stdout.on('data', d => { output += d; });
  child.stderr.on('data', d => { output += d; });
  for (let i = 0; i < 240; i++) {
    await sleep(500);
    if (child.exitCode !== null) throw new Error(`wrangler dev exited:\n${output.slice(-2000)}`);
    try { if ((await realFetch(ORIGIN + '/')).ok) break; } catch {}
    if (i === 239) throw new Error(`wrangler dev did not start:\n${output.slice(-2000)}`);
  }
  const version = output.match(/wrangler (\d+\.\d+\.\d+)/)?.[1];
  return { output: () => output, version, close: async () => { try { process.kill(-child.pid, 'SIGTERM'); } catch {} await sleep(500); rmSync(join(dir, '.dev.vars'), { force: true }); } };
}

// ---------- Chrome over the DevTools protocol ----------
const profile = mkdtempSync(join(tmpdir(), 'yapstats-e2e-'));
const chrome = spawn(CHROME, [...(HEADED ? [] : ['--headless=new']), '--remote-debugging-port=9334', `--user-data-dir=${profile}`,
  '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--disable-sync', 'about:blank'], { stdio: 'ignore' });
let wsUrl;
for (let i = 0; i < 50 && !wsUrl; i++) { await sleep(200); try { wsUrl = (await (await realFetch('http://127.0.0.1:9334/json/version')).json()).webSocketDebuggerUrl; } catch {} }
const ws = new WebSocket(wsUrl);
await new Promise(r => ws.addEventListener('open', r, { once: true }));
let seq = 0;
const pending = new Map(), handlers = new Set();
ws.addEventListener('message', e => {
  const m = JSON.parse(e.data);
  if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.rej(new Error(m.error.message)) : p.res(m.result); }
  else for (const h of handlers) h(m);
});
const send = (method, params = {}, sessionId) => new Promise((res, rej) => {
  const id = ++seq; pending.set(id, { res, rej }); ws.send(JSON.stringify({ id, method, params, sessionId }));
});

// One tab. `context` gives a separate browser profile (its own localStorage), i.e. another device.
async function tab(context) {
  const { targetId } = await send('Target.createTarget', { url: 'about:blank', ...(context ? { browserContextId: context } : {}) });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  const s = (m, p) => send(m, p, sessionId);
  const errors = [];
  handlers.add(m => {
    if (m.sessionId !== sessionId) return;
    if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
  });
  await s('Runtime.enable'); await s('Page.enable'); await s('DOM.enable');
  await s('Emulation.setDeviceMetricsOverride', { width: 430, height: 900, deviceScaleFactor: 2, mobile: false });
  const ev = async expression => {
    const r = await s('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || 'eval failed');
    return r.result.value;
  };
  const until = async (expression, ms = 30_000, what = expression) => {
    const end = Date.now() + ms;
    while (Date.now() < end) { try { const v = await ev(expression); if (v) return v; } catch {} await sleep(300); }
    throw new Error(`timed out waiting for ${what}`);
  };
  const go = async url => { await s('Page.navigate', { url }); await sleep(800); };
  const setFile = async (selector, path) => {
    const { root } = await s('DOM.getDocument', { depth: -1, pierce: true });
    const { nodeId } = await s('DOM.querySelector', { nodeId: root.nodeId, selector });
    await s('DOM.setFileInputFiles', { nodeId, files: [path] });
  };
  const shot = async name => { const { data } = await s('Page.captureScreenshot', { format: 'png' }); writeFileSync(join(profile, `${name}.png`), Buffer.from(data, 'base64')); };
  const type = text => s('Input.insertText', { text });
  const key = async (k, code = k) => {
    await s('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code, windowsVirtualKeyCode: k === 'Tab' ? 9 : 13 });
    await s('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: k === 'Tab' ? 9 : 13 });
  };
  const click = async (x, y) => {
    for (const type of ['mousePressed', 'mouseReleased']) await s('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
  };
  return { ev, until, go, setFile, shot, type, key, click, errors, s, close: () => send('Target.closeTarget', { targetId }) };
}
const device = async () => {
  const context = (await send('Target.createBrowserContext')).browserContextId;
  return Object.assign(await tab(context), { context });
};
// The page script runs in a closure, so read the unlock from the page itself: the landing offer hides once unlocked.
const OWNED = `document.getElementById('heroOffer').hidden`;
const state = t => t.ev(`({ owned: ${OWNED}, licence: localStorage.getItem('yapstats-licence'), device: localStorage.getItem('yapstats-device'),
  message: document.getElementById('deliveryReturnText')?.textContent || '', path: location.pathname + location.search + location.hash })`);

// Pay on Polar's sandbox checkout page with Stripe's success test card. With --headed, a person does it instead.
async function pay(t, email = 'e2e-buyer@example.com') {
  if (MOCK) { await t.until(`document.getElementById('pay')`); await t.ev(`document.getElementById('pay').click()`); return; }
  if (HEADED) { console.log('  → Pay in the open Chrome window: card 4242 4242 4242 4242, any future date, any CVC.'); return; }
  await t.until(`document.querySelector('input[type=email], input[name=email]')`, 45_000, 'Polar checkout form');
  await t.ev(`(() => { const e = document.querySelector('input[type=email], input[name=email]'); e.focus(); e.select(); })()`);
  await t.type(email);
  // The card form is a Stripe iframe on another origin: click into its first field, then type with Tab between fields.
  const box = await t.until(`(() => { const f = [...document.querySelectorAll('iframe')].find(f => /stripe/.test(f.src) && f.getBoundingClientRect().height > 30);
    if (!f) return null; f.scrollIntoView({ block: 'center' }); const r = f.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; })()`, 45_000, 'Stripe card frame');
  await sleep(1500);
  await t.click(box.x + 40, box.y + Math.min(box.h / 2, 60));
  await sleep(500);
  for (const [i, part] of ['4242424242424242', '1234', '123'].entries()) {
    for (const ch of part) { await t.type(ch); await sleep(30); }
    if (i < 2) await sleep(300);
  }
  // Billing fields Polar may ask for, outside the Stripe frame.
  await t.ev(`(() => { const n = document.querySelector('input[name=customer_name], input[autocomplete=name]'); if (n && !n.value) { n.focus(); } })()`);
  if (await t.ev(`document.activeElement?.matches?.('input[name=customer_name], input[autocomplete=name]') || false`)) await t.type('E2E Buyer');
  await t.shot('polar-before-pay');
  await t.ev(`(() => { const b = [...document.querySelectorAll('button[type=submit], button')].find(b => /pay|buy|purchase|complete/i.test(b.textContent)); b?.click(); return Boolean(b); })()`);
}

// ---------- a synthetic chat export (written here; no real chat) ----------
function syntheticChat() {
  const people = ['Ana', 'Ben', 'Cleo', 'Dev'];
  const lines = [];
  let t = Date.UTC(2026, 0, 3, 9, 0);
  for (let i = 0; i < 400; i++) {
    const d = new Date(t += 37 * 60_000 + (i % 7) * 11 * 60_000);
    const stamp = `${String(d.getUTCDate()).padStart(2, '0')}/${String(d.getUTCMonth() + 1).padStart(2, '0')}/${d.getUTCFullYear()}, ${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
    lines.push(`${stamp} - ${people[(i * 7 + (i >> 3)) % 4]}: ${['anyone up for pizza', 'hahaha no way', 'on my way', 'did you see the match 😂', 'running late again', 'who left the oven on'][i % 6]}`);
  }
  const file = join(profile, 'WhatsApp Chat with Test Flat.txt');
  writeFileSync(file, lines.join('\n') + '\n');
  return file;
}

// ---------- run ----------
let server, fakeServer;
try {
  if (MOCK) {
    productId = randomUUID();
    token = 'fake-' + randomUUID();
    checkoutLinkUrl = `${FAKE_ORIGIN}/link`;
    fakeServer = await startFakePolar();
  } else {
    const vars = readSandboxEnv();
    token = vars.POLAR_SANDBOX_TOKEN;
    assert.ok(token, 'POLAR_SANDBOX_TOKEN is empty');
    await step('sandbox: product ready', async () => {
      productId = vars.POLAR_SANDBOX_PRODUCT_ID || (await polar('/v1/products/', {
        name: 'Yapstats Full recap (E2E test)', prices: [{ amount_type: 'fixed', price_amount: 299, price_currency: 'gbp' }],
      })).id;
      return vars.POLAR_SANDBOX_PRODUCT_ID ? 'given' : `created ${productId}`;
    });
    await step('sandbox: checkout link with {CHECKOUT_ID} success URL', async () => {
      const link = await polar('/v1/checkout-links/', { payment_processor: 'stripe', products: [productId],
        label: 'Yapstats licence E2E', success_url: `${ORIGIN}/?checkout_id={CHECKOUT_ID}` });
      checkoutLinkUrl = link.url;
      assert.match(link.success_url, /checkout_id=\{CHECKOUT_ID\}/);
      return link.url;
    });
  }

  const vars = { SITE_ORIGIN: ORIGIN, POLAR_SANDBOX: 'true', POLAR_PRODUCT_ID: productId, RECAP_EMAIL_ENABLED: 'true',
    EMAIL_FROM: 'recaps@send.yapstats.tech', ...(MOCK ? { POLAR_API_ORIGIN: FAKE_ORIGIN } : {}) };
  const secrets = { POLAR_ACCESS_TOKEN: token, LICENCE_PRIVATE_KEY: privateKey, RESEND_API_KEY: 'e2e-not-used' };
  const constants = { LICENCE_PUBLIC_KEY: publicKey, CHECKOUT_URL: checkoutLinkUrl };
  server = WRANGLER ? await startWrangler(vars, secrets, constants)
    : await startLocalWorker({ port: PORT, vars: { ...vars, ...secrets }, constants });
  console.log(WRANGLER ? `worker running in workerd (wrangler ${server.version || '?'}) at ${ORIGIN}` : `worker running in Node at ${ORIGIN}`);
  const activate = (checkout, deviceId) => realFetch(`${ORIGIN}/licence/activate`, { method: 'POST',
    headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify({ checkout, device: deviceId }) });

  // ---- 1. "Just unlock": the static checkout link ----
  const phoneA = await device();
  let paidCheckout;
  await step('page: no unlock before paying, buy links point at the checkout link', async () => {
    await phoneA.go(ORIGIN + '/');
    const s = await state(phoneA);
    assert.equal(s.owned, false);
    assert.equal(s.licence, null);
    const hrefs = await phoneA.ev(`[...document.querySelectorAll('.checkout-link')].map(a => a.href)`);
    assert.ok(hrefs.length > 0 && hrefs.every(h => h === new URL(checkoutLinkUrl).href), hrefs.join(' '));
    assert.doesNotMatch(await phoneA.ev('document.documentElement.outerHTML'), /yap-1e656267c3|UNLOCK_CODE/);
    return `${hrefs.length} buy links`;
  });
  await step('"Just unlock": pay on Polar, come back, licence issued and checked by the page', async () => {
    await phoneA.go(checkoutLinkUrl);
    await pay(phoneA);
    await phoneA.until(`location.origin === '${ORIGIN}' && document.getElementById('deliveryReturnText')?.textContent.includes('unlocked')`,
      HEADED ? 600_000 : 90_000, 'return to the site and unlock');
    const s = await state(phoneA);
    paidCheckout = new URL(await phoneA.ev('document.referrer || ""') || 'http://x/').searchParams.get('checkout_id');
    assert.equal(s.owned, true);
    assert.match(s.licence, /^[\w-]+\.[\w-]+$/);
    const payload = JSON.parse(Buffer.from(s.licence.split('.')[0], 'base64url'));
    paidCheckout = payload.c;
    assert.equal(payload.d, s.device);
    assert.equal(payload.p, productId);
    assert.equal(s.path, '/', 'checkout_id removed from the address bar');
    await phoneA.shot('1-just-unlock');
    return `checkout ${paidCheckout.slice(0, 8)}…, "${s.message}"`;
  });
  await step('the licence survives a reload (checked again with WebCrypto, no server call)', async () => {
    await phoneA.go(ORIGIN + '/');
    await phoneA.until(OWNED, 5000);
    return 'still unlocked';
  });
  await step('a tampered licence is refused by the page', async () => {
    const good = (await state(phoneA)).licence;
    const [body, sig] = good.split('.');
    const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(body, 'base64url')), d: randomUUID() })).toString('base64url');
    for (const bad of [`${body}.${sig.slice(0, -4)}AAAA`, `${forged}.${sig}`, 'yap-1e656267c3']) {
      await phoneA.ev(`localStorage.setItem('yapstats-licence', ${JSON.stringify(bad)})`);
      await phoneA.go(ORIGIN + '/');
      await sleep(700);
      assert.equal(await phoneA.ev(OWNED), false, bad.slice(0, 20));
    }
    await phoneA.ev(`localStorage.setItem('yapstats-licence', ${JSON.stringify(good)})`);
    return '3 forgeries refused';
  });
  await step('a licence copied to another browser does not unlock it', async () => {
    const licence = (await state(phoneA)).licence;
    const other = await device();
    await other.go(ORIGIN + '/');
    await other.ev(`localStorage.setItem('yapstats-licence', ${JSON.stringify(licence)})`);
    await other.go(ORIGIN + '/');
    await sleep(700);
    assert.equal(await other.ev(OWNED), false);
    await other.close();
    return 'refused: signed for a different device ID';
  });
  await step('the same checkout unlocks devices 2 and 3, and refuses a 4th', async () => {
    const msgs = [];
    for (const n of [2, 3, 4]) {
      const t = await device();
      await t.go(`${ORIGIN}/?checkout_id=${paidCheckout}`);
      await t.until(`!/Checking/.test(document.getElementById('deliveryReturnText').textContent)`, 20_000);
      const s = await state(t);
      msgs.push(`#${n}: ${s.owned ? 'unlocked' : 'refused'}`);
      if (n < 4) assert.equal(s.owned, true, `device ${n}`);
      else { assert.equal(s.owned, false); assert.match(s.message, /already unlocked on 3 devices/); await t.shot('4-fourth-device'); }
      await t.close();
    }
    const again = await activate(paidCheckout, (await state(phoneA)).device);
    assert.equal(again.status, 200, 'device 1 can still ask again');
    return msgs.join(', ');
  });

  // ---- 2. Unpaid and unknown checkouts ----
  await step('an unpaid checkout issues nothing (Polar status "open")', async () => {
    const open = MOCK ? fakeCheckout({ products: [productId], success_url: ORIGIN })
      : await polar('/v1/checkouts/', { products: [productId], success_url: `${ORIGIN}/?checkout_id={CHECKOUT_ID}` });
    const response = await activate(open.id, randomUUID());
    const body = await response.json();
    assert.equal(response.status, 202);
    assert.equal(body.licence, undefined);
    return `202 ${JSON.stringify(body)}`;
  });
  await step('an unknown checkout ID issues nothing', async () => {
    const response = await activate(randomUUID(), randomUUID());
    assert.equal(response.status, 404);
    return `404 ${(await response.json()).error}`;
  });

  // ---- 3. "Email my cards": Worker-made checkout, same licence flow, plus the download link ----
  await step('"Email my cards": open recap unlocks itself, licence issued, download link shown', async () => {
    const phone = await device();
    await phone.go(ORIGIN + '/');
    await phone.setFile('#file', syntheticChat());
    await phone.until(`document.querySelector('.pack-buy')?.offsetParent`, 20_000, 'recap with offer');
    assert.equal(await phone.ev(OWNED), false);
    await phone.ev(`document.querySelector('.pack-buy').click()`);
    await phone.until(`document.getElementById('emailRecap').open`, 5000, 'buy dialog');
    assert.equal(await phone.ev(`document.getElementById('skipEmailRecap').href`), new URL(checkoutLinkUrl).href, '"Just unlock" uses the checkout link');
    await phone.ev(`document.getElementById('prepareEmailRecap').click()`);
    const url = await phone.until(`!document.getElementById('emailCheckout').hidden && document.getElementById('emailCheckout').href`, 60_000, 'checkout URL');
    assert.match(url, /^https:\/\/sandbox(-buy)?\.polar\.sh\//);
    // Polar's own record of the success URL keeps the placeholder.
    const checkoutId = url.match(/([0-9a-f-]{36})(?:[/?#]|$)/)?.[1];
    const checkout = MOCK ? [...fake.checkouts.values()].find(c => c.metadata?.yapstats_delivery) : await polar(`/v1/checkouts/${checkoutId}`);
    assert.match(checkout.success_url, /\?checkout_id=\{CHECKOUT_ID\}&recap-email=return#/);
    const polarTab = await tab(phone.context); // the link opens a new tab in the same browser
    await phone.ev(`document.getElementById('emailCheckout').click()`);
    await polarTab.go(MOCK ? localPay(url) : url);
    await pay(polarTab, 'e2e-email@example.com');
    await polarTab.until(`location.origin === '${ORIGIN}' && /unlocked on this device/.test(document.getElementById('deliveryReturnText')?.textContent)`,
      HEADED ? 600_000 : 90_000, 'unlock after email checkout');
    await polarTab.until(`!document.getElementById('deliveryDownload').hidden`, 60_000, 'download link');
    const message = await polarTab.ev(`document.getElementById('deliveryReturnText').textContent`);
    await polarTab.shot('3-email-return');
    // The other tab, with the recap still open, picks up the licence through the storage event.
    await phone.until(OWNED, 10_000, 'original tab unlocked');
    assert.equal(await phone.ev(`document.querySelectorAll('.pack-buy').length`), 0, 'offer gone from the open recap');
    await phone.shot('3-original-tab');
    await sleep(2500); // let the delivery alarm send
    return `"${message}"; emails answered locally: ${sentMail.length}`;
  });
} catch (error) {
  results.push({ name: 'setup', ok: false, detail: error.message });
  console.log('FAIL setup:', error.message);
} finally {
  await server?.close();
  fakeServer?.close();
  chrome.kill();
  const failed = results.filter(r => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} passed (${MOCK ? 'fake Polar' : 'Polar sandbox'}, worker in ${WRANGLER ? 'workerd via wrangler dev' : 'Node'}). Screenshots: ${profile}`);
  writeFileSync(join(profile, 'results.json'), JSON.stringify(results, null, 2));
  process.exit(failed ? 1 : 0);
}
