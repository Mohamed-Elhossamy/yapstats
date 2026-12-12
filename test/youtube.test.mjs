import assert from 'node:assert/strict';
import test from 'node:test';
import { SocialPoster, RAW, ytTitle, ytDescription } from '../social.mjs';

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
const YT = '6b1c90c35ead0a865da00eb7';
const env = { SITE_ORIGIN: 'https://yapstats.tech', SOCIAL_KEY: 'k'.repeat(24), BUFFER_API_KEY: 'BKEY' };
const T0 = Date.parse('2026-12-07T12:00:00Z');
const caption = "84 days in a row. Not one quiet day 🔥 How long is your group chat's streak? Real Yapstats cards from a sample chat, made-up names.\n\nFree at yapstats.tech · link in bio · also on the App Store\n\n#YapAwards #groupchat";
const queue = { posts: [
  { id: '2026-12-07-1230', at: '2026-12-07T12:30:00Z', type: 'video', ai: false,
    ig: { video: 'media/2026-12-07-1230/video.mp4', caption },
    tt: { video: 'media/2026-12-07-1230/video.mp4', title: 'v', description: caption } },
  { id: '2026-12-07-2100', at: '2026-12-07T21:00:00Z', type: 'slideshow', ai: false,
    ig: { media: ['media/2026-12-07-2100/ig-01.jpg'], caption: 'c' },
    tt: { media: ['media/2026-12-07-2100/tt-01.jpg'], title: 's', description: 'c' } },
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
        const ch = body.variables.p.channelId;
        if (ch === YT && plan.ytFull) return reply({ data: { createPost: { __typename: 'LimitReachedError', message: 'You have reached the scheduled posts limit for this channel' } } });
        if (ch === X && plan.xThrows) throw new Error('socket hang up');
        return reply({ data: { createPost: { __typename: 'PostActionSuccess', post: { id: 'BP' + ++n } } } });
      }
    }
    throw new Error('unexpected ' + url);
  };
  return calls;
}

const createsFor = (calls, ch) => calls.filter(c => c.body?.query?.includes('createPost') && c.body.variables.p.channelId === ch);
const poster = (e = env) => { const s = storage(); return { p: new SocialPoster({ storage: s }, e), s }; };

test('YouTube: each video becomes one public Short at its queue time; slideshows stay off YouTube', async () => {
  const calls = fakeNet();
  const { p, s } = poster();
  await p.run(T0);
  await p.run(T0 + 5 * 60_000);
  const made = createsFor(calls, YT);
  assert.equal(made.length, 1);
  const v = made[0].body.variables.p;
  assert.deepEqual({ mode: v.mode, due: v.dueAt, type: v.schedulingType }, { mode: 'customScheduled', due: '2026-12-07T12:30:00Z', type: 'automatic' });
  assert.deepEqual(v.metadata.youtube, { type: 'short', title: "84 days in a row. Not one quiet day 🔥 How long is your group chat's streak?",
    categoryId: '24', privacy: 'public', madeForKids: false, notifySubscribers: true });
  assert.ok(v.text.includes('link in bio'), 'link in bio is kept: the link is in the channel About');
  assert.ok(v.assets[0].video.id);
  const st = s.map.get('post:2026-12-07-1230');
  assert.equal(st.yt.stage, 'done');
  assert.equal(st.x.stage, 'done');
  assert.equal(s.map.get('post:2026-12-07-2100').yt, undefined);
});

test('YouTube queue full waits for a slot without using retries; X and TikTok go ahead', async () => {
  let calls = fakeNet({ ytFull: true });
  const { p, s } = poster();
  for (let i = 0; i < 4; i++) await p.run(T0 + i * 5 * 60_000);
  let st = s.map.get('post:2026-12-07-1230');
  assert.equal(st.yt.full, true);
  assert.equal(st.yt.tries, undefined);
  assert.equal(st.x.stage, 'done');
  assert.equal(st.bf.stage, 'done');
  calls = fakeNet();
  await p.run(T0 + 20 * 60_000);
  assert.equal(createsFor(calls, YT).length, 1);
  assert.equal(s.map.get('post:2026-12-07-1230').yt.stage, 'done');
});

test('an X failure does not stop the YouTube Short', async () => {
  const calls = fakeNet({ xThrows: true });
  const { p, s } = poster();
  await p.run(T0);
  const st = s.map.get('post:2026-12-07-1230');
  assert.equal(st.x.stage, 'unknown');
  assert.equal(st.yt.stage, 'done');
  assert.equal(createsFor(calls, YT).length, 1);
});

test('BUFFER_YT_CHANNEL_ID overrides the YouTube channel', async () => {
  const calls = fakeNet();
  const { p } = poster({ ...env, BUFFER_YT_CHANNEL_ID: 'OTHERYT' });
  await p.run(T0);
  assert.equal(createsFor(calls, 'OTHERYT').length, 1);
  assert.equal(createsFor(calls, YT).length, 0);
});

test('YouTube title: whole sentences, at most 100 characters, no angle brackets, fallback when empty', () => {
  assert.equal(ytTitle({ ig: { caption } }), "84 days in a row. Not one quiet day 🔥 How long is your group chat's streak?");
  const long = ytTitle({ ig: { caption: 'word '.repeat(60) } });
  assert.ok(long.length <= 100 && long.endsWith('…'));
  assert.equal(ytTitle({ ig: { caption: 'Who <b>wins</b>?' } }), 'Who bwins/b?');
  assert.equal(ytTitle({ ig: { caption: '' }, tt: { title: '' } }), 'Who runs your group chat?');
});

test('YouTube description: drops posting notes, keeps the site link, adds it if missing', () => {
  const d = ytDescription('Line one\nPosting note: internal only\nmore');
  assert.ok(!d.includes('Posting note') && !d.includes('internal only'));
  assert.ok(d.endsWith('Free at yapstats.tech'));
  assert.equal(ytDescription(caption), caption);
});

test('queue running out and unreadable queue send one alert a day each', async () => {
  const sent = [];
  const e = { ...env, SOCIAL_ALERT_EMAIL: 'a@b.c', RESEND_API_KEY: 'R', EMAIL_FROM: 'f@b.c' };
  fakeNet();
  const net = globalThis.fetch;
  globalThis.fetch = async (url, init) => { if (String(url).includes('resend')) { sent.push(JSON.parse(init.body).subject); return new Response('{}'); } return net(url, init); };
  const { p } = poster(e);
  await p.run(T0);
  await p.run(T0 + 5 * 60_000);
  assert.equal(sent.filter(x => x.includes('queue running out')).length, 1);
  globalThis.fetch = async (url, init) => { if (String(url).includes('resend')) { sent.push(JSON.parse(init.body).subject); return new Response('{}'); } return new Response('nope', { status: 404 }); };
  const q = poster(e);
  await q.p.run(T0).catch(() => {});
  await q.p.run(T0 + 5 * 60_000).catch(() => {});
  assert.equal(sent.filter(x => x.includes('queue unreadable')).length, 1);
});
