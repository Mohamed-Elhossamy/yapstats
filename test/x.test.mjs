import assert from 'node:assert/strict';
import test from 'node:test';
import { SocialPoster, RAW, xText, xWeight } from '../social.mjs';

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

const X = '6b1b52735ead0a865d8d2717';
const env = { SITE_ORIGIN: 'https://yapstats.tech', SOCIAL_KEY: 'k'.repeat(24), BUFFER_API_KEY: 'BKEY' };
const T0 = Date.parse('2026-12-07T12:00:00Z');
const caption = 'Who sends 6 messages first? 👀\n\nFree at yapstats.tech\n\n#YapAwards #groupchat #friends #yapstats';
const queue = { posts: [
  { id: '2026-12-07-1230', at: '2026-12-07T12:30:00Z', type: 'video', ai: false,
    ig: { video: 'media/2026-12-07-1230/video.mp4', caption },
    tt: { video: 'media/2026-12-07-1230/video.mp4', title: 'v', description: caption } },
  { id: '2026-12-07-1545', at: '2026-12-07T15:45:00Z', type: 'slideshow', ai: false,
    ig: { media: ['media/2026-12-07-1545/ig-01.jpg', 'media/2026-12-07-1545/ig-02.jpg'], caption: 'c' },
    tt: { media: ['media/2026-12-07-1545/tt-01.jpg', 'media/2026-12-07-1545/tt-02.jpg'], title: 's', description: 'c' } },
  { id: '2026-12-07-1500', at: '2026-12-07T15:00:00Z', type: 'carousel', ai: false,
    ig: { media: ['media/2026-12-07-1500/ig-01.jpg'], caption: 'c' },
    tt: { media: ['media/2026-12-07-1500/tt-01.jpg'], title: 'c', description: 'c' } },
] };

function fakeNet(plan = {}) {
  const calls = [];
  let n = 0;
  globalThis.fetch = async (url, init = {}) => {
    url = String(url);
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ url, body });
    const reply = (data, status = 200) => new Response(JSON.stringify(data), { status });
    if (url.startsWith(RAW + 'queue.json')) return reply(queue);
    if (url === 'https://uploads.buffer.com/uploads/url') return reply({ id: 'A' + ++n, status: 'ready' });
    if (url === 'https://api.buffer.com') {
      const q = body.query;
      if (q.includes('organizations')) return reply({ data: { account: { organizations: [{ id: 'ORG' }] } } });
      if (q.includes('channels')) return reply({ data: { channels: [{ id: 'TTCH', service: 'tiktok', name: 'yapstats' }] } });
      if (q.includes('createPost')) {
        const x = body.variables.p.channelId === X;
        if (x && plan.xFull) return reply({ data: { createPost: { __typename: 'LimitReachedError', message: 'You have reached the scheduled posts limit for this channel' } } });
        if (x && plan.xThrows) throw new Error('socket hang up');
        return reply({ data: { createPost: { __typename: 'PostActionSuccess', post: { id: 'BP' + ++n } } } });
      }
    }
    if (url.includes('graph.facebook.com')) throw new Error('Instagram is not connected in these tests');
    throw new Error('unexpected ' + url);
  };
  return calls;
}

const xCreates = calls => calls.filter(c => c.body?.query?.includes('createPost') && c.body.variables.p.channelId === X);
const ttCreates = calls => calls.filter(c => c.body?.query?.includes('createPost') && c.body.variables.p.channelId === 'TTCH');
const poster = (e = env) => { const s = storage(); return { p: new SocialPoster({ storage: s }, e), s }; };

