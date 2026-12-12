import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';
import worker from '../worker.mjs';
import { LicenceLedger, MAX_DEVICES, polarApi, signLicence } from '../licence.mjs';

const site = 'https://yapstats.tech';
const product = 'd3d54df7-8c45-4edd-81ae-f26c7c5503e2';
const checkout = '3188edbe-5c21-405e-890d-9c066980a798';
const devices = ['0b3c1a52-7a0e-4c8e-9a51-6d2f6c1d0a01', '1c4d2b63-8b1f-4d9f-8b62-7e3a7d2e1b02', '2d5e3c74-9c2a-4ea0-9c73-8f4b8e3f2c03',
  '3e6f4d85-ad3b-4fb1-ad84-905c9f403d04'];
const pair = generateKeyPairSync('ed25519');
const privateKey = pair.privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64');
const publicKey = pair.publicKey.export({ format: 'jwk' }).x;
const other = generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64');

// A fake Polar: the test sets what GET /v1/checkouts/<id> answers and counts the calls.
function fixture({ key = privateKey, limited = false } = {}) {
  const polar = { calls: 0, status: 'succeeded', product, found: true, down: false };
  const objects = new Map();
  const env = {
    SITE_ORIGIN: site, POLAR_PRODUCT_ID: product, POLAR_ACCESS_TOKEN: 'test-polar-token', LICENCE_PRIVATE_KEY: key,
    LICENCE_LIMIT: { limit: async () => ({ success: !limited }) },
    ASSETS: { fetch: () => new Response('page') },
  };
  env.LICENCES = {
    idFromName: name => name,
    get(id) {
      if (!objects.has(id)) {
        const values = new Map();
        const storage = { async get(k) { return structuredClone(values.get(k)); }, async put(k, v) { values.set(k, structuredClone(v)); } };
        objects.set(id, { values, object: new LicenceLedger({ storage }, env) });
      }
      const { object } = objects.get(id);
      return { fetch: (input, init) => object.fetch(new Request(input, init)) };
    },
  };
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    if (!url.startsWith('https://api.polar.sh/v1/checkouts/')) return realFetch(input, init);
    polar.calls++;
    assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer test-polar-token');
    assert.equal(new Headers(init?.headers).get('polar-version'), '2026-10');
    if (polar.down) return new Response('{}', { status: 503 });
    if (!polar.found) return new Response('{}', { status: 404 });
    return Response.json({ id: url.split('/').pop(), status: polar.status, product_id: polar.product });
  };
  const restore = () => { globalThis.fetch = realFetch; };
  const activate = (device, { id = checkout, origin = site } = {}) => worker.fetch(new Request(`${site}/licence/activate`, {
    method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ checkout: id, device }),
  }), env);
  const verify = (licence, device) => worker.fetch(new Request(`${site}/licence/verify`, {
    method: 'POST', headers: { origin: site, 'content-type': 'application/json' }, body: JSON.stringify({ licence, device }),
  }), env);
  return { env, polar, objects, activate, verify, restore };
}

async function checkSignature(licence, key = publicKey) {
  const [body, signature] = licence.split('.');
  const raw = text => Buffer.from(text, 'base64url');
  const verifying = await crypto.subtle.importKey('raw', raw(key), { name: 'Ed25519' }, false, ['verify']);
  return { ok: await crypto.subtle.verify({ name: 'Ed25519' }, verifying, raw(signature), new TextEncoder().encode(body)),
    payload: JSON.parse(raw(body).toString()) };
}

test('a succeeded checkout for the Full recap gets an Ed25519-signed licence for that device', async t => {
  const f = fixture(); t.after(f.restore);
  const response = await f.activate(devices[0]);
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.state, 'paid');
  assert.deepEqual([result.devices, result.max], [1, MAX_DEVICES]);
  const { ok, payload } = await checkSignature(result.licence);
  assert.ok(ok);
  assert.deepEqual([payload.v, payload.c, payload.d, payload.p], [1, checkout, devices[0], product]);
  assert.equal((await checkSignature(result.licence, generateKeyPairSync('ed25519').publicKey.export({ format: 'jwk' }).x)).ok, false);
});

