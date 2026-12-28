import assert from 'node:assert/strict';
import test from 'node:test';
import { SocialPoster, socialFetch, RAW, accountRefusal, heldBack, metaError } from '../social.mjs';

// In-memory Durable Object storage.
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

const env = { SITE_ORIGIN: 'https://yapstats.tech', SOCIAL_KEY: 'k'.repeat(24), IG_APP_ID: 'igapp', IG_CONFIG_ID: 'cfg', IG_APP_SECRET: 'igsecret',
  TIKTOK_CLIENT_KEY: 'ttkey', TIKTOK_CLIENT_SECRET: 'ttsecret' };
const T0 = Date.parse('2026-12-03T21:00:00Z');
const queue = { posts: [
  { id: '2026-12-03-2100', at: '2026-12-03T21:00:00Z', ai: true,
    ig: { media: ['media/2026-12-03-2100/ig-01.jpg', 'media/2026-12-03-2100/ig-02.jpg'], caption: 'cap' },
    tt: { media: ['media/2026-12-03-2100/tt-01.jpg', 'media/2026-12-03-2100/tt-02.jpg'], title: 't', description: 'cap' } },
  { id: '2026-12-04-2100', at: '2026-12-04T21:00:00Z', ai: false,
    ig: { media: ['media/2026-12-04-2100/ig-01.jpg'], caption: 'single' },
    tt: { media: ['media/2026-12-04-2100/tt-01.jpg'], title: 't2', description: 'single' } },
  { id: '2026-12-05-1830', at: '2026-12-05T18:30:00Z', type: 'video', ai: false,
    ig: { video: 'media/2026-12-05-1830/video.mp4', caption: 'reel' },
    tt: { video: 'media/2026-12-05-1830/video.mp4', title: 'v', description: 'reel' } },
] };

// Fake APIs. `plan` lets a test change behaviour.
function fakeNet(plan = {}) {
  const calls = [];
  let n = 0;
  globalThis.fetch = async (url, init = {}) => {
    url = String(url);
    const body = init.body instanceof URLSearchParams ? Object.fromEntries(init.body) : init.body ? JSON.parse(init.body) : null;
    calls.push({ url, body });
    const reply = (data, status = 200) => new Response(JSON.stringify(data), { status });
    if (url.startsWith(RAW + 'queue.json')) return reply(queue);
    if (url.includes('/media') && plan.revoked) return reply({ error: { code: 190, message: 'revoked' } }, 400);
    const refusal = { error: { code: 100, error_subcode: 33, type: 'GraphMethodException', message: "Unsupported post request. Object with ID 'IGID' does not exist, cannot be loaded due to missing permissions, or does not support this operation." } };
    if (url.includes('/media') && plan.refused) return reply(refusal, 400);
    if (url.includes('/IGID/content_publishing_limit')) return plan.refused ? reply(refusal, 400) : reply({ data: [{ quota_usage: 1 }] });
    if (/graph\.facebook\.com\/v25\.0\/C\d+\?/.test(url) && plan.refused && plan.containerRefused) return reply({ error: { code: 100, error_subcode: 33, message: "Unsupported get request. Object with ID 'C1' does not exist, cannot be loaded due to missing permissions, or does not support this operation." } }, 400);
    if (/graph\.facebook\.com\/v25\.0\/C\d+\?/.test(url) && plan.containerGone) return reply({ error: { code: 100, error_subcode: 33, message: "Unsupported get request. Object with ID 'C1' does not exist, cannot be loaded due to missing permissions, or does not support this operation." } }, 400);
    if (plan.limit && url.includes(plan.limitAt || '/media')) return reply({ error: { message: 'Application request limit reached', type: 'OAuthException', code: 4,
      ...(plan.limit === 'spam' ? { error_subcode: 2207051 } : {}), is_transient: false } }, 400);
    if (url.includes('/media') && plan.badMedia) return reply({ error: { code: 36003, error_subcode: 2207009, message: 'The image aspect ratio is not supported.' } }, 400);
    if (url.includes('/media_publish')) { if (plan.publishThrows) throw new Error('socket hang up'); return reply({ id: 'POSTED' + ++n }); }
    if (/graph\.facebook\.com\/v25\.0\/C\d+\?/.test(url)) return reply({ status_code: plan.status || 'FINISHED' });
    if (url.includes('graph.facebook.com/v25.0/IGID/media')) return reply({ id: 'C' + ++n });
    if (url.includes('/post/publish/content/init/') || url.includes('/post/publish/inbox/video/init/')) {
      if (plan.ttRefuse) return reply({ error: { code: plan.ttRefuse, message: 'no' } }, 400);
      return reply({ data: { publish_id: 'P' + ++n }, error: { code: 'ok' } });
    }
    if (url.includes('/post/publish/status/fetch/')) return reply({ data: { status: plan.ttStatus || 'SEND_TO_USER_INBOX' }, error: { code: 'ok' } });
    if (url.includes('graph.facebook.com/v25.0/oauth/access_token')) return reply({ access_token: 'SUAT', token_type: 'bearer' });
    if (url.includes('/me/assigned_instagram_accounts')) return reply({ data: plan.accounts || [{ id: 'IGID', username: 'yapstats' }] });
    if (url.includes('/v2/oauth/token/')) return reply({ access_token: 'A2', refresh_token: 'R2', expires_in: 7200, refresh_expires_in: 15552000, open_id: 'O', scope: 'user.info.basic,video.upload' });
    throw new Error('unexpected ' + url);
  };
  return calls;
}