test('X text: no posting note, at most 2 hashtags, ends with yapstats.tech', () => {
  const t = xText('Line one #a\nPosting note: never posted #secret\nmore notes');
  assert.ok(!t.includes('Posting note') && !t.includes('never posted') && !t.includes('#secret'));
  const u = xText(caption);
  assert.equal((u.match(/#\w+/g) || []).length, 2);
  assert.deepEqual(u.match(/#\w+/g), ['#YapAwards', '#groupchat']);
  assert.ok(u.endsWith('yapstats.tech'));
  assert.equal(xText('').trim(), 'yapstats.tech');
});

test('X text: long captions are cut at a word boundary to fit 280, links counted as 23', () => {
  const long = 'Tunde sent another message and then another one again ' .repeat(12) + 'see https://example.com/a/very/long/path/that/is/long\n#one #two #three';
  const t = xText(long);
  assert.ok(xWeight(t) <= 280, `weight ${xWeight(t)}`);
  assert.ok(t.endsWith('#one #two yapstats.tech'));
  const body = t.split('\n\n')[0];
  assert.ok(body.endsWith('…'));
  assert.ok(long.startsWith(body.slice(0, -1)), 'cut is a prefix');
  assert.match(long.slice(body.length - 1), /^\s/, 'cut lands on a word boundary');
  assert.equal(xWeight('yapstats.tech'), 23);
  assert.equal(xWeight('https://a.co/x y'), 25);
  assert.equal(xWeight('👀'), 2);
  const exact = 'a'.repeat(280 - xWeight('\n\nyapstats.tech'));
  assert.equal(xText(exact), `${exact}\n\nyapstats.tech`); // fits exactly: not cut
});

test('videos go to the X channel once, at their queue time; slideshows and carousels do not', async () => {
  const calls = fakeNet();
  const { p, s } = poster();
  await p.run(T0);
  await p.run(T0 + 5 * 60_000);
  const made = xCreates(calls);
  assert.equal(made.length, 1);
  const v = made[0].body.variables.p;
  assert.deepEqual({ mode: v.mode, due: v.dueAt, type: v.schedulingType }, { mode: 'customScheduled', due: '2026-12-07T12:30:00Z', type: 'automatic' });
  assert.equal(v.text, xText(caption));
  assert.ok(v.assets[0].video.id);
  const st = s.map.get('post:2026-12-07-1230');
  assert.equal(st.x.stage, 'done');
  assert.equal(st.bf.stage, 'done');
  assert.equal(s.map.get('post:2026-12-07-1545').x, undefined);
  assert.equal(s.map.get('post:2026-12-07-1500').x, undefined);
  const log = s.map.get('log').map(l => l.message);
  assert.ok(log.some(m => m.startsWith('X: scheduled in Buffer for 2026-12-07T12:30:00Z')));
});

test('BUFFER_X_CHANNEL_ID overrides the X channel', async () => {
  const calls = fakeNet();
  const { p } = poster({ ...env, BUFFER_X_CHANNEL_ID: 'OTHERX' });
  await p.run(T0);
  assert.equal(calls.filter(c => c.body?.variables?.p?.channelId === 'OTHERX').length, 1);
  assert.equal(xCreates(calls).length, 0);
});

test('X queue full: retried on later ticks without using retries, then skipped once the time has passed; other steps untouched', async () => {
  let calls = fakeNet({ xFull: true });
  const { p, s } = poster();
  for (let i = 0; i < 5; i++) await p.run(T0 + i * 5 * 60_000); // 5 ticks, more than the 3 normal retries
  let st = s.map.get('post:2026-12-07-1230');
  assert.equal(st.x.stage, 'processing');
  assert.equal(st.x.full, true);
  assert.equal(st.x.tries, undefined);
  assert.equal(xCreates(calls).length, 5);
  assert.equal(st.bf.stage, 'done'); // TikTok via Buffer went ahead
  assert.equal(ttCreates(calls).length, 3); // video, slideshow and carousel each go to TikTok once
  calls = fakeNet({ xFull: true });
  await p.run(Date.parse('2026-12-07T12:31:00Z'));
  st = s.map.get('post:2026-12-07-1230');
  assert.equal(st.x.stage, 'skipped');
  assert.match(st.x.reason, /queue full/);
  assert.equal(xCreates(calls).length, 0);
  await p.run(Date.parse('2026-12-07T12:36:00Z'));
  assert.equal(s.map.get('post:2026-12-07-1230').x.stage, 'skipped');
});

test('X queue full, then a slot frees: the post is created once', async () => {
  fakeNet({ xFull: true });
  const { p, s } = poster();
  await p.run(T0);
  const calls = fakeNet();
  await p.run(T0 + 5 * 60_000);
  await p.run(T0 + 10 * 60_000);
  assert.equal(xCreates(calls).length, 1);
  assert.equal(s.map.get('post:2026-12-07-1230').x.stage, 'done');
});

test('an unclear X reply is never resent and does not affect TikTok', async () => {
  fakeNet({ xThrows: true });
  const { p, s } = poster();
  await p.run(T0);
  assert.equal(s.map.get('post:2026-12-07-1230').x.stage, 'unknown');
  assert.equal(s.map.get('post:2026-12-07-1230').bf.stage, 'done');
  const calls = fakeNet();
  await p.run(T0 + 5 * 60_000);
  assert.equal(xCreates(calls).length, 0);
});

test('videos already past when X is switched on are left alone', async () => {
  const calls = fakeNet();
  const { p, s } = poster();
  await p.run(Date.parse('2026-12-07T13:00:00Z'));
  assert.equal(xCreates(calls).length, 0);
  assert.equal(s.map.get('post:2026-12-07-1230')?.x, undefined);
});

test('X text drops "link in bio" and trailing boilerplate instead of cutting mid-line', () => {
  const cap = "Nominations close tonight. Upload yours and crown your chat's winners. Who goes quiet for weeks then comes back like nothing happened? The Yap Awards 2026 · nominations are open.\n\nFree at yapstats.tech · link in bio · also on the App Store\n\n#YapAwards #groupchat #friends #yapstats";
  const t = xText(cap);
  assert.ok(!/link in bio/i.test(t), t);
  assert.ok(!t.includes('…'), t);
  assert.ok(t.endsWith('#YapAwards #groupchat yapstats.tech'), t);
  assert.ok(xWeight(t) <= 280);
  assert.ok(!/link in bio/i.test(xText('Short one.\n\nFree at yapstats.tech · link in bio · also on the App Store')));
});

test('X text does not leave "at" dangling when the site moves to the end', () => {
  const t = xText('find your speed replier at yapstats.tech\n#groupchat #fyp');
  assert.equal(t, 'find your speed replier\n\n#groupchat #fyp yapstats.tech');
});

test('X is booked at most 3 hours ahead', async () => {
  const calls = fakeNet();
  const { p } = poster();
  await p.run(Date.parse('2026-12-07T09:25:00Z'));
  assert.equal(xCreates(calls).length, 0);
  await p.run(Date.parse('2026-12-07T09:30:00Z'));
  assert.equal(xCreates(calls).length, 1);
});

test("a hand-queued 'clip' limited to X uses its own https video link and reaches no other network", async () => {
  const clip = { id: '2026-12-07-1315', at: '2026-12-07T13:15:00Z', type: 'clip', only: ['x'], ai: false,
    ig: { video: 'https://media.example.com/clip.mp4', caption: 'Clip #minecraft #gaming' } };
  queue.posts.push(clip);
  try {
    const calls = fakeNet();
    const { p, s } = poster();
    await p.run(T0);
    await p.run(Date.parse('2026-12-07T13:20:00Z'));
    const mine = c => c.body?.variables?.p?.dueAt === clip.at;
    assert.equal(xCreates(calls).filter(mine).length, 1);
    assert.equal(calls.filter(mine).length, 1);
    assert.equal(calls.filter(c => c.body?.url === clip.ig.video).length, 1);
    assert.deepEqual(Object.keys(s.map.get('post:2026-12-07-1315')), ['x']);
  } finally { queue.posts.pop(); }
});