test('each checkout unlocks at most 3 devices; a device already on the list can ask again', async t => {
  const f = fixture(); t.after(f.restore);
  for (const device of devices.slice(0, 3)) assert.equal((await f.activate(device)).status, 200);
  const again = await f.activate(devices[1]);
  assert.equal(again.status, 200);
  assert.equal((await again.json()).devices, 3);
  const fourth = await f.activate(devices[3]);
  assert.equal(fourth.status, 409);
  assert.match((await fourth.json()).error, /already unlocked on 3 devices/);
  assert.equal(f.polar.calls, 1, 'Polar is asked once; after that the ledger remembers the payment');
});

test('two devices racing for the last slot cannot both get it', async t => {
  const f = fixture(); t.after(f.restore);
  await f.activate(devices[0]);
  await f.activate(devices[1]);
  const results = await Promise.all([f.activate(devices[2]), f.activate(devices[3])]);
  assert.deepEqual(results.map(r => r.status).sort(), [200, 409]);
});

test('nothing is issued until Polar says succeeded', async t => {
  const f = fixture(); t.after(f.restore);
  for (const status of ['open', 'confirmed']) {
    f.polar.status = status;
    const response = await f.activate(devices[0]);
    assert.equal(response.status, 202, status);
    assert.equal((await response.json()).licence, undefined);
  }
  for (const status of ['failed', 'expired']) {
    f.polar.status = status;
    assert.equal((await f.activate(devices[0])).status, 402, status);
  }
  f.polar.status = 'succeeded';
  assert.equal((await f.activate(devices[0])).status, 200);
});

test('a checkout for another product, an unknown checkout or a Polar outage issues nothing', async t => {
  const f = fixture(); t.after(f.restore);
  f.polar.product = 'aaaaaaaa-8c45-4edd-81ae-f26c7c5503e2';
  assert.equal((await f.activate(devices[0])).status, 403);
  f.polar.product = product;
  f.polar.found = false;
  assert.equal((await f.activate(devices[0])).status, 404);
  f.polar.found = true;
  f.polar.down = true;
  assert.equal((await f.activate(devices[0])).status, 502);
  f.polar.down = false;
  assert.equal((await f.activate(devices[0])).status, 200, 'a later try still works');
});

test('bad input, other sites, GETs and unknown routes are refused before Polar is asked', async t => {
  const f = fixture(); t.after(f.restore);
  assert.equal((await f.activate(devices[0], { id: 'not-a-checkout' })).status, 400);
  assert.equal((await f.activate('device')).status, 400);
  assert.equal((await f.activate(devices[0], { origin: 'https://example.com' })).status, 403);
  assert.equal((await worker.fetch(new Request(`${site}/licence/activate`), f.env)).status, 403);
  assert.equal((await worker.fetch(new Request(`${site}/licence/other`, { method: 'POST', headers: { origin: site } }), f.env)).status, 404);
  assert.equal((await worker.fetch(new Request(`${site}/licence/activate`, { method: 'POST', headers: { origin: site }, body: 'x'.repeat(5000) }), f.env)).status, 400);
  assert.equal(f.polar.calls, 0);
});

test('without the private key secret, or when rate-limited, nothing is issued', async t => {
  const a = fixture({ key: '' }); t.after(a.restore);
  assert.equal((await a.activate(devices[0])).status, 503);
  a.restore();
  const b = fixture({ limited: true }); t.after(b.restore);
  assert.equal((await b.activate(devices[0])).status, 429);
  assert.equal(b.polar.calls, 0);
});

test('/licence/verify accepts only a licence signed by this key for this device', async t => {
  const f = fixture(); t.after(f.restore);
  const { licence } = await (await f.activate(devices[0])).json();
  const valid = async (l, d) => (await (await f.verify(l, d)).json()).valid;
  assert.equal(await valid(licence, devices[0]), true);
  assert.equal(await valid(licence, devices[1]), false);
  const [body, signature] = licence.split('.');
  const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(body, 'base64url')), d: devices[1] })).toString('base64url');
  assert.equal(await valid(`${forged}.${signature}`, devices[1]), false);
  const otherKey = await signLicence({ LICENCE_PRIVATE_KEY: other }, { v: 1, c: checkout, d: devices[0], p: product, t: 1 });
  assert.equal(await valid(otherKey, devices[0]), false);
});

