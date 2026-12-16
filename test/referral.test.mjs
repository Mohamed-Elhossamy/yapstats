import assert from 'node:assert/strict';
import test from 'node:test';
import worker from '../worker.mjs';
import { FunnelCounter } from '../funnel.mjs';

const site = 'https://yapstats.tech';
const id = 'k3v9q0zt7m2a';

function fixture({ limited = false } = {}) {
  const objects = new Map();
  const object = name => {
    if (!objects.has(name)) {
      const values = new Map();
      const storage = {
        values,
        async get(key) { return values.get(key); },
        async put(key, value) { values.set(key, value); },
        async list({ start = '' } = {}) { return new Map([...values].filter(([key]) => key >= start).sort()); },
      };
      objects.set(name, { values, counter: new FunnelCounter({ storage }) });
    }
    return objects.get(name);
  };
  const env = {
    SITE_ORIGIN: site, STATS_KEY: 'test-stats-key',
    FUNNEL: { idFromName: name => name, get: name => ({ fetch: (input, init) => object(name).counter.fetch(new Request(input, init)) }) },
    EVENT_LIMIT: { limit: async () => ({ success: !limited }) },
    ASSETS: { fetch: () => new Response('page') },
  };
  const send = (path, init = {}) => worker.fetch(new Request(site + path, init), env);
  const refer = (body, origin = site) => send('/e/ref', { method: 'POST', headers: { origin, 'content-type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body) });
  const count = async r => (await (await send(`/e/ref?r=${r}`)).json()).count;
  return { objects, object, send, refer, count };
}

test('a friend\'s recap counts once per request against the link id, and the owner can read the count', async () => {
  const { refer, count, send } = fixture();
  assert.equal(await count(id), 0);
  assert.equal((await refer({ r: id })).status, 204);
  assert.equal((await refer({ r: id })).status, 204);
  assert.equal(await count(id), 2);
  assert.equal(await count('zzzzzzzzzzzz'), 0);
  const response = await send(`/e/ref?r=${id}`);
  assert.match(response.headers.get('cache-control'), /no-store/);
  assert.deepEqual(await response.json(), { count: 2 });
});

test('only the link id is stored, in its own object, apart from the funnel counts', async () => {
  const { refer, objects, send } = fixture();
  await refer({ r: id });
  await send('/e/view?k=ios', { method: 'POST', headers: { origin: site } });
  assert.deepEqual(Object.fromEntries(objects.get('referrals').values), { [`ref|${id}`]: 1 });
  assert.ok(![...objects.get('funnel').values.keys()].some(key => key.startsWith('ref|')));
  const stats = await (await send('/e/stats?key=test-stats-key')).json();
  assert.equal(stats.total.view, 1);
});

test('the body must be exactly {"r":"<12 lowercase letters or digits>"}: anything else is refused and not counted', async () => {
  const { refer, objects } = fixture();
  const refused = [
    { r: 'short' }, { r: 'ABCDEFGHIJKL' }, { r: 'abc-def-ghij' }, { r: `${id}x` }, { r: 12 }, {},
    { r: id, names: ['Sam'] }, { r: id, total: 4000 }, [id], 'null', 'not json', JSON.stringify({ r: id }) + ' '.repeat(80),
  ];
  for (const body of refused) assert.equal((await refer(body)).status, 400, JSON.stringify(body));
  assert.equal(objects.get('referrals')?.values.size ?? 0, 0);
});

test('other sites, GET counting and bad ids are refused; floods are dropped quietly', async () => {
  const { refer, send, objects } = fixture();
  assert.equal((await refer({ r: id }, 'https://example.com')).status, 403);
  assert.equal((await send('/e/ref', { method: 'PUT', headers: { origin: site }, body: JSON.stringify({ r: id }) })).status, 403);
  assert.equal((await send('/e/ref?r=../stats')).status, 400);
  assert.equal((await send('/e/ref')).status, 400);
  assert.equal(objects.get('referrals')?.values.size ?? 0, 0);
  const flood = fixture({ limited: true });
  assert.equal((await flood.refer({ r: id })).status, 204);
  assert.equal(await flood.count(id), 0);
});

test('the page sends only { r }, once per device, never its own id, and never from the app', async () => {
  const { readFile } = await import('node:fs/promises');
  const page = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  const sends = page.match(/fetch\('\/e\/ref'[^;]*;/g) || [];
  assert.equal(sends.length, 1);
  assert.match(sends[0], /body: JSON\.stringify\(\{ r: from \}\)/);
  const body = page.slice(page.indexOf('function sendReferral()'), page.indexOf('\n}\n', page.indexOf('function sendReferral()')));
  assert.match(body, /IN_APP/);
  assert.match(body, /from === referralId\(\)/);
  assert.match(body, /REF_SENT_KEY/);
});
