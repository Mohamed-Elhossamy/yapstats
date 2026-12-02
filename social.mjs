// Social poster: every 5 minutes the cron reads the queue from the social-queue branch on GitHub,
// publishes due posts to Instagram (Instagram API with Instagram Login) and sends them to the
// TikTok inbox as drafts (Content Posting API, MEDIA_UPLOAD). State lives in one Durable Object.
//
// Public routes: /s/media/<id>/<file>.jpg serves queue images from yapstats.tech, because Instagram and
// TikTok fetch media by URL and TikTok only pulls from a verified URL prefix.
// Admin routes need ?key=<SOCIAL_KEY>: /social/status, /social/run, /social/instagram/login, /social/tiktok/login.

export const RAW = 'https://raw.githubusercontent.com/Mohamed-Elhossamy/yapstats/social-queue/';
const IG_API = 'https://graph.instagram.com/v26.0';
const TT_API = 'https://open.tiktokapis.com/v2';
const MEDIA = /^media\/\d{4}-\d\d-\d\d-\d{4}\/(?:ig|tt)-\d\d\.jpg$/;
const GRACE = 3 * 36e5;          // a post more than 3 hours late is skipped, not dumped late
const MAX_TRIES = 3;
const WAIT_LIMIT = 2 * 36e5;     // give up on a container/draft still processing after 2 hours
const BUDGET = 40;               // outbound requests per run (Workers free plan allows 50)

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
    const upstream = await fetch(RAW + path, { cf: { cacheTtl: 300 } });
    if (!upstream.ok) return new Response('Not found', { status: 404 });
    return new Response(request.method === 'HEAD' ? null : upstream.body, {
      headers: { 'content-type': 'image/jpeg', 'cache-control': 'public, max-age=3600',
        ...(upstream.headers.get('content-length') ? { 'content-length': upstream.headers.get('content-length') } : {}) },
    });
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
    if (provider === 'ig' && !(env.IG_APP_ID && env.IG_APP_SECRET)) return html('Instagram not set up', 'IG_APP_ID and IG_APP_SECRET are missing.', 400);
    if (provider === 'tt' && !(env.TIKTOK_CLIENT_KEY && env.TIKTOK_CLIENT_SECRET)) return html('TikTok not set up', 'TIKTOK_CLIENT_KEY and TIKTOK_CLIENT_SECRET are missing.', 400);
    const state = crypto.randomUUID();
    await this.storage.put(`oauth:${state}`, { provider, exp: Date.now() + 15 * 60_000 });
    const target = provider === 'ig'
      ? 'https://www.instagram.com/oauth/authorize?' + new URLSearchParams({ client_id: env.IG_APP_ID, redirect_uri: this.redirect('ig'),
        response_type: 'code', scope: 'instagram_business_basic,instagram_business_content_publish', state })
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
      const short = await this.form('https://api.instagram.com/oauth/access_token', { client_id: this.env.IG_APP_ID,
        client_secret: this.env.IG_APP_SECRET, grant_type: 'authorization_code', redirect_uri: this.redirect('ig'), code });
      const first = short.data?.[0] || short;
      if (!first.access_token) throw new Error(`Instagram token exchange failed: ${JSON.stringify(short).slice(0, 300)}`);
      const long = await this.get('https://graph.instagram.com/access_token?' + new URLSearchParams({ grant_type: 'ig_exchange_token',
        client_secret: this.env.IG_APP_SECRET, access_token: first.access_token }));
      if (!long.access_token) throw new Error(`Instagram long-lived token failed: ${JSON.stringify(long).slice(0, 300)}`);
      const me = await this.get(`${IG_API}/me?` + new URLSearchParams({ fields: 'user_id,username', access_token: long.access_token }));
      if (!me.user_id) throw new Error(`Instagram profile lookup failed: ${JSON.stringify(me).slice(0, 300)}`);
      await this.storage.put('ig', { token: long.access_token, userId: String(me.user_id), username: me.username,
        refreshedAt: Date.now(), expires: Date.now() + (long.expires_in || 5_184_000) * 1000 });
      await this.log('-', 'instagram', `connected @${me.username}`);
      return html('Instagram connected', `Posting as @${escape(me.username)}.`);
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

  spend() {
    if (this.budget !== undefined && --this.budget < 0) throw new ApiError('request budget used up for this run');
  }

  async request(url, init) {
    this.spend();
    let response;
    try { response = await fetch(url, init); } catch (error) { throw new ApiError(`network: ${error.message}`); }
    const text = await response.text();
    let body;
    try { body = JSON.parse(text); } catch { body = { raw: text.slice(0, 300) }; }
    body._status = response.status;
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
    await this.storage.put('lock', now + 4 * 60_000);
    this.budget = BUDGET;
    try {
      const queue = await this.get(`${RAW}queue.json?t=${Math.floor(now / 60_000)}`);
      if (!Array.isArray(queue.posts)) throw new Error(`queue unreadable (${queue._status})`);
      const ig = await this.instagramAccount(now);
      const tt = await this.tiktokAccount(now);
      const done = [];
      for (const post of queue.posts) {
        const at = Date.parse(post.at);
        if (!(at <= now)) continue;
        const state = (await this.storage.get(`post:${post.id}`)) || {};
        const before = JSON.stringify(state);
        this.save = () => this.storage.put(`post:${post.id}`, state); // steps save before any call that can't be repeated
        for (const [key, account, step] of [['ig', ig, this.instagramStep], ['tt', tt, this.tiktokStep]]) {
          const s = state[key] ||= {};
          if (['done', 'failed', 'missed', 'unknown'].includes(s.stage)) continue;
          if (!s.stage && now - at > GRACE) { s.stage = 'missed'; await this.log(post.id, key, 'missed: more than 3 hours late'); continue; }
          if (!account) continue;
          try {
            await step.call(this, post, s, account, now);
          } catch (error) {
            if (error.message.startsWith('request budget')) { await this.storage.put(`post:${post.id}`, state); return { stopped: 'budget', done }; }
            s.tries = (s.tries || 0) + 1;
            s.error = error.message;
            // A draft request that may or may not have reached TikTok is never resent: a duplicate is worse than a gap.
            if (s.stage === 'initiating') s.stage = 'unknown';
            else if (!error.retry || s.tries >= MAX_TRIES) s.stage = s.stage === 'publishing' ? 'unknown' : 'failed';
            await this.log(post.id, key, `${s.stage === 'failed' || s.stage === 'unknown' ? 'FAILED' : 'retrying'}: ${error.message}`);
            if (s.stage === 'failed' || s.stage === 'unknown') await this.alert(`${key === 'ig' ? 'Instagram' : 'TikTok'} post ${post.id} failed`, error.message);
          }
        }
        if (JSON.stringify(state) !== before) {
          await this.storage.put(`post:${post.id}`, state);
          done.push(post.id);
        }
      }
      return { ok: true, touched: done, budgetLeft: this.budget };
    } finally {
      await this.storage.delete('lock');
      this.budget = undefined;
    }
  }

  async instagramAccount(now) {
    const ig = await this.storage.get('ig');
    if (!ig) return null;
    if (now - ig.refreshedAt > 7 * 864e5) { // long-lived tokens last 60 days; refresh weekly
      const fresh = await this.get('https://graph.instagram.com/refresh_access_token?' + new URLSearchParams({ grant_type: 'ig_refresh_token', access_token: ig.token }));
      if (fresh.access_token) {
        Object.assign(ig, { token: fresh.access_token, refreshedAt: now, expires: now + (fresh.expires_in || 5_184_000) * 1000 });
        await this.storage.put('ig', ig);
        await this.log('-', 'instagram', 'token refreshed');
      } else {
        await this.log('-', 'instagram', `token refresh failed: ${JSON.stringify(fresh).slice(0, 200)}`);
        if (ig.expires - now < 5 * 864e5) await this.alert('Instagram needs reconnecting', 'Open /social/instagram/login?key=… to reconnect.', 'ig-refresh');
      }
    }
    return ig.expires > now ? ig : null;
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

  mediaUrl(path) { return `${this.env.SITE_ORIGIN}/s/${path}`; }

  // Instagram: create containers, wait for FINISHED, publish once.
  async instagramStep(post, s, ig, now) {
    const base = `${IG_API}/${ig.userId}`;
    const check = body => { if (body.error || body._status >= 400) throw new ApiError(body.error?.message || `HTTP ${body._status}`, body._status >= 500 || body.error?.is_transient); return body; };
    if (!s.stage || s.stage === 'children') {
      const media = post.ig.media;
      if (media.length === 1) {
        const body = check(await this.form(`${base}/media`, { image_url: this.mediaUrl(media[0]), caption: post.ig.caption,
          ...(post.ai ? { is_ai_generated: 'true' } : {}), access_token: ig.token }));
        Object.assign(s, { stage: 'wait', container: body.id, since: now });
      } else {
        s.stage = 'children';
        s.children ||= [];
        for (let i = s.children.length; i < media.length; i++) {
          const body = check(await this.form(`${base}/media`, { image_url: this.mediaUrl(media[i]), is_carousel_item: 'true', access_token: ig.token }));
          s.children.push(body.id);
          await this.save();
        }
        const body = check(await this.form(`${base}/media`, { media_type: 'CAROUSEL', children: s.children.join(','), caption: post.ig.caption,
          ...(post.ai ? { is_ai_generated: 'true' } : {}), access_token: ig.token }));
        Object.assign(s, { stage: 'wait', container: body.id, since: now });
      }
      await this.save(); // keep the container id even if a later step stops the run
    }
    if (s.stage === 'wait' || s.stage === 'publishing') {
      const status = check(await this.get(`${IG_API}/${s.container}?` + new URLSearchParams({ fields: 'status_code', access_token: ig.token })));
      if (status.status_code === 'PUBLISHED') { s.stage = 'done'; await this.log(post.id, 'ig', 'published'); return; }
      if (status.status_code === 'ERROR' || status.status_code === 'EXPIRED') throw new ApiError(`container ${status.status_code}`, false);
      if (status.status_code !== 'FINISHED') {
        if (now - s.since > WAIT_LIMIT) throw new ApiError(`container still ${status.status_code} after 2 hours`, false);
        return;
      }
      s.stage = 'publishing';
      await this.save();
      const published = check(await this.form(`${base}/media_publish`, { creation_id: s.container, access_token: ig.token }));
      Object.assign(s, { stage: 'done', mediaId: published.id });
      await this.log(post.id, 'ig', `published ${published.id}`);
    }
  }

  // TikTok: send the photos to the inbox as a draft, then confirm TikTok received them.
  async tiktokStep(post, s, tt, now) {
    if (!s.stage) {
      s.stage = 'initiating';
      await this.save();
      const body = await this.tiktok('/post/publish/content/init/', {
        media_type: 'PHOTO', post_mode: 'MEDIA_UPLOAD', ...(post.ai ? { is_aigc: true } : {}),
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
    try {
      await fetch('https://api.resend.com/emails', { method: 'POST',
        headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, 'content-type': 'application/json' },
        body: JSON.stringify({ from: env.EMAIL_FROM, to: [env.SOCIAL_ALERT_EMAIL], subject: `Yapstats poster: ${subject}`,
          text: `${text}\n\nStatus: ${env.SITE_ORIGIN}/social/status?key=…` }) });
    } catch { /* alerts are best effort */ }
  }

  async status() {
    const [ig, tt, log] = await Promise.all([this.storage.get('ig'), this.storage.get('tt'), this.storage.get('log')]);
    const posts = await this.storage.list({ prefix: 'post:' });
    const states = {};
    for (const [key, value] of posts) states[key.slice(5)] = value;
    return {
      instagram: ig ? { connected: true, username: ig.username, tokenExpires: new Date(ig.expires).toISOString() } : { connected: false },
      tiktok: tt ? { connected: true, refreshExpires: new Date(tt.refreshExp).toISOString() } : { connected: false },
      posts: states, log: (log || []).slice(0, 40),
    };
  }
}
