// Signed licences for the Full recap on the website.
//
// 1. Polar sends the buyer back to /?checkout_id=<id>, using its {CHECKOUT_ID} placeholder in the success URL.
// 2. The page posts { checkout, device } to /licence/activate. `device` is a random ID the page keeps in this browser.
// 3. The Worker asks Polar's API about that checkout. Only status "succeeded" for the Full recap product counts.
// 4. Each checkout unlocks at most MAX_DEVICES devices. Asking again from a device already on the list costs nothing.
// 5. The licence is signed with Ed25519. The private key is the LICENCE_PRIVATE_KEY secret (PKCS #8, base64). The page holds
//    only the public key and checks the signature with WebCrypto, so nothing in the page can make a licence.
//    Browsers without Ed25519 in WebCrypto ask /licence/verify, which checks the same signature here.

export const MAX_DEVICES = 3;
// Polar's API. Tests may point the sandbox at a local fake with POLAR_API_ORIGIN; production always uses api.polar.sh.
// Pinned so Polar's default-version changes (e.g. 2027-01 on 11 Jan 2027) can't change behaviour silently.
export const POLAR_VERSION = '2026-10';
export const polarApi = env => env.POLAR_SANDBOX === 'true' ? env.POLAR_API_ORIGIN || 'https://sandbox-api.polar.sh' : 'https://api.polar.sh';
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const headers = { 'cache-control': 'private, no-store', 'x-robots-tag': 'noindex, nofollow', 'referrer-policy': 'no-referrer' };
const reply = (data, status = 200) => Response.json(data, { status, headers });

const encoder = new TextEncoder();
export const toBase64url = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
export const fromBase64url = text => Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - text.length % 4) % 4)), c => c.charCodeAt(0));
const fromBase64 = text => Uint8Array.from(atob(text.trim()), c => c.charCodeAt(0));

const keys = new Map();
async function keyPair(env) {
  let pair = keys.get(env.LICENCE_PRIVATE_KEY);
  if (!pair) {
    const der = fromBase64(env.LICENCE_PRIVATE_KEY);
    const signing = await crypto.subtle.importKey('pkcs8', der, { name: 'Ed25519' }, true, ['sign']);
    const { x } = await crypto.subtle.exportKey('jwk', signing); // the public half, so the Worker cannot drift from the private key
    const verifying = await crypto.subtle.importKey('raw', fromBase64url(x), { name: 'Ed25519' }, false, ['verify']);
    pair = { signing: await crypto.subtle.importKey('pkcs8', der, { name: 'Ed25519' }, false, ['sign']), verifying, publicKey: x };
    keys.set(env.LICENCE_PRIVATE_KEY, pair);
  }
  return pair;
}

export async function signLicence(env, payload) {
  const body = toBase64url(encoder.encode(JSON.stringify(payload)));
  const signature = await crypto.subtle.sign({ name: 'Ed25519' }, (await keyPair(env)).signing, encoder.encode(body));
  return `${body}.${toBase64url(signature)}`;
}

export async function verifyLicence(env, licence) {
  if (typeof licence !== 'string' || licence.length > 1000) return null;
  const [body, signature, extra] = licence.split('.');
  if (!body || !signature || extra !== undefined) return null;
  try {
    const ok = await crypto.subtle.verify({ name: 'Ed25519' }, (await keyPair(env)).verifying, fromBase64url(signature), encoder.encode(body));
    return ok ? JSON.parse(new TextDecoder().decode(fromBase64url(body))) : null;
  } catch {
    return null;
  }
}

async function readJson(request) {
  if (Number(request.headers.get('content-length')) > 1024) return null;
  const text = await request.text();
  if (text.length > 1024) return null;
  try { return JSON.parse(text); } catch { return null; }
}

// The price Polar's checkout will show this visitor. The Full recap has a GBP price (£2.99) and a USD price ($3.99) in
// Polar; Polar charges US buyers in dollars and everyone else in pounds. Keep these in step with the product in Polar.
const DOLLAR_COUNTRIES = new Set(['US', 'PR', 'GU', 'VI', 'AS', 'MP', 'UM']);
export const priceFor = country => DOLLAR_COUNTRIES.has(country) ? '$3.99' : '£2.99';

