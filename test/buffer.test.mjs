import assert from 'node:assert/strict';
import test from 'node:test';
import { SocialPoster, RAW, pickImages } from '../social.mjs';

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

const env = { SITE_ORIGIN: 'https://yapstats.tech', SOCIAL_KEY: 'k'.repeat(24), BUFFER_API_KEY: 'BKEY' };
const T0 = Date.parse('2026-12-07T12:00:00Z');
const tt = n => Array.from({ length: n }, (_, i) => `media/2026-12-07-2100/tt-${String(i + 1).padStart(2, '0')}.jpg`);
const queue = { posts: [
  { id: '2026-12-07-1830', at: '2026-12-07T18:30:00Z', type: 'video', ai: false,
    ig: { video: 'media/2026-12-07-1830/video.mp4', caption: 'reel' },
    tt: { video: 'media/2026-12-07-1830/video.mp4', title: 'v', description: 'reel caption' } },
  { id: '2026-12-07-2100', at: '2026-12-07T21:00:00Z', type: 'slideshow', ai: false,
    ig: { media: ['media/2026-12-07-2100/ig-01.jpg'], caption: 'c' },
    tt: { media: tt(14), title: 'slides', description: 'slides caption' } },
  { id: '2026-12-10-1830', at: '2026-12-10T18:30:00Z', type: 'video', ai: false,
    ig: { video: 'media/2026-12-10-1830/video.mp4', caption: 'later' },
    tt: { video: 'media/2026-12-10-1830/video.mp4', title: 'l', description: 'later' } },
] };

function fakeNet(plan = {}) {
  const calls = [];
  let n = 0;
  globalThis.fetch = async (url, init = {}) => {
    url = String(url);
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ url, body, auth: init.headers?.authorization });
    const reply = (data, status = 200) => new Response(JSON.stringify(data), { status });
    if (url.startsWith(RAW + 'queue.json')) return reply(queue);
    if (url === 'https://uploads.buffer.com/uploads/url') {
      return plan.processing ? reply({ id: 'A' + ++n, status: 'processing' }, 202) : reply({ id: 'A' + ++n, status: 'ready' });
    }
    if (url === 'https://api.buffer.com') {
      const q = body.query;
      if (q.includes('organizations')) return reply({ data: { account: { organizations: [{ id: 'ORG' }] } } });
      if (q.includes('channels')) return reply({ data: { channels: [{ id: 'IGCH', service: 'instagram', name: 'yapstats' }, { id: 'TTCH', service: 'tiktok', name: 'yapstats' }] } });
      if (q.includes('assets(')) return reply({ data: { assets: { edges: body.variables.i.ids.map(id => ({ node: { id, status: plan.assetStatus || 'ready' } })) } } });
      if (q.includes('createPost')) {
        if (plan.refuse) return reply({ errors: [{ message: 'bad input' }] });
        if (plan.full) return reply({ data: { createPost: { __typename: 'LimitReachedError', message: 'Scheduled posts limit reached' } } });
        if (plan.createThrows) throw new Error('socket hang up');
        return reply({ data: { createPost: { post: { id: 'BP' + ++n } } } });
      }
    }
    if (url.includes('graph.facebook.com')) throw new Error('Instagram is not connected in these tests');
    throw new Error('unexpected ' + url);
  };
  return calls;
}

async function poster() {
  const s = storage();
  return { p: new SocialPoster({ storage: s }, env), s };
}
const creates = calls => calls.filter(c => c.body?.query?.includes('createPost') && c.body.variables.p.channelId === 'TTCH'); // TikTok only; X and YouTube have their own tests

test('with a Buffer key, posts within 36 hours are scheduled once in Buffer at their queue time; TikTok drafts stop', async () => {
  const calls = fakeNet();
  const { p, s } = await poster();
  await p.run(T0);
  await p.run(T0 + 5 * 60_000);
  assert.equal(s.map.get('bf').channelId, 'TTCH');
  const made = creates(calls);
  assert.equal(made.length, 2);
  const video = made[0].body.variables.p;
  assert.deepEqual({ ch: video.channelId, mode: video.mode, due: video.dueAt, type: video.schedulingType, text: video.text, title: video.metadata.tiktok.title },
    { ch: 'TTCH', mode: 'customScheduled', due: '2026-12-07T18:30:00Z', type: 'automatic', text: 'reel caption', title: 'v' });
  assert.equal(video.assets.length, 1);
  assert.ok(video.assets[0].video.id);
  assert.equal(made[1].body.variables.p.assets.length, 9); // 14 slides trimmed (reveal cards dropped) to fit Buffer's 10
  assert.equal(s.map.get('post:2026-12-07-1830').bf.stage, 'done');
  assert.equal(s.map.has('post:2026-12-10-1830'), false); // more than 36 hours away
  assert.ok(calls.every(c => !c.url.includes('tiktokapis')));
  const upload = calls.find(c => c.url.endsWith('/uploads/url'));
  assert.equal(upload.body.url, 'https://yapstats.tech/s/media/2026-12-07-1830/video.mp4');
  assert.equal(upload.body.metadata.organizationId, 'ORG');
  assert.equal(upload.auth, 'Bearer BKEY');
  await p.run(T0 + 10 * 60_000);
  assert.equal(creates(calls).length, 2); // never scheduled twice
});