async function poster(now = T0, connected = true) {
  const s = storage();
  const p = new SocialPoster({ storage: s }, env);
  if (connected) {
    await s.put('ig', { token: 'IGT', userId: 'IGID', username: 'yapstats', refreshedAt: now, expires: now + 50 * 864e5 });
    await s.put('tt', { access: 'TTA', accessExp: now + 36e5, refresh: 'R1', refreshExp: now + 100 * 864e5, openId: 'O' });
  }
  return { p, s };
}

test('a due carousel is published once on Instagram and sent once to TikTok drafts', async () => {
  const calls = fakeNet();
  const { p, s } = await poster();
  await p.run(T0 + 60_000);
  await p.run(T0 + 6 * 60_000);
  await p.run(T0 + 11 * 60_000);
  const state = s.map.get('post:2026-12-03-2100');
  assert.equal(state.ig.stage, 'done');
  assert.equal(state.tt.stage, 'done');
  assert.equal(calls.filter(c => c.url.includes('/media_publish')).length, 1);
  assert.equal(calls.filter(c => c.url.includes('/content/init/')).length, 1);
  const carousel = calls.find(c => c.body?.media_type === 'CAROUSEL');
  assert.equal('is_ai_generated' in carousel.body, false); // the old top-level ai field never sets the label
  assert.equal(carousel.body.children.split(',').length, 2);
  const children = calls.filter(c => c.body?.is_carousel_item);
  assert.ok(children.every(c => c.body.image_url.startsWith('https://yapstats.tech/s/media/') && !('is_ai_generated' in c.body)));
  const draft = calls.find(c => c.url.includes('/content/init/')).body;
  assert.equal(draft.post_mode, 'MEDIA_UPLOAD');
  assert.equal('is_aigc' in draft, false);
  assert.equal(draft.source_info.photo_images.length, 2);
  assert.equal(s.map.has('post:2026-12-04-2100'), false); // not due yet
});

test('posts are not touched before their time', async () => {
  const calls = fakeNet();
  const { p } = await poster();
  await p.run(T0 - 60_000);
  assert.equal(calls.filter(c => !c.url.startsWith(RAW)).length, 0);
});

test('a post more than 3 hours late is skipped, not posted', async () => {
  const calls = fakeNet();
  const { p, s } = await poster(T0 + 4 * 36e5);
  await p.run(T0 + 4 * 36e5);
  assert.equal(s.map.get('post:2026-12-03-2100').ig.stage, 'missed');
  assert.equal(s.map.get('post:2026-12-03-2100').tt.stage, 'missed');
  assert.equal(calls.filter(c => c.url.includes('/media')).length, 0);
});

test('a lost reply to media_publish is never published twice', async () => {
  fakeNet({ publishThrows: true });
  const { p, s } = await poster();
  await p.run(T0 + 60_000);
  assert.equal(s.map.get('post:2026-12-03-2100').ig.stage, 'publishing');
  const calls = fakeNet({ status: 'PUBLISHED' }); // Instagram did publish it
  await p.run(T0 + 6 * 60_000);
  assert.equal(s.map.get('post:2026-12-03-2100').ig.stage, 'done');
  assert.equal(calls.filter(c => c.url.includes('/media_publish')).length, 0);
});