// The page's own check, run with the page's code and a test key in place of the production public key.
const page = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
const pageCheck = page.slice(page.indexOf('const LICENCE_KEY'), page.indexOf('function unlockPack('));
function pageContext({ device = devices[0], ed25519 = true } = {}) {
  const store = new Map([['yapstats-device', device]]);
  const calls = [];
  const subtle = ed25519 ? crypto.subtle : { importKey: async () => { throw new DOMException('Unsupported', 'NotSupportedError'); } };
  const context = {
    LICENCE_PUBLIC_KEY: publicKey, atob, TextDecoder, TextEncoder, JSON, Uint8Array,
    crypto: { subtle, randomUUID: () => crypto.randomUUID() },
    localStorage: { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) },
    fetch: async (url, init) => { calls.push([url, JSON.parse(init.body)]); return Response.json({ valid: true }); },
  };
  return { check: vm.runInNewContext(pageCheck + '\nlicenceValid', context), calls };
}

test('the page accepts a licence signed for its device, and rejects anything else', async t => {
  const f = fixture(); t.after(f.restore);
  const { licence } = await (await f.activate(devices[0])).json();
  assert.equal(await pageContext().check(licence), true);
  assert.equal(await pageContext({ device: devices[1] }).check(licence), false, 'copied to another browser');
  const [body, signature] = licence.split('.');
  // Change the first character: the last bytes of an Ed25519 signature are often zero already, so overwriting them
  // with 'AA' left the signature unchanged about 1 run in 20 (12 Dec 2026).
  const tampered = (signature[0] === 'A' ? 'B' : 'A') + signature.slice(1);
  assert.notEqual(tampered, signature);
  assert.equal(await pageContext().check(`${body}.${tampered}`), false, 'tampered signature');
  assert.equal(await pageContext().check(await signLicence({ LICENCE_PRIVATE_KEY: other }, JSON.parse(Buffer.from(body, 'base64url')))), false, 'other key');
  for (const junk of [null, '', 'abc', 'a.b.c', 'yap-1e656267c3']) assert.equal(await pageContext().check(junk), false, String(junk));
});

test('a browser without Ed25519 in WebCrypto asks the Worker to check the signature', async t => {
  const f = fixture(); t.after(f.restore);
  const { licence } = await (await f.activate(devices[0])).json();
  const { check, calls } = pageContext({ ed25519: false });
  assert.equal(await check(licence), true);
  assert.deepEqual(calls, [['/licence/verify', { licence, device: devices[0] }]]);
});

test('the page holds only a 32-byte public key and no unlock code', () => {
  assert.doesNotMatch(page, /UNLOCK_CODE|yap-1e656267c3|PACK_KEY|PRIVATE/);
  const key = /const LICENCE_PUBLIC_KEY = '([A-Za-z0-9_-]+)'/.exec(page)[1];
  assert.equal(Buffer.from(key, 'base64url').length, 32);
});

test('a POLAR_API_ORIGIN override only applies to the sandbox', () => {
  assert.equal(polarApi({ POLAR_API_ORIGIN: 'http://127.0.0.1:1' }), 'https://api.polar.sh');
  assert.equal(polarApi({ POLAR_SANDBOX: 'true' }), 'https://sandbox-api.polar.sh');
  assert.equal(polarApi({ POLAR_SANDBOX: 'true', POLAR_API_ORIGIN: 'http://127.0.0.1:1' }), 'http://127.0.0.1:1');
});

test('both checkout routes send the buyer back with the {CHECKOUT_ID} placeholder', async () => {
  const code = await readFile(new URL('../worker.mjs', import.meta.url), 'utf8');
  assert.match(code, /success_url: `\$\{env\.SITE_ORIGIN\}\/\?checkout_id=\{CHECKOUT_ID\}&recap-email=return#/);
});
