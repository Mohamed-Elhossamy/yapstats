import assert from 'node:assert/strict';
import test from 'node:test';
import { SocialPoster, RAW } from '../social.mjs';

// What the poster does after something outside it broke: an outage, a failed alert email, a restart, a hung request.
const MIN = 60_000, HOUR = 60 * MIN;
const T0 = Date.parse('2027-01-02T12:00:00Z');
const env = { SITE_ORIGIN: 'https://yapstats.tech', SOCIAL_KEY: 'k'.repeat(24), BUFFER_API_KEY: 'BKEY',
  SOCIAL_ALERT_EMAIL: 'alerts@example.test', RESEND_API_KEY: 'RKEY', EMAIL_FROM: 'poster@example.test' };
const at = ms => new Date(ms).toISOString();
const video = (id, due, only) => ({ id, at: at(due), type: 'video', ...(only ? { only } : {}),
  ig: { video: `media/${id}/video.mp4`, caption: id }, tt: { video: `media/${id}/video.mp4`, title: id, description: id } });
const later = video('later', T0 + 30 * 24 * HOUR); // keeps the "queue running out" alert quiet

function storage() {
  const map = new Map();
  return {
    map,
    async get(k) { return structuredClone(map.get(k)); },
    async put(k, v) { map.set(k, structuredClone(v)); },
    async delete(k) { map.delete(k); },
    async list({ prefix }) { return new Map([...map].filter(([k]) => k.startsWith(prefix))); },
  };
}

// Fake Instagram, Buffer and Resend. `plan` can change between runs; the clock is the test's own.
function world(t, posts, plan = {}) {
  const clock = { now: T0 }, creates = [], mails = [], tries = [];
  let n = 0;
  t.mock.method(Date, 'now', () => clock.now);
  t.mock.method(globalThis, 'fetch', async (url, init = {}) => {
    url = String(url);
    const reply = (data, status = 200) => new Response(JSON.stringify(data), { status });
    if (url.startsWith('https://api.resend.com/')) {
      const mail = { ...JSON.parse(init.body), key: init.headers['idempotency-key'] };
      tries.push(mail);
      if (plan.mailDown) return reply({ message: 'try later' }, 500);
      mails.push(mail);
      return reply({ id: 'E' + ++n });
    }
    if (plan.slow) clock.now += plan.slow;
    if (url.startsWith(RAW + 'queue.json')) return reply({ posts: [...posts, later] });
    if (url === 'https://uploads.buffer.com/uploads/url') {
      if (plan.hang) { plan.hang = false; await new Promise((_, no) => init.signal?.addEventListener('abort', () => no(init.signal.reason))); }
      return reply({ id: 'A' + ++n, status: 'ready' });
    }
    if (url === 'https://api.buffer.com') {
      const { query, variables } = JSON.parse(init.body);
      if (query.includes('createPost')) { creates.push(variables.p); return reply({ data: { createPost: { __typename: 'PostActionSuccess', post: { id: 'B' + ++n } } } }); }
    }
    if (url.includes('/media_publish')) return reply({ id: 'M' + ++n });
    if (url.includes('status_code')) return reply({ status_code: 'FINISHED' });
    if (url.includes('graph.facebook.com')) return reply({ id: 'C' + ++n });
    throw new Error('unexpected ' + url);
  });
  const s = storage();
  s.map.set('ig', { token: 'IGT', userId: 'IGID', username: 'yapstats', expires: T0 + 365 * 24 * HOUR });
  s.map.set('bf', { organizationId: 'ORG', channelId: 'TTCH', name: 'yapstats' });
  const p = new SocialPoster({ storage: s }, env);
  const tick = (ms = 5 * MIN) => { clock.now += ms; return p.run(clock.now); };
  return { s, p, clock, creates, mails, tries, tick, plan };
}

test('posts missed while the poster was down are reported in one email', async t => {
  const w = world(t, [video('one', T0 + 30 * MIN), video('two', T0 + 45 * MIN, ['ig', 'tt'])]);
  await w.tick(5 * HOUR);
  await w.tick();
  assert.equal(w.s.map.get('post:one').ig.stage, 'missed');
  assert.equal(w.mails.length, 1);
  for (const line of ['one: Instagram', 'one: TikTok', 'two: Instagram', 'two: TikTok']) assert.ok(w.mails[0].text.includes(line), line);
});

test('an alert email that fails is sent again on a later run, once', async t => {
  const w = world(t, [video('one', T0 + 30 * MIN, ['ig'])], { mailDown: true });
  await w.tick(5 * HOUR);
  assert.equal(w.mails.length, 0);
  w.plan.mailDown = false;
  await w.tick();
  await w.tick();
  assert.equal(w.mails.length, 1);
  assert.ok(w.mails[0].text.includes('one: Instagram'));
  assert.ok(w.mails[0].key);
  assert.equal(w.mails[0].key, w.tries[0].key); // Resend drops the copy if the first try did get through
});

test('alerts waiting for Resend are given up after 3 days and never crowd out posting', async t => {
  const w = world(t, [], { mailDown: true });
  for (let i = 0; i < 30; i++) await w.p.alert(`problem ${i}`, 'text');
  w.tries.length = 0;
  await w.tick();
  assert.ok(w.tries.length <= 5);
  w.plan.mailDown = false;
  await w.tick(4 * 24 * HOUR);
  assert.equal(w.mails.length, 0);
});

test('a TikTok post cut off while Buffer was creating it is reported, not left waiting or sent twice', async t => {
  const w = world(t, [video('cut', T0 + HOUR, ['tt'])]);
  w.s.map.set('post:cut', { bf: { stage: 'initiating', assets: [{ id: 'A', ready: true }] } });
  await w.tick();
  await w.tick();
  assert.equal(w.s.map.get('post:cut').bf.stage, 'unknown');
  assert.equal(w.creates.length, 0);
  assert.equal(w.mails.length, 1);
  assert.match(w.mails[0].subject, /TikTok.*cut/);
});

test('a request that never answers is dropped, and the post still goes out once', async t => {
  const real = AbortSignal.timeout;
  t.mock.method(AbortSignal, 'timeout', () => real.call(AbortSignal, 5));
  const w = world(t, [video('hung', T0 + HOUR, ['tt'])], { hang: true });
  const ended = await Promise.race([w.tick().then(() => true), new Promise(r => setTimeout(r, 500, false))]);
  assert.equal(ended, true, 'the run is still waiting for the hung request');
  await w.tick();
  await w.tick();
  assert.equal(w.s.map.get('post:hung').bf.stage, 'done');
  assert.equal(w.creates.length, 1);
});

test('a slow run stops before its 4-minute lock ends, and later runs finish the posts once each', async t => {
  const ids = ['a', 'b', 'c', 'd', 'e', 'f'];
  const w = world(t, ids.map((id, i) => video(id, T0 + 2 * HOUR + i * MIN, ['tt'])), { slow: 29_000 });
  for (let i = 0; i < 6; i++) {
    const start = w.clock.now + 5 * MIN;
    await w.tick();
    assert.ok(w.clock.now - start < 4 * MIN, `run ${i} took ${(w.clock.now - start) / 1000} s`);
  }
  assert.deepEqual(w.creates.map(c => c.text).sort(), ids);
  assert.equal(w.mails.length, 0);
});