test('a TikTok refusal is retried, a spam refusal is not', async () => {
  fakeNet({ ttRefuse: 'internal_error' });
  const { p, s } = await poster();
  await p.run(T0 + 60_000);
  assert.equal(s.map.get('post:2026-12-03-2100').tt.stage, undefined);
  assert.equal(s.map.get('post:2026-12-03-2100').tt.tries, 1);
  fakeNet({ ttRefuse: 'spam_risk_too_many_pending_share' });
  await p.run(T0 + 6 * 60_000);
  assert.equal(s.map.get('post:2026-12-03-2100').tt.stage, 'failed');
});

test('TikTok tokens are refreshed before expiry and the rotated refresh token is stored', async () => {
  const calls = fakeNet();
  const { p, s } = await poster();
  await s.put('tt', { access: 'TTA', accessExp: T0 + 60_000, refresh: 'R1', refreshExp: T0 + 100 * 864e5, openId: 'O' });
  await p.run(T0 + 60_000);
  assert.equal(s.map.get('tt').refresh, 'R2');
  assert.equal(calls.find(c => c.url.includes('/oauth/token/')).body.refresh_token, 'R1');
  assert.equal(calls.find(c => c.url.includes('/content/init/')).url.length > 0, true);
});

test('nothing posts when no account is connected, and admin routes need the key', async () => {
  const calls = fakeNet();
  const { p } = await poster(T0, false);
  await p.run(T0 + 60_000);
  assert.equal(calls.filter(c => !c.url.startsWith(RAW)).length, 0);
  assert.equal((await p.fetch(new Request('https://yapstats.tech/social/status'))).status, 404);
  assert.equal((await p.fetch(new Request(`https://yapstats.tech/social/status?key=${'x'.repeat(24)}`))).status, 404);
  assert.equal((await p.fetch(new Request(`https://yapstats.tech/social/status?key=${env.SOCIAL_KEY}`))).status, 200);
  const login = await p.fetch(new Request(`https://yapstats.tech/social/tiktok/login?key=${env.SOCIAL_KEY}`));
  assert.equal(login.status, 302);
  assert.match(login.headers.get('location'), /scope=user\.info\.basic%2Cvideo\.upload/);
});

test('callbacks reject a state that was never issued', async () => {
  fakeNet();
  const { p, s } = await poster(T0, false);
  const r = await p.fetch(new Request('https://yapstats.tech/social/tiktok/callback?code=abc&state=forged'));
  assert.equal(r.status, 400);
  assert.equal(s.map.has('tt'), false);
});

test('the media route only serves queue images', async () => {
  globalThis.fetch = async () => new Response('jpg', { status: 200 });
  const ok = await socialFetch(new Request('https://yapstats.tech/s/media/2026-12-03-2100/ig-01.jpg'), env);
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get('content-type'), 'image/jpeg');
  for (const bad of ['/s/README.md', '/s/media/../queue.json', '/s/media/2026-12-03-2100/x.png', '/social/cron'])
    assert.equal((await socialFetch(new Request('https://yapstats.tech' + bad), env)).status, 404, bad);
});

test('Instagram connects through Unified Login and stores the shared account', async () => {
  const calls = fakeNet();
  const { p, s } = await poster(T0, false);
  const login = await p.fetch(new Request(`https://yapstats.tech/social/instagram/login?key=${env.SOCIAL_KEY}`));
  const to = new URL(login.headers.get('location'));
  assert.equal(to.origin + to.pathname, 'https://www.facebook.com/dialog/oauth');
  assert.equal(to.searchParams.get('config_id'), 'cfg');
  assert.equal(to.searchParams.get('redirect_uri'), 'https://yapstats.tech/social/instagram/callback');
  const done = await p.fetch(new Request(`https://yapstats.tech/social/instagram/callback?code=abc&state=${to.searchParams.get('state')}`));
  assert.equal(done.status, 200);
  const ig = s.map.get('ig');
  assert.equal(ig.userId, 'IGID');
  assert.equal(ig.token, 'SUAT');
  assert.ok(ig.expires > T0 + 50 * 365 * 864e5);
  assert.equal(calls.find(c => c.url.includes('oauth/access_token')).url.includes('client_secret=igsecret'), true);
});