export async function licenceFetch(request, env) {
  const route = new URL(request.url).pathname.slice('/licence/'.length);
  if (request.method === 'GET' && route === 'price') return reply({ price: priceFor(request.cf?.country) });
  if (request.method !== 'POST' || request.headers.get('origin') !== env.SITE_ORIGIN) return reply({}, 403);
  if (route !== 'activate' && route !== 'verify') return reply({}, 404);
  if (!env.LICENCE_PRIVATE_KEY || !uuid.test(env.POLAR_PRODUCT_ID || '') || !env.POLAR_ACCESS_TOKEN) {
    return reply({ error: 'Unlocking is temporarily unavailable. Try again shortly.' }, 503);
  }
  if (env.LICENCE_LIMIT) {
    const { success } = await env.LICENCE_LIMIT.limit({ key: request.headers.get('cf-connecting-ip') || 'unknown' });
    if (!success) return reply({ error: 'Too many attempts. Try again in a minute.' }, 429);
  }
  const body = await readJson(request);
  if (!body) return reply({ error: 'Bad request.' }, 400);
  if (route === 'verify') {
    const payload = await verifyLicence(env, body.licence);
    return reply({ valid: Boolean(payload && payload.v === 1 && payload.d === body.device) });
  }
  const { checkout, device } = body;
  if (typeof checkout !== 'string' || !uuid.test(checkout) || typeof device !== 'string' || !uuid.test(device)) {
    return reply({ error: 'This checkout link is incomplete. Check your Polar receipt.' }, 400);
  }
  try {
    const ledger = env.LICENCES.get(env.LICENCES.idFromName(checkout.toLowerCase()));
    return await ledger.fetch('https://licence.internal/activate', {
      method: 'POST', body: JSON.stringify({ checkout: checkout.toLowerCase(), device: device.toLowerCase() }),
    });
  } catch {
    return reply({ error: 'Couldn’t reach the unlock service. Try again shortly.' }, 502);
  }
}

// One ledger per Polar checkout: whether Polar has confirmed it, and the devices it has unlocked.
export class LicenceLedger {
  constructor(ctx, env) {
    this.storage = ctx.storage;
    this.env = env;
    this.queue = Promise.resolve();
  }

  // Requests run one at a time, so two devices cannot both take the last slot while Polar is being asked.
  serial(action) {
    const result = this.queue.then(action);
    this.queue = result.catch(() => {});
    return result;
  }

  async polarCheckout(id) {
    const response = await fetch(`${polarApi(this.env)}/v1/checkouts/${id}`, {
      headers: { authorization: `Bearer ${this.env.POLAR_ACCESS_TOKEN}`, 'polar-version': POLAR_VERSION },
      signal: AbortSignal.timeout(10_000),
    });
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`Polar returned ${response.status}`);
    return response.json();
  }

  fetch(request) {
    return this.serial(async () => {
      const { checkout, device } = await request.json();
      let ledger = (await this.storage.get('ledger')) || { checkout, paid: false, devices: [] };
      if (!ledger.paid) {
        let details;
        try { details = await this.polarCheckout(checkout); } catch { return reply({ error: 'Couldn’t reach Polar. Try again shortly.' }, 502); }
        if (!details || details.id !== checkout) return reply({ error: 'This checkout wasn’t found. Check your Polar receipt.' }, 404);
        if (details.product_id !== this.env.POLAR_PRODUCT_ID) return reply({ error: 'This checkout isn’t for the Yapstats Full recap.' }, 403);
        if (details.status === 'open' || details.status === 'confirmed') return reply({ state: 'pending' }, 202);
        if (details.status !== 'succeeded') return reply({ error: 'This checkout wasn’t paid, so there’s nothing to unlock.' }, 402);
        ledger = { ...ledger, paid: true, paidAt: Date.now() };
        await this.storage.put('ledger', ledger);
      }
      if (!ledger.devices.includes(device)) {
        if (ledger.devices.length >= MAX_DEVICES) {
          return reply({ error: `This purchase is already unlocked on ${MAX_DEVICES} devices. Contact hello@yapstats.tech if you need help.` }, 409);
        }
        ledger = { ...ledger, devices: [...ledger.devices, device] };
        await this.storage.put('ledger', ledger);
      }
      const licence = await signLicence(this.env, { v: 1, c: checkout, d: device, p: this.env.POLAR_PRODUCT_ID, t: Date.now() });
      return reply({ state: 'paid', licence, devices: ledger.devices.length, max: MAX_DEVICES });
    });
  }
}
