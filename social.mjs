// Social poster: every 5 minutes the cron reads the queue from the social-queue branch on GitHub,
// publishes due posts to Instagram (Instagram API with Unified Login: a never-expiring
// Business Integration System User token on graph.facebook.com) and sends them to the
// TikTok inbox as drafts (Content Posting API, MEDIA_UPLOAD), or, when BUFFER_API_KEY is set, schedules TikTok posts in Buffer instead. State lives in one Durable Object.
//
// Public routes: /s/media/<id>/<file>.jpg and /s/media/<id>/video.mp4 serve queue media from yapstats.tech, because Instagram and
// TikTok fetch media by URL and TikTok only pulls from a verified URL prefix.
// Admin routes need ?key=<SOCIAL_KEY>: /social/status, /social/run, /social/instagram/login, /social/tiktok/login.

export const RAW = 'https://raw.githubusercontent.com/Mohamed-Elhossamy/yapstats/social-queue/';
const IG_API = 'https://graph.facebook.com/v25.0';
const TT_API = 'https://open.tiktokapis.com/v2';
const MEDIA = /^media\/\d{4}-\d\d-\d\d-\d{4}\/(?:(?:ig|tt)-\d\d\.jpg|video\.mp4)$/;
const GRACE = 3 * 36e5;          // a post more than 3 hours late is skipped, not dumped late
const MAX_TRIES = 3;
const PROBE_EVERY = 15 * 60_000; // while Instagram is paused, test the account this often
const WAIT_LIMIT = 2 * 36e5;     // give up on a container/draft still processing after 2 hours
const RUNWAY = 7 * 864e5;        // email once a day when less than a week of posts is left
const BUDGET = 40;               // outbound requests per run (Workers free plan allows 50)
const LOCK = 4 * 60_000;         // a run holds the lock this long, so the next cron tick (5 min) can start if it died
const RUN_TIME = 3 * 60_000;     // start no new request after this, so a slow run always ends before its lock does
const REQUEST_TIME = 30_000;     // give up on a request that has not answered
const MAIL_TIME = 10_000;
const MAIL_KEEP = 3 * 864e5;     // keep trying to send an alert email for this long
const MAIL_RETRIES = 5;          // waiting alert emails sent per run (they are outside BUDGET)
// Buffer (optional): when BUFFER_API_KEY is set, TikTok posts go through Buffer, whose audited TikTok app publishes them
// publicly at the scheduled time, so no phone is needed. The TikTok inbox drafts stop. Buffer's free plan holds 10 queued
// posts per channel, so posts are handed over only LEAD ahead of their time (3 posts a day -> at most ~5 waiting).
const BUFFER_API = 'https://api.buffer.com';
const BUFFER_UPLOADS = 'https://uploads.buffer.com';
const LEAD = 36 * 36e5;
const X_LEAD = 3 * 36e5;          // X holds 10 too but gets far more videos: book late, so slots go to whatever is due next
// TikTok via Buffer carries every lane (8 posts a day from 23 Dec 2026). A day ahead kept 8 of Buffer's 10 places taken, so
// the game clips booked by hand had no room. 4 hours ahead keeps about 3 waiting; a post is still sent up to GRACE late.
const BF_LEAD = 4 * 36e5;
const FULL = /limit|queue is full|too many scheduled/i;
const BUFFER_IMAGES = 10;        // Buffer takes at most 10 images per TikTok post
// X: every queued video is also scheduled in Buffer on the X channel, in its own pass after the other steps, so an X
// problem can never block or change ig, tt or bf. BUFFER_X_CHANNEL_ID overrides the channel.
const X_CHANNEL = '6b1b52735ead0a865d8d2717';
// YouTube Shorts: the same videos also go to the YouTube channel through Buffer, in the same separate pass as X.
// BUFFER_YT_CHANNEL_ID overrides the channel.
const YT_CHANNEL = '6b1c90c35ead0a865da00eb7';
const YT_TITLE = 100;            // YouTube's title limit (characters)
const YT_DESCRIPTION = 4500;     // YouTube allows 5,000 bytes; leave room for multi-byte characters
const X_LIMIT = 280;
const X_LINK = 23;               // X counts every link as 23 characters
const SITE = 'yapstats.tech';
// AI label: Instagram only, on posts that show AI women: the queue entry says `ig.aiLabel: true` (Mohamed, 28 Dec 2026; the
// planner's ai_label.py sets it). TikTok, X and YouTube never get one, and the older top-level `ai` field is still ignored.
const igLabel = post => (post.ig.aiLabel === true ? { is_ai_generated: 'true' } : {});

const html = (title, body, status = 200) => new Response(
  `<!doctype html><meta name="viewport" content="width=device-width"><title>${title}</title><body style="font:18px system-ui;padding:24px;max-width:640px"><h1>${title}</h1><p>${body}</p></body>`,
  { status, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });
const json = (data, status = 200) => new Response(JSON.stringify(data, null, 1),
  { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
const escape = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

export async function socialFetch(request, env) {
  const url = new URL(request.url);
  if (url.pathname.startsWith('/s/')) {
    const path = url.pathname.slice(3);
    if (!MEDIA.test(path) || !['GET', 'HEAD'].includes(request.method)) return new Response('Not found', { status: 404 });
    const range = request.headers.get('range');
    const upstream = await fetch(RAW + path, { cf: { cacheTtl: 300 }, ...(range ? { headers: { range } } : {}) });
    if (!upstream.ok) return new Response('Not found', { status: 404 });
    const headers = { 'content-type': path.endsWith('.mp4') ? 'video/mp4' : 'image/jpeg', 'cache-control': 'public, max-age=3600', 'accept-ranges': 'bytes' };
    for (const h of ['content-length', 'content-range']) if (upstream.headers.get(h)) headers[h] = upstream.headers.get(h);
    return new Response(request.method === 'HEAD' ? null : upstream.body, { status: upstream.status, headers });
  }
  const allowed = ['/social/status', '/social/run', '/social/instagram/login', '/social/instagram/callback',
    '/social/tiktok/login', '/social/tiktok/callback'];
  if (!allowed.includes(url.pathname) || request.method !== 'GET') return new Response('Not found', { status: 404 });
  return poster(env).fetch(request);
}

export function socialCron(env, ctx) {
  ctx.waitUntil(poster(env).fetch('https://social.internal/cron', { method: 'POST' }));
}

const poster = env => env.SOCIAL.get(env.SOCIAL.idFromName('main'));

function keyOk(env, given) {
  const want = env.SOCIAL_KEY || '';
  if (want.length < 16 || typeof given !== 'string' || given.length !== want.length) return false;
  let diff = 0;
  for (let i = 0; i < want.length; i++) diff |= want.charCodeAt(i) ^ given.charCodeAt(i);
  return diff === 0;
}

class ApiError extends Error {
  constructor(message, retry = true) { super(message); this.retry = retry; }
}

// Meta refused the account itself, not this one post: token revoked (190), the account cannot be loaded (100/33: suspended,
// disconnected, or a Meta outage), permission removed (10), "API access blocked" (identity checkpoint), policy block (368).
// Such a refusal pauses Instagram and leaves the post waiting; it must never mark the post failed (12 Dec 2026: one refusal
// used to fail every post for good and email each one). 100/33 counts only when it names the account: the same code about a
// media container is a problem with that one post.
export function accountRefusal(error, accountId) {
  if (!error) return false;
  const code = error.code, text = String(error.message || '');
  if (code === 100 && error.error_subcode === 33) return !accountId || text.includes(`'${accountId}'`);
  return code === 190 || code === 10 || code === 368 || /API access blocked/i.test(text);
}

// Meta is holding Instagram back for a while: it says nothing is wrong with the post, only that too much was sent, or
// that publishing looks like spam. 12 Dec 2026: "Application request limit reached" (code 4) failed the 21:00 carousel for
// good. Code 4 is also how Instagram's spam filter answers (subcode 2207051, same message, is_transient false). Either
// way the post waits and Instagram is left alone for a while; it never fails the post. Returns how long to wait (ms) or 0.
const HOLD = 30 * 60_000;        // rate limits: Meta's windows roll over an hour, so try again in 30 minutes
const SPAM_HOLD = 60 * 60_000;   // spam filter: back off longer, so at most a few attempts in the 3-hour grace
export function heldBack(error) {
  if (!error) return 0;
  const code = error.code, sub = error.error_subcode;
  if (code === 4 && sub === 2207051) return SPAM_HOLD;
  if ([4, 17, 32, 613, 80002].includes(code)) return HOLD;
  if (code === 9 && sub === 2207042) return 6 * HOLD; // the 25-posts-a-day publishing cap
  return 0;
}

// Meta's message with its code and subcode, so an alert tells apart errors that share a message (code 4 above).
export function metaError(error, status) {
  if (!error) return `HTTP ${status}`;
  const code = error.code !== undefined ? ` (code ${error.code}${error.error_subcode ? `/${error.error_subcode}` : ''})` : '';
  return `${error.message || 'no message'}${code}`;
}

export class SocialPoster {
  constructor(state, env) {
    this.storage = state.storage;
    this.env = env;
  }

  async fetch(request) {
    const url = new URL(request.url);
    try {
      if (url.pathname === '/cron') return json(await this.run(Date.now()));
      const p = url.pathname;
      if (p.endsWith('/callback')) return await this.callback(p.includes('instagram') ? 'ig' : 'tt', url);
      if (!keyOk(this.env, url.searchParams.get('key'))) return new Response('Not found', { status: 404 });
      if (p === '/social/status') return json(await this.status());
      if (p === '/social/run') return json(await this.run(Date.now()));
      if (p === '/social/instagram/login') return await this.login('ig');
      if (p === '/social/tiktok/login') return await this.login('tt');
      return new Response('Not found', { status: 404 });
    } catch (error) {
      await this.log('-', 'system', `error: ${error.message}`);
      return json({ error: error.message }, 500);
    }
  }

  /* ---------- connecting accounts ---------- */

  redirect(provider) {
    return `${this.env.SITE_ORIGIN}/social/${provider === 'ig' ? 'instagram' : 'tiktok'}/callback`;
  }

  async login(provider) {
    const env = this.env;
    if (provider === 'ig' && !(env.IG_APP_ID && env.IG_CONFIG_ID && env.IG_APP_SECRET)) return html('Instagram not set up', 'IG_APP_ID, IG_CONFIG_ID and IG_APP_SECRET are needed.', 400);
    if (provider === 'tt' && !(env.TIKTOK_CLIENT_KEY && env.TIKTOK_CLIENT_SECRET)) return html('TikTok not set up', 'TIKTOK_CLIENT_KEY and TIKTOK_CLIENT_SECRET are missing.', 400);
    const state = crypto.randomUUID();
    await this.storage.put(`oauth:${state}`, { provider, exp: Date.now() + 15 * 60_000 });
    const target = provider === 'ig'
      ? 'https://www.facebook.com/dialog/oauth?' + new URLSearchParams({ client_id: env.IG_APP_ID, config_id: env.IG_CONFIG_ID,
        override_default_response_type: 'true', redirect_uri: this.redirect('ig'), response_type: 'code', state })
      : 'https://www.tiktok.com/v2/auth/authorize/?' + new URLSearchParams({ client_key: env.TIKTOK_CLIENT_KEY, redirect_uri: this.redirect('tt'),
        response_type: 'code', scope: 'user.info.basic,video.upload', state });
    return Response.redirect(target, 302);
  }

  async callback(provider, url) {
    const state = url.searchParams.get('state') || '';
    const saved = await this.storage.get(`oauth:${state}`);
    await this.storage.delete(`oauth:${state}`);
    if (!saved || saved.provider !== provider || saved.exp < Date.now()) return html('Link expired', 'Start again from the login link.', 400);
    const code = (url.searchParams.get('code') || '').replace(/#_$/, '');
    if (!code) return html('Not connected', escape(url.searchParams.get('error_description') || url.searchParams.get('error') || 'No code returned.'), 400);
    if (provider === 'ig') {
      const token = await this.get(`${IG_API}/oauth/access_token?` + new URLSearchParams({ client_id: this.env.IG_APP_ID,
        client_secret: this.env.IG_APP_SECRET, redirect_uri: this.redirect('ig'), code }));
      if (!token.access_token) throw new Error(`Instagram token exchange failed: ${JSON.stringify(token).slice(0, 300)}`);
      const list = await this.get(`${IG_API}/me/assigned_instagram_accounts?` + new URLSearchParams({ fields: 'id,username', access_token: token.access_token }));
      const accounts = (list.data || []).filter(a => a.id);
      if (!accounts.length) return html('No Instagram account shared', `Log in again and share your Instagram account. (${escape(JSON.stringify(list).slice(0, 200))})`, 400);
      // Several accounts can be shared through the same Meta app (12 Dec 2026: a second account was added). Never guess:
      // post only as IG_USERNAME (default @yapstats), or as the one account shared.
      const want = (this.env.IG_USERNAME || 'yapstats').trim().replace(/^@/, '');
      const wanted = accounts.find(a => a.username === want) || (accounts.length === 1 ? accounts[0] : null);
      if (!wanted) return html('Wrong Instagram account', `Shared: ${escape(accounts.map(a => '@' + a.username).join(', '))}.`, 400);
      await this.storage.put('ig', { token: token.access_token, userId: String(wanted.id), username: wanted.username || wanted.id,
        refreshedAt: Date.now(), expires: token.expires_in ? Date.now() + token.expires_in * 1000 : Date.now() + 100 * 365 * 864e5 });
      await Promise.all(['alert:ig-token', 'alert:ig-paused', 'alert:ig-back'].map(k => this.storage.delete(k))); // a later pause emails at once
      await this.log('-', 'instagram', `connected @${wanted.username}`);
      return html('Instagram connected', `Posting as @${escape(wanted.username || wanted.id)}.`);
    }
    const token = await this.form(`${TT_API}/oauth/token/`, { client_key: this.env.TIKTOK_CLIENT_KEY,
      client_secret: this.env.TIKTOK_CLIENT_SECRET, code, grant_type: 'authorization_code', redirect_uri: this.redirect('tt') });
    if (!token.access_token) throw new Error(`TikTok token exchange failed: ${JSON.stringify(token).slice(0, 300)}`);
    if (!String(token.scope || '').split(',').includes('video.upload')) return html('Not connected', 'TikTok did not grant video.upload. Try again and allow uploads.', 400);
    await this.saveTikTok(token);
    await this.log('-', 'tiktok', 'connected');
    return html('TikTok connected', 'Drafts will arrive in your TikTok inbox at each scheduled time.');
  }

  async saveTikTok(token) {
    const now = Date.now();
    await this.storage.put('tt', { access: token.access_token, accessExp: now + token.expires_in * 1000,
      refresh: token.refresh_token, refreshExp: now + token.refresh_expires_in * 1000, openId: token.open_id });
  }

  /* ---------- HTTP helpers (counted against the run's budget) ---------- */

  // The request was not sent, so whatever it would have created does not exist: `refused` lets the step roll back.
  spend() {
    if (this.budget === undefined || (--this.budget >= 0 && Date.now() < this.deadline)) return;
    throw Object.assign(new ApiError('request budget used up for this run'), { refused: true });
  }

  async request(url, init) {
    this.spend();
    let response, text;
    try {
      response = await fetch(url, { ...init, signal: AbortSignal.timeout(REQUEST_TIME) });
      text = await response.text();
    } catch (error) { throw new ApiError(`network: ${error.message}`); }
    let body;
    try { body = JSON.parse(text); } catch { body = { raw: text.slice(0, 300) }; }
    body._status = response.status;
    // Meta's own count of how close the app/account is to its limits: logged when Meta holds Instagram back.
    const usage = ['x-app-usage', 'x-business-use-case-usage'].map(h => response.headers?.get?.(h) && `${h}: ${response.headers.get(h)}`).filter(Boolean);
    if (usage.length) body._usage = usage.join('; ').slice(0, 400);
    return body;
  }

  get(url) { return this.request(url); }
  form(url, data) {
    return this.request(url, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(data) });
  }
  tiktok(path, data, token) {
    return this.request(`${TT_API}${path}`, { method: 'POST', body: JSON.stringify(data),
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json; charset=UTF-8' } });
  }

  /* ---------- the run ---------- */

  async run(now) {
    const lock = await this.storage.get('lock');
    if (lock && lock > now) return { skipped: 'another run is in progress' };
    await this.storage.put('lock', now + LOCK);
    this.budget = BUDGET;
    this.deadline = Date.now() + RUN_TIME;
    const missed = [];
    try {
      await this.resendAlerts();
      const queue = await this.get(`${RAW}queue.json?t=${Math.floor(now / 60_000)}`);
      if (!Array.isArray(queue.posts)) {
        await this.alert('queue unreadable', `queue.json on the social-queue branch could not be read (HTTP ${queue._status}). Nothing posts until it is fixed.`, 'queue-unreadable');
        throw new Error(`queue unreadable (${queue._status})`);
      }
      const last = Math.max(0, ...queue.posts.map(x => Date.parse(x.at)).filter(Number.isFinite));
      if (last - now < RUNWAY) await this.alert('queue running out', `The last queued post is ${last ? new Date(last).toISOString() : 'missing'}. Add posts before then or posting stops.`, 'queue-low');
      let ig = await this.instagramAccount(now);
      const tt = await this.tiktokAccount(now);
      const done = [];
      const buffer = this.env.BUFFER_API_KEY ? await this.bufferAccount() : null;
      for (const post of queue.posts) {
        const at = Date.parse(post.at);
        const steps = [['ig', ig, this.instagramStep], ['tt', tt, this.tiktokStep]];
        if (this.env.BUFFER_API_KEY) steps[1] = ['bf', buffer, this.bufferStep];
        if (!(at <= now) && !(buffer && at - now <= BF_LEAD)) continue;
        const state = (await this.storage.get(`post:${post.id}`)) || {};
        const before = JSON.stringify(state);
        this.save = () => this.storage.put(`post:${post.id}`, state); // steps save before any call that can't be repeated
        for (const [key, account, step] of steps) {
          // `only` limits a post to some networks, e.g. an Instagram-only repost of a post Instagram missed: ["ig"].
          if (Array.isArray(post.only) && !post.only.includes(key === 'bf' ? 'tt' : key)) continue;
          if (at > now && key !== 'bf') continue; // only Buffer gets posts ahead of time
          if (key === 'bf' && state.tt?.stage) continue; // already sent as a TikTok draft before Buffer was switched on
          const s = state[key] ||= {};
          // Posts Buffer refused only because its queue was full (before full queues waited) get another go.
          if (key === 'bf' && s.stage === 'failed' && FULL.test(s.error || '') && s.assets?.length && now - at <= GRACE) Object.assign(s, { stage: 'processing', full: true, tries: 0 });
          if (['done', 'failed', 'missed', 'unknown'].includes(s.stage)) continue;
          if ((!s.stage || s.paused || s.full) && now - at > GRACE) {
            const paused = key === 'ig' && (s.paused || this.igPaused);
            const unclear = s.stage === 'publishing'; // a publish request went out before the pause: it may be live
            s.stage = unclear ? 'unknown' : 'missed';
            delete s.paused;
            await this.log(post.id, key, unclear ? 'unknown: Instagram was paused mid-publish; check the profile'
              : paused ? 'missed: Instagram was paused for more than 3 hours' : 'missed: more than 3 hours late');
            if (paused) await this.alert(`Instagram post ${post.id} ${unclear ? 'may not be up' : 'was skipped'}`, unclear
              ? 'Instagram was paused while this post was being published. Check the profile and post it by hand if it is missing.'
              : `Instagram stayed paused for more than 3 hours after this post was due, so it was not posted${s.error ? ` (Meta: ${s.error})` : ''}. Post it by hand if you still want it up.`);
            else if (s.full) await this.alert(`Buffer (TikTok) post ${post.id} was skipped`, `Buffer's TikTok queue stayed full until 3 hours after this post was due (${s.error}). Post it by hand if you still want it up.`);
            else missed.push(`${post.id}: ${key === 'ig' ? 'Instagram' : 'TikTok'}`);
            continue;
          }
          if (s.stage === 'initiating') { // an earlier run was cut off (e.g. by a deploy) while the post was being created
            s.stage = 'unknown';
            await this.log(post.id, key, 'unknown: the poster was cut off while creating this post');
            await this.alert(`TikTok post ${post.id} may not be up`, `The poster was cut off while sending this post, so it may or may not have gone through. It is not sent again, to avoid a duplicate. Check ${key === 'bf' ? 'Buffer' : 'the TikTok inbox'} and post it by hand if it is missing.`);
            continue;
          }
          if (!account) { // a post already part-way through waits with the rest while Instagram is paused
            if (key === 'ig' && this.igPaused && s.stage && !s.paused) s.paused = true;
            continue;
          }
          try {
            await step.call(this, post, s, account, now);
            if (s.paused) { delete s.paused; delete s.error; }
          } catch (error) {
            if (error.message.startsWith('request budget')) {
              if (s.stage === 'initiating') delete s.stage; // a TikTok draft that was never sent (Buffer steps roll back themselves)
              await this.storage.put(`post:${post.id}`, state);
              return { stopped: 'budget', done };
            }
            if (error.account || error.held) { // the account was refused or held back, not the post: it waits, and nothing else goes to Instagram this run
              s.paused = true;
              s.error = error.message;
              ig = null;
              await this.log(post.id, key, `waiting: Instagram is ${error.held ? 'held back by Meta' : 'paused'} (${error.message})`);
              continue;
            }
            if (error.full) { // Buffer's queue is full: wait for a free slot on later ticks without using up the retries
              if (s.error !== error.message) await this.log(post.id, key, `waiting, Buffer queue full: ${error.message}`);
              Object.assign(s, { full: true, error: error.message });
              await this.storage.put(`post:${post.id}`, state); // save() stored 'initiating' before the refusal rolled it back
              continue;
            }
            s.tries = (s.tries || 0) + 1;
            s.error = error.message;
            // A draft request that may or may not have reached TikTok is never resent: a duplicate is worse than a gap.
            if (s.stage === 'initiating') s.stage = 'unknown';
            else if (!error.retry || s.tries >= MAX_TRIES) s.stage = s.stage === 'publishing' ? 'unknown' : 'failed';
            await this.log(post.id, key, `${s.stage === 'failed' || s.stage === 'unknown' ? 'FAILED' : 'retrying'}: ${error.message}`);
            if (s.stage === 'failed' || s.stage === 'unknown') await this.alert(`${{ ig: 'Instagram', tt: 'TikTok', bf: 'Buffer (TikTok)' }[key]} post ${post.id} failed`, error.message);
          }
        }
        if (JSON.stringify(state) !== before) {
          await this.storage.put(`post:${post.id}`, state);
          done.push(post.id);
        }
      }
      if (buffer) await this.xPass(queue.posts, buffer, now, done);
      return { ok: true, touched: done, budgetLeft: this.budget };
    } finally {
      if (missed.length) await this.alert(`${missed.length} missed`, `These were more than 3 hours late when the poster got to them, so they were not posted. The poster was probably down or not connected.\n\n${missed.join('\n')}\n\nPost them by hand if you still want them up.`);
      await this.storage.delete('lock');
      this.budget = undefined;
    }
  }

  async instagramAccount(now) {
    // Unified Login issues a system-user token that does not expire, so there is nothing to refresh.
    this.igPaused = false;
    const ig = await this.storage.get('ig');
    if (!ig || ig.expires <= now) return null;
    const held = !ig.broken && ig.heldUntil > now; // Meta asked for a break (rate limit or spam filter): send nothing until then
    this.igPaused = !!ig.broken || held;
    if (!ig.broken) return held ? null : ig;
    // Paused after Meta refused the account. Test it every 15 minutes and carry on by itself once it answers again.
    if (now - (ig.probedAt || 0) < PROBE_EVERY) return null;
    if (!await this.instagramReachable(ig)) { await this.storage.put('ig', { ...ig, probedAt: now }); return null; }
    const { broken, brokenAt, brokenWhy, probedAt, ...working } = ig;
    await this.storage.put('ig', working);
    this.igPaused = false;
    await this.log('-', 'instagram', 'access is back: posting resumed');
    // Both emails go at most once a day, so an account that keeps flapping cannot flood the inbox.
    await this.alert('Instagram is working again', 'Meta accepts the account again. Posting has resumed by itself; posts due in the last 3 hours go out now.', 'ig-back');
    return working;
  }

  async tiktokAccount(now) {
    const tt = await this.storage.get('tt');
    if (!tt) return null;
    if (tt.accessExp - now < 10 * 60_000) {
      if (tt.refreshExp <= now) { await this.alert('TikTok needs reconnecting', 'The refresh token expired.', 'tt-refresh'); return null; }
      const fresh = await this.form(`${TT_API}/oauth/token/`, { client_key: this.env.TIKTOK_CLIENT_KEY,
        client_secret: this.env.TIKTOK_CLIENT_SECRET, grant_type: 'refresh_token', refresh_token: tt.refresh });
      if (!fresh.access_token) {
        await this.log('-', 'tiktok', `token refresh failed: ${JSON.stringify(fresh).slice(0, 200)}`);
        await this.alert('TikTok needs reconnecting', 'Token refresh failed. Open /social/tiktok/login?key=… to reconnect.', 'tt-refresh');
        return null;
      }
      await this.saveTikTok(fresh); // refresh tokens rotate: store the new one at once
      return this.storage.get('tt');
    }
    return tt;
  }

  // One request that needs the publishing permission on the account: answers only when the poster may post as it again.
  async instagramReachable(ig) {
    let probe;
    try {
      probe = await this.get(`${IG_API}/${ig.userId}/content_publishing_limit?` + new URLSearchParams({ fields: 'quota_usage', access_token: ig.token }));
    } catch (error) {
      if (error.message.startsWith('request budget')) throw error;
      return false;
    }
    return !probe.error && probe._status < 400;
  }

  mediaUrl(path) { return /^https:\/\//.test(path) ? path : `${this.env.SITE_ORIGIN}/s/${path}`; }

  // Instagram: create containers, wait for FINISHED, publish once.
  async instagramStep(post, s, ig, now) {
    const base = `${IG_API}/${ig.userId}`;
    const check = async body => {
      if (!body.error && body._status < 400) return body;
      let account = accountRefusal(body.error, ig.userId);
      // The same 100/33 about a media container can mean the account itself is gone: one extra request tells them apart.
      if (!account && body.error?.code === 100 && body.error?.error_subcode === 33) account = !await this.instagramReachable(ig);
      if (account) { // pause Instagram and keep the post waiting, instead of failing every post
        const why = body.error.message || `code ${body.error.code}`;
        await this.storage.put('ig', { ...ig, broken: true, brokenAt: now, brokenWhy: why, probedAt: now });
        this.igPaused = true;
        await this.alert(body.error.code === 190 ? 'Instagram needs reconnecting' : 'Instagram is paused: Meta refused the account',
          body.error.code === 190 ? 'The access token was revoked. Open /social/instagram/login?key=… to reconnect.'
            : `Meta answered: ${why}\n\nNo post has been marked failed. The poster tests the account every 15 minutes and carries on by itself when Meta accepts it again; a post waits up to 3 hours and is then skipped (you get one email per skipped post).\n\nIf it stays paused: open the Instagram app and check the account for a suspension or checkpoint notice, check the account under Instagram accounts in Meta Business settings, then reconnect at /social/instagram/login?key=…`,
          body.error.code === 190 ? 'ig-token' : 'ig-paused');
        const error = new ApiError(why, false);
        error.account = true;
        throw error;
      }
      const why = metaError(body.error, body._status);
      const wait = heldBack(body.error);
      if (wait) { // too much sent, or the spam filter: hold Instagram back and keep the post waiting, never fail it
        const until = now + wait;
        await this.storage.put('ig', { ...ig, heldUntil: until, heldWhy: why });
        this.igPaused = true;
        await this.log('-', 'instagram', `held back by Meta until ${new Date(until).toISOString()}: ${why}${body._usage ? ` [${body._usage}]` : ''}`);
        const spam = body.error.error_subcode === 2207051;
        await this.alert('Instagram is held back by Meta', `Meta answered: ${why}\n\n${spam
          ? 'This is Instagram\'s spam filter refusing to publish, not a problem with the post itself. The poster waits an hour between attempts.'
          : 'Meta is limiting how many requests the app may send. The poster waits 30 minutes and tries again.'}\n\nNo post has been marked failed. A post still waiting 3 hours after its time is skipped (you get one email per skipped post).`, 'ig-held');
        const error = new ApiError(why, true);
        error.held = true;
        throw error;
      }
      throw new ApiError(why, body._status >= 500 || !!body.error?.is_transient);
    };
    if (!s.stage && post.ig.video) {
      const body = await check(await this.form(`${base}/media`, { media_type: 'REELS', video_url: this.mediaUrl(post.ig.video), caption: post.ig.caption,
        share_to_feed: 'true', ...igLabel(post), access_token: ig.token }));
      Object.assign(s, { stage: 'wait', container: body.id, since: now });
      await this.save();
    }
    if (!s.stage || s.stage === 'children') {
      const media = post.ig.media;
      if (media.length === 1) {
        const body = await check(await this.form(`${base}/media`, { image_url: this.mediaUrl(media[0]), caption: post.ig.caption,
          ...igLabel(post), access_token: ig.token }));
        Object.assign(s, { stage: 'wait', container: body.id, since: now });
      } else {
        s.stage = 'children';
        s.children ||= [];
        for (let i = s.children.length; i < media.length; i++) {
          const body = await check(await this.form(`${base}/media`, { image_url: this.mediaUrl(media[i]), is_carousel_item: 'true', access_token: ig.token }));
          s.children.push(body.id);
          await this.save();
        }
        const body = await check(await this.form(`${base}/media`, { media_type: 'CAROUSEL', children: s.children.join(','), caption: post.ig.caption,
          ...igLabel(post), access_token: ig.token }));
        Object.assign(s, { stage: 'wait', container: body.id, since: now });
      }
      await this.save(); // keep the container id even if a later step stops the run
    }
    if (s.stage === 'wait' || s.stage === 'publishing') {
      const status = await check(await this.get(`${IG_API}/${s.container}?` + new URLSearchParams({ fields: 'status_code', access_token: ig.token })));
      if (status.status_code === 'PUBLISHED') { s.stage = 'done'; await this.log(post.id, 'ig', 'published'); return; }
      if (status.status_code === 'ERROR' || status.status_code === 'EXPIRED') throw new ApiError(`container ${status.status_code}`, false);
      if (status.status_code !== 'FINISHED') {
        if (now - s.since > WAIT_LIMIT) throw new ApiError(`container still ${status.status_code} after 2 hours`, false);
        return;
      }
      s.stage = 'publishing';
      await this.save();
      const published = await check(await this.form(`${base}/media_publish`, { creation_id: s.container, access_token: ig.token }));
      Object.assign(s, { stage: 'done', mediaId: published.id });
      await this.log(post.id, 'ig', `published ${published.id}`);
      if (post.ig.aiLabel === true) { // read the label back; the post is already out, so this can only be reported
        try {
          const live = await this.get(`${IG_API}/${published.id}?` + new URLSearchParams({ fields: 'is_ai_generated', access_token: ig.token }));
          await this.log(post.id, 'ig', live.is_ai_generated === true ? 'AI label is on' : `AI label not confirmed: ${metaError(live.error, live._status)}`);
        } catch (error) { await this.log(post.id, 'ig', `AI label not checked: ${error.message}`); }
      }
    }
  }

  // TikTok: send the photos to the inbox as a draft, then confirm TikTok received them.
  async tiktokStep(post, s, tt, now) {
    if (!s.stage) {
      s.stage = 'initiating';
      await this.save();
      const body = post.tt.video
        // Inbox video uploads take only the video: TikTok has no caption field here, so the caption is added in the app.
        ? await this.tiktok('/post/publish/inbox/video/init/', { source_info: { source: 'PULL_FROM_URL', video_url: this.mediaUrl(post.tt.video) } }, tt.access)
        : await this.tiktok('/post/publish/content/init/', {
        media_type: 'PHOTO', post_mode: 'MEDIA_UPLOAD',
        post_info: { title: post.tt.title, description: post.tt.description },
        source_info: { source: 'PULL_FROM_URL', photo_cover_index: 0, photo_images: post.tt.media.map(m => this.mediaUrl(m)) },
      }, tt.access);
      if (body.error?.code !== 'ok' || !body.data?.publish_id) {
        delete s.stage; // TikTok answered with a refusal, so nothing was created: safe to retry
        throw new ApiError(`${body.error?.code || body._status}: ${body.error?.message || ''}`.trim(),
          !/spam_risk|scope|unaudited|url_ownership|invalid_params/.test(body.error?.code || ''));
      }
      Object.assign(s, { stage: 'sent', publishId: body.data.publish_id, since: now });
      return;
    }
    if (s.stage === 'sent') {
      const body = await this.tiktok('/post/publish/status/fetch/', { publish_id: s.publishId }, tt.access);
      const status = body.data?.status;
      if (status === 'SEND_TO_USER_INBOX' || status === 'PUBLISH_COMPLETE') { s.stage = 'done'; await this.log(post.id, 'tt', 'draft in TikTok inbox'); return; }
      if (status === 'FAILED') {
        const reason = body.data?.fail_reason || 'unknown';
        if (['internal', 'photo_pull_failed'].includes(reason)) { delete s.stage; delete s.publishId; throw new ApiError(`FAILED ${reason}`); }
        throw new ApiError(`FAILED ${reason}`, false);
      }
      if (now - s.since > WAIT_LIMIT) throw new ApiError(`still ${status} after 2 hours`, false);
    }
  }

  /* ---------- Buffer (TikTok without a phone) ---------- */

  buffer(query, variables) {
    return this.request(BUFFER_API, { method: 'POST', body: JSON.stringify({ query, variables }),
      headers: { authorization: `Bearer ${this.env.BUFFER_API_KEY.trim()}`, 'content-type': 'application/json' } });
  }

  async bufferData(query, variables) {
    const body = await this.buffer(query, variables);
    if (body.errors?.length || !body.data || body._status >= 400) {
      const error = new ApiError(`Buffer: ${body.errors?.map(e => e.message).join('; ') || body.raw || 'HTTP ' + body._status}`, ![401, 403].includes(body._status));
      error.refused = body._status < 500; // Buffer answered with a refusal, so nothing was created
      throw error;
    }
    return body.data;
  }

  // The organization and TikTok channel are looked up once and kept (BUFFER_CHANNEL_ID picks one if there are several).
  async bufferAccount() {
    const saved = await this.storage.get('bf');
    if (saved?.channelId) return saved;
    try {
      const data = await this.bufferData('query { account { organizations { id } } }');
      for (const { id: organizationId } of data.account.organizations) {
        const { channels } = await this.bufferData('query($o: OrganizationId!) { channels(input: { organizationId: $o }) { id service name } }', { o: organizationId });
        const channel = channels.find(c => this.env.BUFFER_CHANNEL_ID ? c.id === this.env.BUFFER_CHANNEL_ID : c.service === 'tiktok');
        if (channel) {
          const account = { organizationId, channelId: channel.id, name: channel.name };
          await this.storage.put('bf', account);
          await this.log('-', 'buffer', `connected TikTok channel ${channel.name}`);
          return account;
        }
      }
      await this.alert('Buffer has no TikTok channel', 'Connect TikTok in Buffer (Channels).', 'bf-channel');
    } catch (error) {
      await this.log('-', 'buffer', `setup failed: ${error.message}`);
    }
    return null;
  }

  // Upload each image or the video to Buffer from its yapstats.tech URL, wait until Buffer has processed them,
  // then create one post scheduled for the queue time. The create call is never repeated: a duplicate is worse than a gap.
  // Upload each file to Buffer from its yapstats.tech URL and wait until Buffer has processed them.
  // Returns true once every asset is ready (stage 'processing'); false while still waiting.
  async bufferMedia(post, s, bf, files, now) {
    if (!s.stage) Object.assign(s, { stage: 'uploading', assets: [] });
    if (s.stage === 'uploading') {
      for (let i = s.assets.length; i < files.length; i++) {
        const body = await this.request(`${BUFFER_UPLOADS}/uploads/url`, { method: 'POST',
          headers: { authorization: `Bearer ${this.env.BUFFER_API_KEY.trim()}`, 'content-type': 'application/json' },
          body: JSON.stringify({ url: this.mediaUrl(files[i]), metadata: { name: `${post.id}-${files[i].split('/').pop()}`, organizationId: bf.organizationId } }) });
        const asset = body.asset || body;
        if (body._status >= 400 || !asset.id) throw new ApiError(`Buffer upload ${body._status}: ${JSON.stringify(body).slice(0, 200)}`, body._status >= 500 || body._status === 429);
        s.assets.push({ id: asset.id, ready: body._status === 200 && asset.status !== 'processing' });
        await this.save();
      }
      Object.assign(s, { stage: 'processing', since: now });
    }
    if (s.stage === 'processing') {
      const waiting = s.assets.filter(a => !a.ready).map(a => a.id);
      if (waiting.length) {
        const data = await this.bufferData('query($i: AssetsInput!) { assets(input: $i) { edges { node { id status } } } }',
          { i: { ids: waiting, organizationId: bf.organizationId } });
        for (const { node } of data.assets.edges) {
          const a = s.assets.find(x => x.id === node.id);
          if (node.status === 'failed') { delete s.stage; s.assets = []; throw new ApiError(`Buffer could not process ${node.id}`); }
          if (a && node.status === 'ready') a.ready = true;
        }
        if (s.assets.some(a => !a.ready)) {
          if (now - s.since > WAIT_LIMIT) throw new ApiError('Buffer still processing media after 2 hours', false);
          return;
        }
      }
      return true;
    }
    return false;
  }

  async bufferStep(post, s, bf, now) {
    const files = post.tt.video ? [post.tt.video] : pickImages(post.tt.media, post.type);
    if (!await this.bufferMedia(post, s, bf, files, now)) return;
    if (s.stage === 'processing') {
      s.stage = 'initiating';
      await this.save();
      const at = Date.parse(post.at);
      const late = at <= now;
      const data = await this.bufferData(`mutation($p: CreatePostInput!) { createPost(input: $p) {
        __typename ... on PostActionSuccess { post { id } } ... on MutationError { message } } }`, { p: {
        channelId: bf.channelId, schedulingType: 'automatic', mode: late ? 'shareNow' : 'customScheduled', ...(late ? {} : { dueAt: post.at }),
        text: post.tt.description, metadata: { tiktok: { title: post.tt.title, isAiGenerated: false } },
        assets: post.tt.video ? [{ video: { id: s.assets[0].id } }] : s.assets.map(a => ({ image: { id: a.id } })),
      } }).catch(error => { if (error.refused) s.stage = 'processing'; throw error; });
      const made = data.createPost;
      if (!made?.post?.id) {
        const message = `Buffer refused the post: ${made?.message || 'no id'}`;
        if (made?.__typename === 'LimitReachedError' || FULL.test(made?.message || '')) { s.stage = 'processing'; throw Object.assign(new ApiError(message), { full: true }); }
        s.stage = 'failed';
        throw new ApiError(message, false);
      }
      Object.assign(s, { stage: 'done', postId: made.post.id });
      delete s.assets; delete s.full;
      await this.log(post.id, 'bf', `scheduled in Buffer for ${post.at} (${made.post.id})`);
    }
  }

  /* ---------- X and YouTube Shorts (videos only, through Buffer) ---------- */

  // Each video network has its own state key (x, yt), so one network can never block or change ig, tt, bf or the other.
  videoTargets() {
    return [
      { key: 'x', name: 'X', lead: X_LEAD, channelId: (this.env.BUFFER_X_CHANNEL_ID || X_CHANNEL).trim(),
        payload: post => ({ text: xText(post.ig.caption) }) },
      { key: 'yt', name: 'YouTube', channelId: (this.env.BUFFER_YT_CHANNEL_ID || YT_CHANNEL).trim(),
        payload: post => ({ text: ytDescription(post.ig.caption), metadata: { youtube: { type: 'short', title: ytTitle(post),
          categoryId: '24', privacy: 'public', madeForKids: false, notifySubscribers: true } } }) },
    ];
  }

  async xPass(posts, bf, now, done) {
    for (const target of this.videoTargets()) await this.videoPass(target, posts, bf, now, done);
  }

  async videoPass(target, posts, bf, now, done) {
    const { key, name, channelId } = target;
    for (const post of posts) {
      // Carousels and image posts stay off X and YouTube. A 'clip' is a video queued by hand: the planner sync drops
      // future 'video' posts that are not in SCHEDULE.csv, so clips need their own type.
      if (!['video', 'clip'].includes(post.type) || !post.ig?.video) continue;
      if (Array.isArray(post.only) && !post.only.includes(key)) continue;
      const at = Date.parse(post.at);
      if (!(at - now <= (target.lead || LEAD))) continue;
      const state = (await this.storage.get(`post:${post.id}`)) || {};
      const before = JSON.stringify(state);
      const s = state[key] || {};
      if (['done', 'failed', 'unknown', 'skipped'].includes(s.stage)) continue;
      if (at <= now) {
        if (!state[key]) continue; // already past when this network was switched on: leave it alone
        if (s.stage === 'initiating') s.stage = 'unknown'; // a create may have reached Buffer: never resend
        else s.stage = 'skipped', s.reason = s.full ? `Buffer ${name} queue full until post time (${s.error})` : `post time passed before ${name} was scheduled${s.error ? ` (${s.error})` : ''}`;
        state[key] = s;
        await this.log(post.id, key, `${name}: ${s.stage}: ${s.reason || 'create may have reached Buffer'}`);
        if (s.stage === 'unknown') await this.alert(`Buffer (${name}) post ${post.id} unclear`, 'A create may have reached Buffer; check the Buffer queue.');
      } else {
        state[key] = s;
        this.save = () => this.storage.put(`post:${post.id}`, state);
        try {
          if (s.stage === 'initiating') throw new ApiError('create may have reached Buffer', false);
          await this.videoStep(target, post, s, { ...bf, channelId }, now);
        } catch (error) {
          if (error.message.startsWith('request budget')) { await this.storage.put(`post:${post.id}`, state); return; }
          if (error.full) { // queue full: wait for a free slot on later ticks without using up the 3 retries
            if (s.error !== error.message) await this.log(post.id, key, `${name}: waiting, Buffer queue full: ${error.message}`);
            Object.assign(s, { full: true, error: error.message });
          } else {
            s.tries = (s.tries || 0) + 1;
            s.error = error.message;
            if (s.stage === 'initiating') s.stage = 'unknown';
            else if (!error.retry || s.tries >= MAX_TRIES) s.stage = 'failed';
            await this.log(post.id, key, `${name}: ${s.stage === 'failed' || s.stage === 'unknown' ? 'FAILED' : 'retrying'}: ${error.message}`);
            if (s.stage === 'failed' || s.stage === 'unknown') await this.alert(`Buffer (${name}) post ${post.id} failed`, error.message);
          }
        }
      }
      // Always write: save() may have stored a mid-step stage that a refusal has since rolled back.
      await this.storage.put(`post:${post.id}`, state);
      if (JSON.stringify(state) !== before && !done.includes(post.id)) done.push(post.id);
    }
  }

  async videoStep(target, post, s, bf, now) {
    if (!await this.bufferMedia(post, s, bf, [post.ig.video], now)) return;
    s.stage = 'initiating';
    await this.save();
    const data = await this.bufferData(`mutation($p: CreatePostInput!) { createPost(input: $p) {
      __typename ... on PostActionSuccess { post { id } } ... on MutationError { message } } }`, { p: {
      channelId: bf.channelId, schedulingType: 'automatic', mode: 'customScheduled', dueAt: post.at,
      ...target.payload(post), assets: [{ video: { id: s.assets[0].id } }],
    } }).catch(error => { if (error.refused) s.stage = 'processing'; throw error; });
    const made = data.createPost;
    if (!made?.post?.id) {
      s.stage = 'processing'; // Buffer answered with a refusal, so nothing was created
      const message = `Buffer refused the ${target.name} post: ${made?.message || 'no id'}`;
      if (made?.__typename === 'LimitReachedError' || FULL.test(made?.message || '')) throw Object.assign(new ApiError(message), { full: true });
      throw new ApiError(message, false);
    }
    Object.assign(s, { stage: 'done', postId: made.post.id });
    delete s.assets; delete s.full;
    await this.log(post.id, target.key, `${target.name}: scheduled in Buffer for ${post.at} (${made.post.id})`);
  }

  /* ---------- reporting ---------- */

  async log(id, platform, message) {
    const log = (await this.storage.get('log')) || [];
    log.unshift({ t: new Date().toISOString(), id, platform, message });
    await this.storage.put('log', log.slice(0, 150));
  }

  async alert(subject, text, onceKey) {
    const env = this.env;
    if (!env.SOCIAL_ALERT_EMAIL || !env.RESEND_API_KEY || !env.EMAIL_FROM) return;
    if (onceKey) {
      const last = await this.storage.get(`alert:${onceKey}`);
      if (last && Date.now() - last < 864e5) return;
      await this.storage.put(`alert:${onceKey}`, Date.now());
    }
    const mail = { id: crypto.randomUUID(), t: Date.now(), subject, text };
    if (!await this.email(mail)) await this.storage.put('mails', [...(await this.storage.get('mails')) || [], mail].slice(-20));
  }

  // True once Resend has accepted the email. The key makes Resend drop a repeat of one that did get through.
  async email({ id, subject, text }) {
    const env = this.env;
    try {
      const response = await fetch('https://api.resend.com/emails', { method: 'POST', signal: AbortSignal.timeout(MAIL_TIME),
        headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, 'content-type': 'application/json', 'idempotency-key': `yapstats-alert/${id}` },
        body: JSON.stringify({ from: env.EMAIL_FROM, to: [env.SOCIAL_ALERT_EMAIL], subject: `Yapstats poster: ${subject}`,
          text: `${text}\n\nStatus: ${env.SITE_ORIGIN}/social/status?key=…` }) });
      return response.ok;
    } catch { return false; }
  }

  // Alert emails that failed wait in `mails`; each run tries the oldest few and stops at the first that fails again.
  async resendAlerts() {
    const saved = await this.storage.get('mails');
    if (!saved) return;
    const waiting = saved.filter(mail => Date.now() - mail.t < MAIL_KEEP);
    for (let i = 0; i < MAIL_RETRIES && waiting.length && await this.email(waiting[0]); i++) waiting.shift();
    if (waiting.length) await this.storage.put('mails', waiting);
    else await this.storage.delete('mails');
  }

  async status(now = Date.now()) {
    const [ig, tt, log] = await Promise.all([this.storage.get('ig'), this.storage.get('tt'), this.storage.get('log')]);
    const posts = await this.storage.list({ prefix: 'post:' });
    const states = {};
    for (const [key, value] of posts) states[key.slice(5)] = value;
    return {
      instagram: ig ? { connected: true, username: ig.username, tokenExpires: new Date(ig.expires).toISOString(),
        ...(ig.broken ? { paused: { since: ig.brokenAt ? new Date(ig.brokenAt).toISOString() : 'unknown', why: ig.brokenWhy || 'token revoked',
          lastCheck: ig.probedAt ? new Date(ig.probedAt).toISOString() : 'none' } } : {}),
        ...(ig.heldUntil > now ? { heldBack: { until: new Date(ig.heldUntil).toISOString(), why: ig.heldWhy } } : {}) } : { connected: false },
      tiktok: tt ? { connected: true, refreshExpires: new Date(tt.refreshExp).toISOString() } : { connected: false },
      buffer: this.env.BUFFER_API_KEY ? { keySet: true, ...((await this.storage.get('bf')) || { channel: 'not found yet' }) } : { keySet: false },
      x: this.env.BUFFER_API_KEY ? { channelId: (this.env.BUFFER_X_CHANNEL_ID || X_CHANNEL).trim() } : { off: 'no Buffer key' },
      youtube: this.env.BUFFER_API_KEY ? { channelId: (this.env.BUFFER_YT_CHANNEL_ID || YT_CHANNEL).trim() } : { off: 'no Buffer key' },
      posts: states, log: (log || []).slice(0, 40),
    };
  }
}

// Which images Buffer gets when a post has more than 10. Slideshows follow the kit's shape (intro, N people, divider,
// N reveal cards, awards, closing): drop the reveal cards, as tools/build_queue.py does for Instagram.
export function pickImages(media, type = '') {
  const n = media.length;
  if (n <= BUFFER_IMAGES) return media;
  if (type.startsWith('slideshow') && (n - 4) % 2 === 0) {
    const people = (n - 4) / 2;
    const keep = [...Array(people + 2).keys(), n - 2, n - 1];
    if (keep.length <= BUFFER_IMAGES) return keep.map(i => media[i]);
  }
  return [...media.slice(0, BUFFER_IMAGES - 1), media[n - 1]];
}

// X post text: the caption without "Posting note" lines, at most 2 hashtags, cut at a word boundary so it fits X's
// 280 weighted characters (links count 23, emoji and other wide characters 2), always ending with yapstats.tech.
const LINK = /\bhttps?:\/\/\S+|\b(?:[a-z0-9-]+\.)+(?:tech|com|co|uk|io|app|net|org|me|ly)\b(?:\/\S*)?/gi;
export function xWeight(text) {
  let n = 0;
  for (const ch of String(text).replace(LINK, 'x'.repeat(X_LINK))) {
    const c = ch.codePointAt(0);
    n += c <= 0x10ff || (c >= 0x2000 && c <= 0x200d) || (c >= 0x2010 && c <= 0x201f) || (c >= 0x2032 && c <= 0x2037) ? 1 : 2;
  }
  return n;
}

export function xText(caption) {
  const lines = String(caption || '').split('\n');
  const note = lines.findIndex(l => /^\s*posting note/i.test(l));
  let body = (note < 0 ? lines : lines.slice(0, note)).join('\n');
  const tags = [...new Set(body.match(/#[\p{L}\p{N}_]+/gu) || [])].slice(0, 2);
  body = body.replace(/#[\p{L}\p{N}_]+/gu, '').replace(/[ \t]+$/gm, '').replace(/[ \t]{2,}/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
  // "link in bio" means nothing on X: the post itself ends with yapstats.tech (14 Dec 2026: a cut left "link in bio…").
  body = body.replace(/[ \t]*·[ \t]*link in bio\b/gi, '').replace(/\blink in bio[ \t]*·?[ \t]*/gi, '').replace(/[ \t]+$/gm, '').trim();
  if (body.endsWith(SITE)) body = body.slice(0, -SITE.length).replace(/[\s·:-]+$/u, '').replace(/\s+(?:at|on|to|via)$/i, '');
  const tail = [...tags, SITE].join(' ');
  if (!body) return tail;
  const room = X_LIMIT - xWeight('\n\n' + tail);
  // Too long: first drop whole trailing paragraphs (the boilerplate line), then cut at a word.
  while (xWeight(body) > room && body.includes('\n\n')) body = body.slice(0, body.lastIndexOf('\n\n')).trim();
  if (xWeight(body) > room) {
    const cuts = [...body.matchAll(/\s+/g)].map(m => m.index).reverse();
    const at = cuts.find(i => xWeight(body.slice(0, i).replace(/[\s,;:·-]+$/u, '') + '…') <= room);
    body = at === undefined ? '' : body.slice(0, at).replace(/[\s,;:·-]+$/u, '') + '…';
    if (!body) return tail;
  }
  return `${body}\n\n${tail}`;
}

// YouTube text: no "<" or ">" (YouTube rejects them) and no posting notes. "link in bio" stays: the link is in the channel's About.
const ytClean = text => String(text || '').replace(/[<>]/g, '');
function cut(text, limit) {
  if (text.length <= limit) return text;
  const at = text.lastIndexOf(' ', limit - 1);
  return (at > limit / 2 ? text.slice(0, at) : text.slice(0, limit - 1)).replace(/[\s,;:·…-]+$/u, '') + '…';
}

export function ytTitle(post) {
  const fallback = 'Who runs your group chat?';
  const line = ytClean(String(post.ig?.caption || '').split('\n')[0] || post.tt?.title || '').replace(/\s+/g, ' ').trim();
  if (!line) return fallback;
  if (line.length <= YT_TITLE) return line;
  // Prefer ending on a whole sentence (an emoji after the full stop stays with it) over cutting mid-sentence.
  const ends = [...line.slice(0, YT_TITLE + 1).matchAll(/[.!?](?:\s*\p{Extended_Pictographic}\uFE0F?)*(?=\s)/gu)].map(m => m.index + m[0].length);
  const end = ends.filter(i => i >= 25 && i <= YT_TITLE).pop();
  return end ? line.slice(0, end) : cut(line, YT_TITLE);
}

export function ytDescription(caption) {
  const lines = ytClean(caption).split('\n');
  const note = lines.findIndex(l => /^\s*posting note/i.test(l));
  let body = (note < 0 ? lines : lines.slice(0, note)).join('\n').replace(/[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n').trim();
  if (!/yapstats\.tech/i.test(body)) body += '\n\nFree at yapstats.tech';
  return cut(body, YT_DESCRIPTION);
}