test('a revoked Instagram token stops Instagram posting instead of failing every post', async () => {
  fakeNet({ revoked: true });
  const { p, s } = await poster();
  await p.run(T0 + 60_000);
  assert.equal(s.map.get('ig').broken, true);
  const calls = fakeNet();
  await p.run(T0 + 6 * 60_000);
  assert.equal(calls.filter(c => c.url.includes('graph.facebook.com')).length, 0);
  assert.equal(s.map.get('post:2026-12-03-2100').tt.stage, 'done'); // TikTok carries on
});

test('a due video becomes one Instagram Reel and one TikTok video draft, with no AI label', async () => {
  const calls = fakeNet();
  const V0 = Date.parse('2026-12-05T18:30:00Z');
  const { p, s } = await poster(V0);
  await s.put('post:2026-12-03-2100', { ig: { stage: 'done' }, tt: { stage: 'done' } });
  await s.put('post:2026-12-04-2100', { ig: { stage: 'done' }, tt: { stage: 'done' } });
  await p.run(V0 + 60_000);
  await p.run(V0 + 6 * 60_000);
  const state = s.map.get('post:2026-12-05-1830');
  assert.equal(state.ig.stage, 'done');
  assert.equal(state.tt.stage, 'done');
  const reel = calls.find(c => c.body?.media_type === 'REELS').body;
  assert.equal(reel.video_url, 'https://yapstats.tech/s/media/2026-12-05-1830/video.mp4');
  assert.equal(reel.share_to_feed, 'true');
  assert.equal('is_ai_generated' in reel, false);
  assert.equal(calls.filter(c => c.url.includes('/media_publish')).length, 1);
  const draft = calls.filter(c => c.url.includes('/inbox/video/init/'));
  assert.equal(draft.length, 1);
  assert.deepEqual(draft[0].body, { source_info: { source: 'PULL_FROM_URL', video_url: 'https://yapstats.tech/s/media/2026-12-05-1830/video.mp4' } });
  assert.equal(calls.filter(c => c.url.includes('/content/init/')).length, 0);
});

test('the media route serves queue videos as video/mp4 and passes byte ranges through', async () => {
  let seen;
  globalThis.fetch = async (url, init = {}) => {
    seen = { url: String(url), range: init.headers?.range };
    return new Response('abc', { status: 206, headers: { 'content-length': '3', 'content-range': 'bytes 0-2/10' } });
  };
  const res = await socialFetch(new Request('https://yapstats.tech/s/media/2026-12-05-1830/video.mp4', { headers: { range: 'bytes=0-2' } }), env);
  assert.equal(res.status, 206);
  assert.equal(res.headers.get('content-type'), 'video/mp4');
  assert.equal(res.headers.get('content-range'), 'bytes 0-2/10');
  assert.equal(seen.url, RAW + 'media/2026-12-05-1830/video.mp4');
  assert.equal(seen.range, 'bytes=0-2');
  const bad = await socialFetch(new Request('https://yapstats.tech/s/media/2026-12-05-1830/other.mp4'), env);
  assert.equal(bad.status, 404);
});

// 12 Dec 2026: Meta answered "Object with ID '<the Instagram account>' does not exist, cannot be loaded due to missing permissions"
// (code 100, subcode 33). The poster marked the post failed for good and would have done the same to every later post.
test('Meta refusing the account pauses Instagram, keeps the post waiting, and posting resumes by itself', async () => {
  fakeNet({ refused: true });
  const { p, s } = await poster();
  await p.run(T0 + 60_000);
  let state = s.map.get('post:2026-12-03-2100');
  assert.equal(s.map.get('ig').broken, true);
  assert.notEqual(state.ig.stage, 'failed');        // not failed
  assert.equal(state.ig.tries, undefined);          // and not counted as a try
  assert.equal(state.ig.paused, true);
  assert.equal(state.tt.stage, 'sent');             // TikTok carries on
  assert.equal((await p.status()).instagram.paused.why.startsWith('Unsupported post request'), true);

  let calls = fakeNet({ refused: true });
  await p.run(T0 + 6 * 60_000);                      // within 15 minutes: Instagram is left alone
  assert.equal(calls.filter(c => c.url.includes('graph.facebook.com')).length, 0);
  calls = fakeNet({ refused: true });
  await p.run(T0 + 17 * 60_000);                     // one test call, still refused
  assert.equal(calls.filter(c => c.url.includes('graph.facebook.com')).length, 1);
  assert.equal(s.map.get('ig').broken, true);

  fakeNet();                                         // Meta accepts the account again
  await p.run(T0 + 33 * 60_000);
  assert.equal(s.map.get('ig').broken, undefined);
  await p.run(T0 + 38 * 60_000);
  await p.run(T0 + 43 * 60_000);
  state = s.map.get('post:2026-12-03-2100');
  assert.equal(state.ig.stage, 'done');
  assert.equal(state.ig.paused, undefined);
  assert.ok(s.map.get('log').some(l => l.message === 'access is back: posting resumed'));
});

