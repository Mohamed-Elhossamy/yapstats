import assert from 'node:assert/strict';
import test from 'node:test';
import worker from '../worker.mjs';
import { FunnelCounter } from '../funnel.mjs';

const site = 'https://yapstats.tech';

function fixture({ statsKey = 'test-stats-key', limited = false } = {}) {
  const values = new Map();
  const storage = {
    values,
    async get(key) { return values.get(key); },
    async put(key, value) { values.set(key, value); },
    async list({ start = '' } = {}) { return new Map([...values].filter(([key]) => key >= start).sort()); },
  };
  const object = new FunnelCounter({ storage });
  const env = {
    SITE_ORIGIN: site, STATS_KEY: statsKey,
    FUNNEL: { idFromName: name => name, get: () => ({ fetch: (input, init) => object.fetch(new Request(input, init)) }) }, // stubs deliver a Request
    EVENT_LIMIT: { limit: async () => ({ success: !limited }) },
    ASSETS: { fetch: () => new Response('page') },
  };
  const send = (path, init = {}) => worker.fetch(new Request(site + path, init), env);
  const post = (path, origin = site) => send(path, { method: 'POST', headers: { origin } });
  return { env, values, send, post };
}

test('a step from the site is counted by day, step and browser kind, and nothing else is stored', async () => {
  const { values, post } = fixture();
  for (const path of ['/e/view?k=tiktok', '/e/view?k=tiktok', '/e/recap?k=ios']) assert.equal((await post(path)).status, 204);
  const day = new Date().toISOString().slice(0, 10);
  assert.deepEqual(Object.fromEntries(values), { [`${day}|view|tiktok`]: 2, [`${day}|recap|ios`]: 1 });
});

test('a share is counted like the other steps, with an empty body, and the page sends it once per load', async () => {
  const { values, post } = fixture();
  assert.equal((await post('/e/share?k=android')).status, 204);
  const day = new Date().toISOString().slice(0, 10);
  assert.deepEqual(Object.fromEntries(values), { [`${day}|share|android`]: 1 });
  const { readFile } = await import('node:fs/promises');
  const page = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  assert.match(page, /const shared = \(\) => \{ sfx\.play\('saved'\); if \(fromFile\) track\('share'\); libraryShared\(\); \};/); // libraryShared: the gem for a first share, on the device
  for (const caller of ['async function send()', 'async function shareCurrentCard()', 'function save()']) {
    const body = page.slice(page.indexOf(caller), page.indexOf('\n}\n', page.indexOf(caller)));
    assert.match(body, /shared\(\)/, caller);
  }
});

test('unknown steps, unknown kinds, other sites and GETs are refused without counting', async () => {
  const { values, post, send } = fixture();
  assert.equal((await post('/e/hack?k=ios')).status, 400);
  assert.equal((await post('/e/view?k=robot')).status, 400);
  assert.equal((await post('/e/view?k=ios', 'https://example.com')).status, 403);
  assert.equal((await send('/e/view?k=ios')).status, 403);
  assert.equal(values.size, 0);
});

test('rate-limited requests are dropped quietly', async () => {
  const { values, post } = fixture({ limited: true });
  assert.equal((await post('/e/view?k=ios')).status, 204);
  assert.equal(values.size, 0);
});

test('the stats page needs the secret key and does not exist without one', async () => {
  const { post, send } = fixture();
  await post('/e/view?k=android');
  await post('/e/offer?k=android');
  assert.equal((await send('/e/stats')).status, 404);
  assert.equal((await send('/e/stats?key=wrong')).status, 404);
  const response = await send('/e/stats?key=test-stats-key');
  assert.equal(response.status, 200);
  assert.match(response.headers.get('cache-control'), /no-store/);
  const stats = await response.json();
  assert.equal(stats.total.view, 1);
  assert.equal(stats.total.offer, 1);
  assert.equal(stats.byKind.android.view, 1);
  assert.equal((await fixture({ statsKey: '' }).send('/e/stats?key=')).status, 404);
});

test('a reader key whose SHA-256 is the public STATS_KEY_SHA256 var also opens the stats, without the secret', async () => {
  const { createHash } = await import('node:crypto');
  const key = 'a-reader-key-for-tests';
  const hash = createHash('sha256').update(key).digest('hex');
  const { env, post, send } = fixture({ statsKey: '' });
  env.STATS_KEY_SHA256 = hash;
  await post('/e/restore?k=ios');
  const response = await send(`/e/stats?key=${key}`);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).total.restore, 1);
  assert.equal((await send(`/e/stats?key=${hash}`)).status, 404, 'the public hash itself is not a key');
  assert.equal((await send('/e/stats?key=wrong')).status, 404);
  env.STATS_KEY_SHA256 = 'not-a-hash';
  assert.equal((await send(`/e/stats?key=${key}`)).status, 404);
});

test('other paths still reach the site', async () => {
  const { send } = fixture();
  assert.equal(await (await send('/')).text(), 'page');
});