test('media still processing is waited for, then the post is created', async () => {
  const calls = fakeNet({ processing: true, assetStatus: 'processing' });
  const { p, s } = await poster();
  await p.run(T0);
  assert.equal(creates(calls).length, 0);
  assert.equal(s.map.get('post:2026-12-07-1830').bf.stage, 'processing');
  const later = fakeNet({ processing: true });
  await p.run(T0 + 5 * 60_000);
  assert.ok(creates(later).length >= 1);
  assert.equal(s.map.get('post:2026-12-07-1830').bf.stage, 'done');
});

test('a refused create is retried; a lost reply is never resent', async () => {
  fakeNet({ refuse: true });
  const { p, s } = await poster();
  await p.run(T0);
  assert.equal(s.map.get('post:2026-12-07-1830').bf.stage, 'processing');
  fakeNet({ createThrows: true });
  await p.run(T0 + 5 * 60_000);
  assert.equal(s.map.get('post:2026-12-07-1830').bf.stage, 'unknown');
  const calls = fakeNet();
  await p.run(T0 + 10 * 60_000);
  assert.equal(creates(calls).filter(c => c.body.variables.p.dueAt === '2026-12-07T18:30:00Z').length, 0);
});

test('a full Buffer queue waits for a free slot instead of failing, and posts refused for it before are retried', async () => {
  fakeNet({ full: true });
  const { p, s } = await poster();
  await p.run(T0);
  await p.run(T0 + 5 * 60_000);
  const st = s.map.get('post:2026-12-07-1830').bf;
  assert.equal(st.stage, 'processing');
  assert.equal(st.full, true);
  assert.ok(!st.tries);
  // A post failed by the old code for a full queue goes back to waiting and is created once there is room.
  s.map.set('post:2026-12-07-2100', { bf: { stage: 'failed', error: 'Buffer refused the post: Scheduled posts limit reached', assets: [{ id: 'OLD', ready: true }], tries: 1 } });
  const calls = fakeNet();
  await p.run(T0 + 10 * 60_000);
  assert.equal(s.map.get('post:2026-12-07-1830').bf.stage, 'done');
  assert.equal(s.map.get('post:2026-12-07-2100').bf.stage, 'done');
  assert.deepEqual(creates(calls).find(c => c.body.variables.p.dueAt === '2026-12-07T21:00:00Z').body.variables.p.assets, [{ image: { id: 'OLD' } }]);
});

test('a post still waiting on a full queue 3 hours after its time is skipped with an email', async () => {
  fakeNet({ full: true });
  const { p, s } = await poster();
  await p.run(T0);
  await p.run(Date.parse('2026-12-07T21:31:00Z'));
  assert.equal(s.map.get('post:2026-12-07-1830').bf.stage, 'missed');
});

test('TikTok posts go to Buffer only a day ahead', async () => {
  const calls = fakeNet();
  const { p, s } = await poster();
  await p.run(Date.parse('2026-12-09T18:00:00Z')); // 2026-12-10-1830 is 24.5 hours away
  assert.equal(s.map.has('post:2026-12-10-1830') && s.map.get('post:2026-12-10-1830').bf?.stage === 'done', false);
  await p.run(Date.parse('2026-12-09T19:00:00Z'));
  assert.equal(s.map.get('post:2026-12-10-1830').bf.stage, 'done');
});

test('slideshows over 10 images keep intro, people, divider, awards and closing', () => {
  const m = tt(14); // intro, 5 people, divider, 5 reveals, awards, closing
  assert.deepEqual(pickImages(m, 'slideshow').map(x => x.slice(-6, -4)), ['01', '02', '03', '04', '05', '06', '07', '13', '14']);
  assert.equal(pickImages(tt(12), 'carousel').length, 10);
  assert.equal(pickImages(tt(3), 'slideshow').length, 3);
});

test('a post already sent as a TikTok draft is not sent to Buffer as well', async () => {
  const calls = fakeNet();
  const { p, s } = await poster();
  await s.put('post:2026-12-07-1830', { tt: { stage: 'done' } });
  await p.run(T0);
  assert.equal(creates(calls).filter(c => c.body.variables.p.dueAt === '2026-12-07T18:30:00Z').length, 0);
});

test('an Instagram-only post (only: ["ig"]) is never sent to Buffer: no TikTok, X or YouTube copy', async () => {
  const original = queue.posts.slice();
  queue.posts.splice(0, queue.posts.length, { id: '2026-12-07-1500', at: '2026-12-07T15:00:00Z', type: 'video', only: ['ig'], ai: false,
    ig: { video: 'media/2026-12-07-1830/video.mp4', caption: 'again' } });
  try {
    const calls = fakeNet();
    const { p, s } = await poster();
    await p.run(T0);
    await p.run(T0 + 3.2 * 36e5);
    assert.equal(calls.filter(c => c.body?.query?.includes('createPost')).length, 0);
    assert.equal(calls.filter(c => c.url === 'https://uploads.buffer.com/uploads/url').length, 0);
    const state = s.map.get('post:2026-12-07-1500') || {};
    assert.equal(state.bf, undefined);
    assert.equal(state.x, undefined);
    assert.equal(state.yt, undefined);
  } finally { queue.posts.splice(0, queue.posts.length, ...original); }
});