test('a post still waiting 3 hours after its time is skipped, never failed, while Instagram stays paused', async () => {
  fakeNet({ refused: true });
  const { p, s } = await poster();
  await p.run(T0 + 60_000);
  await p.run(T0 + 3 * 36e5 + 10 * 60_000);
  const state = s.map.get('post:2026-12-03-2100');
  assert.equal(state.ig.stage, 'missed');
  assert.ok(s.map.get('log').some(l => l.message === 'missed: Instagram was paused for more than 3 hours'));
  assert.equal(s.map.get('ig').broken, true);
});

test('a refusal of one post (bad media) fails that post only and does not pause Instagram', async () => {
  fakeNet({ badMedia: true });
  const { p, s } = await poster();
  await p.run(T0 + 60_000);
  assert.equal(s.map.get('post:2026-12-03-2100').ig.stage, 'failed');
  assert.equal(s.map.get('ig').broken, undefined);
});

test('the same 100/33 refusal about a media container fails that post only and does not pause Instagram', async () => {
  fakeNet({ containerGone: true });
  const { p, s } = await poster();
  await p.run(T0 + 60_000);
  await p.run(T0 + 6 * 60_000);
  await p.run(T0 + 11 * 60_000);
  assert.equal(s.map.get('ig').broken, undefined);
  assert.equal(s.map.get('post:2026-12-03-2100').ig.paused, undefined);
});

test('accountRefusal tells an account refusal from a post refusal', () => {
  assert.equal(accountRefusal({ code: 100, error_subcode: 33, message: "Object with ID 'C9' does not exist" }, 'IGID'), false);
  assert.equal(accountRefusal({ code: 100, error_subcode: 33, message: "Object with ID 'IGID9' does not exist" }, 'IGID'), false);
  assert.equal(accountRefusal({ code: 100, error_subcode: 33, message: "Object with ID 'IGID' does not exist" }, 'IGID'), true);
  assert.equal(accountRefusal({ code: 100, error_subcode: 33, message: 'Unsupported post request.' }), true);
  assert.equal(accountRefusal({ code: 190, message: 'revoked' }), true);
  assert.equal(accountRefusal({ code: 200, message: 'API access blocked.' }), true);
  assert.equal(accountRefusal({ code: 368, message: 'blocked' }), true);
  assert.equal(accountRefusal({ code: 100, message: 'Invalid parameter' }), false);
  assert.equal(accountRefusal({ code: 36003, error_subcode: 2207009, message: 'bad image' }), false);
  assert.equal(accountRefusal(undefined), false);
});

test('with two Instagram accounts shared, the poster connects @yapstats and never the other one', async () => {
  const { p, s } = await poster(T0, false);
  fakeNet({ accounts: [{ id: 'OTHER', username: 'curiocoded' }, { id: 'IGID', username: 'yapstats' }] });
  const login = await p.login('ig');
  const state = new URL(login.headers.get('location')).searchParams.get('state');
  await p.callback('ig', new URL(`https://yapstats.tech/social/instagram/callback?code=abc&state=${state}`));
  assert.equal(s.map.get('ig').userId, 'IGID');

  const { p: p2, s: s2 } = await poster(T0, false);
  fakeNet({ accounts: [{ id: 'OTHER', username: 'curiocoded' }, { id: 'X2', username: 'someoneelse' }] });
  const login2 = await p2.login('ig');
  const state2 = new URL(login2.headers.get('location')).searchParams.get('state');
  const page = await p2.callback('ig', new URL(`https://yapstats.tech/social/instagram/callback?code=abc&state=${state2}`));
  assert.equal(page.status, 400);
  assert.equal(s2.map.get('ig'), undefined);
});

test('a post whose container was already made waits with the rest while paused, and is skipped (not posted late) after 3 hours', async () => {
  fakeNet({ status: 'IN_PROGRESS' });
  const { p, s } = await poster();
  await p.run(T0 + 60_000);                                      // containers made, post at "wait"
  assert.equal(s.map.get('post:2026-12-03-2100').ig.stage, 'wait');
  await s.put('ig', { ...s.map.get('ig'), broken: true, brokenAt: T0, probedAt: T0 + 2 * 60_000 }); // paused by another post
  fakeNet({ refused: true });
  await p.run(T0 + 5 * 60_000);
  assert.equal(s.map.get('post:2026-12-03-2100').ig.paused, true);
  fakeNet();                                                      // access back only 5 hours later
  await p.run(T0 + 5 * 36e5);
  const ig = s.map.get('post:2026-12-03-2100').ig;
  assert.equal(ig.stage, 'missed');
  assert.equal(ig.mediaId, undefined);
});

test('a post paused mid-publish is reported as unknown, never as not posted', async () => {
  fakeNet();
  const { p, s } = await poster();
  await s.put('post:2026-12-03-2100', { ig: { stage: 'publishing', container: 'C5', since: T0, paused: true } });
  await s.put('ig', { ...s.map.get('ig'), broken: true, brokenAt: T0, probedAt: T0 + 4 * 36e5 });
  await p.run(T0 + 4 * 36e5 + 60_000);
  assert.equal(s.map.get('post:2026-12-03-2100').ig.stage, 'unknown');
});

test('a 100/33 about the container while the account is unreachable pauses Instagram instead of failing the post', async () => {
  fakeNet({ status: 'IN_PROGRESS' });
  const { p, s } = await poster();
  await p.run(T0 + 60_000);
  fakeNet({ refused: true, containerRefused: true });
  await p.run(T0 + 6 * 60_000);
  assert.equal(s.map.get('ig').broken, true);
  assert.notEqual(s.map.get('post:2026-12-03-2100').ig.stage, 'failed');
});

test('a 100/33 about a container that is really gone fails only that post (account still reachable)', async () => {
  fakeNet({ containerGone: true });
  const { p, s } = await poster();
  for (const m of [1, 6, 11, 16]) await p.run(T0 + m * 60_000);
  assert.equal(s.map.get('ig').broken, undefined);
  assert.equal(s.map.get('post:2026-12-03-2100').ig.stage, 'failed');
});

test('a post limited to Instagram (an Instagram-only repost) never reaches TikTok', async () => {
  const calls = fakeNet();
  const { p, s } = await poster();
  const original = queue.posts.slice();
  queue.posts.splice(0, queue.posts.length, { id: '2026-12-03-2130', at: '2026-12-03T21:30:00Z', type: 'repost', only: ['ig'], ai: false,
    ig: { video: 'media/2026-12-05-1830/video.mp4', caption: 'again' } });
  try {
    for (const m of [31, 36, 41]) await p.run(T0 + m * 60_000);
  } finally { queue.posts.splice(0, queue.posts.length, ...original); }
  const state = s.map.get('post:2026-12-03-2130');
  assert.equal(state.ig.stage, 'done');
  assert.equal(state.tt, undefined);
  assert.equal(calls.filter(c => c.url.includes('tiktokapis')).length, 0);
});

test('Instagram gets the AI label only when the queue entry says ig.aiLabel; TikTok, X and YouTube never do', async () => {
  const run = async (index, times) => {
    const calls = fakeNet();
    const start = Date.parse(queue.posts[index].at);
    const { p, s } = await poster(start);
    for (const [i, x] of queue.posts.entries()) if (i !== index) await s.put(`post:${x.id}`, { ig: { stage: 'done' }, tt: { stage: 'done' } });
    queue.posts[index].ig.aiLabel = true;
    try { for (const m of times) await p.run(start + m * 60_000); } finally { delete queue.posts[index].ig.aiLabel; }
    assert.equal(s.map.get(`post:${queue.posts[index].id}`).ig.stage, 'done');
    return calls;
  };
  const labelled = calls => calls.filter(c => c.body && 'is_ai_generated' in c.body);
  for (const [index, kind] of [[0, 'CAROUSEL'], [1, undefined], [2, 'REELS']]) {
    const calls = await run(index, [1, 6, 11]);
    assert.equal(labelled(calls).length, 1); // the post itself, never a carousel's children
    assert.equal(labelled(calls)[0].body.is_ai_generated, 'true');
    assert.equal(labelled(calls)[0].body.media_type, kind);
    assert.equal(labelled(calls)[0].body.is_carousel_item, undefined);
    assert.equal(calls.filter(c => c.body && 'is_aigc' in c.body).length, 0);
  }
  const { p } = await poster();
  const post = { ai: true, ig: { caption: 'cap yapstats.tech', aiLabel: true }, tt: { title: 't' } };
  for (const t of p.videoTargets()) assert.doesNotMatch(JSON.stringify(t.payload(post)), /isAiGenerated|synthetic|aigc/i);
  const { readFile } = await import('node:fs/promises');
  const code = await readFile(new URL('../social.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(code, /is_aigc|post\.ai\b|isAiGenerated:\s*(true|!)/);
});

// 12 Dec 2026: Meta answered the 21:00 carousel with "Application request limit reached" (code 4, is_transient false) and
// the poster failed it for good on the first try. A rate limit or spam hold must leave the post waiting, never failed.
test('a Meta rate limit holds Instagram back, keeps the post waiting, and it posts once the hold is over', async () => {
  fakeNet({ limit: 'rate' });
  const { p, s } = await poster();
  await p.run(T0 + 60_000);
  let state = s.map.get('post:2026-12-03-2100');
  assert.equal(state.ig.stage, 'children');         // not failed
  assert.equal(state.ig.tries, undefined);          // and not counted as a try
  assert.equal(state.ig.paused, true);
  assert.match(state.ig.error, /Application request limit reached \(code 4\)/);
  assert.equal(state.tt.stage, 'sent');             // TikTok carries on
  assert.ok(s.map.get('ig').heldUntil > T0);
  assert.equal(s.map.get('ig').broken, undefined);  // not treated as a refused account
  assert.ok((await p.status(T0 + 60_000)).instagram.heldBack);

  let calls = fakeNet({ limit: 'rate' });
  await p.run(T0 + 16 * 60_000);                     // during the 30-minute hold nothing goes to Instagram
  assert.equal(calls.filter(c => c.url.includes('graph.facebook.com')).length, 0);

  fakeNet();                                         // the limit has rolled over
  await p.run(T0 + 32 * 60_000);
  await p.run(T0 + 37 * 60_000);
  state = s.map.get('post:2026-12-03-2100');
  assert.equal(state.ig.stage, 'done');
  assert.equal(state.ig.paused, undefined);
  assert.equal(calls.filter(c => c.url.includes('/media_publish')).length, 0);
});

test('a rate limit at media_publish never fails the post and never publishes twice', async () => {
  fakeNet({ limit: 'rate', limitAt: '/media_publish' });
  const { p, s } = await poster();
  await p.run(T0 + 60_000);
  const state = s.map.get('post:2026-12-03-2100');
  assert.equal(state.ig.stage, 'publishing');
  assert.equal(state.ig.paused, true);
  const calls = fakeNet();
  await p.run(T0 + 32 * 60_000);                     // the status check comes first, then one publish
  assert.equal(s.map.get('post:2026-12-03-2100').ig.stage, 'done');
  assert.equal(calls.filter(c => c.url.includes('/media_publish')).length, 1);
});

test('the spam filter (code 4 / 2207051) waits an hour, and a post held for 3 hours is skipped, not failed', async () => {
  fakeNet({ limit: 'spam' });
  const { p, s } = await poster();
  await p.run(T0 + 60_000);
  assert.ok(s.map.get('ig').heldUntil >= T0 + 60_000 + 60 * 60_000);
  assert.notEqual(s.map.get('post:2026-12-03-2100').ig.stage, 'failed');
  await p.run(T0 + 3 * 36e5 + 10 * 60_000);
  assert.equal(s.map.get('post:2026-12-03-2100').ig.stage, 'missed');
});

test('heldBack and metaError', () => {
  assert.equal(heldBack({ code: 4, message: 'Application request limit reached' }), 30 * 60_000);
  assert.equal(heldBack({ code: 4, error_subcode: 2207051 }), 60 * 60_000);
  assert.ok(heldBack({ code: 17 }) && heldBack({ code: 32 }) && heldBack({ code: 613 }) && heldBack({ code: 80002 }));
  assert.ok(heldBack({ code: 9, error_subcode: 2207042 }));
  assert.equal(heldBack({ code: 36003, error_subcode: 2207009 }), 0);
  assert.equal(heldBack({ code: 100, error_subcode: 33 }), 0);
  assert.equal(heldBack(undefined), 0);
  assert.equal(metaError({ code: 4, error_subcode: 2207051, message: 'Application request limit reached' }), 'Application request limit reached (code 4/2207051)');
  assert.equal(metaError(undefined, 502), 'HTTP 502');
});
