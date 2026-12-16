// Anonymous funnel counts for the website: how many browsers reached each step, per day and per kind of browser.
// A request is POST /e/<step>?k=<kind> with no body. Nothing about the chat is ever sent, no cookie or ID is set,
// and no IP address is stored (the rate limit uses it only in passing, like every Cloudflare request).
// Read the totals at GET /e/stats?key=<key>. The key is the STATS_KEY secret, or any key whose SHA-256 (hex) is the
// STATS_KEY_SHA256 var in wrangler.jsonc, so a reader can be added without a dashboard secret. With neither, the page
// does not exist. "restore" counts a recap reopened after the buyer came back from checkout, paid or not.
//
// Referrals (website only) live in a second FunnelCounter object, "referrals". Every device makes a random link id
// (12 lowercase letters and digits) and shares https://yapstats.tech/?r=<id>. A visitor who arrived on such a link and
// then made a recap from their own chat sends POST /e/ref with the body {"r":"<id>"}, once per device. That is all:
// no chat, no names, no stats, nothing about the sender. The page never sends its own id (no self-referrals).
// GET /e/ref?r=<id> returns {"count":n} so the link's owner sees how many friends made a recap. Rewards are badges only.

export const STEPS = ['view', 'guide', 'sample', 'file', 'recap', 'error', 'offer', 'buy', 'checkout', 'restore', 'paid', 'share'];
export const KINDS = ['ios', 'android', 'desktop', 'tiktok', 'instagram', 'facebook', 'other'];
const steps = new Set(STEPS), kinds = new Set(KINDS);
const noStore = { 'cache-control': 'private, no-store', 'x-robots-tag': 'noindex, nofollow' };
export const REF_ID = /^[a-z0-9]{12}$/;

function counter(env) {
  return env.FUNNEL.get(env.FUNNEL.idFromName('funnel'));
}

const sha256 = value => crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
async function sameKey(given, expected) {
  const [a, b] = await Promise.all([given, expected].map(sha256));
  return crypto.subtle.timingSafeEqual ? crypto.subtle.timingSafeEqual(a, b)
    : new Uint8Array(a).every((byte, i) => byte === new Uint8Array(b)[i]);
}
async function statsAllowed(key, env) {
  if (!key) return false;
  if (env.STATS_KEY && await sameKey(key, env.STATS_KEY)) return true;
  if (!/^[0-9a-f]{64}$/.test(env.STATS_KEY_SHA256 || '')) return false;
  const hex = [...new Uint8Array(await sha256(key))].map(byte => byte.toString(16).padStart(2, '0')).join('');
  return hex === env.STATS_KEY_SHA256; // the hash is public; only the key behind it opens the page
}

async function referralFetch(request, env, url) {
  const ledger = env.FUNNEL.get(env.FUNNEL.idFromName('referrals'));
  if (request.method === 'GET') {
    const r = url.searchParams.get('r') || '';
    if (!REF_ID.test(r)) return new Response(null, { status: 400, headers: noStore });
    const count = await ledger.fetch(`https://funnel.internal/ref?r=${r}`);
    return new Response(count.body, { headers: { ...noStore, 'content-type': 'application/json; charset=utf-8' } });
  }
  if (request.method !== 'POST' || request.headers.get('origin') !== env.SITE_ORIGIN) return new Response(null, { status: 403, headers: noStore });
  let body = null;
  try {
    const text = await request.text();
    if (text.length <= 64) body = JSON.parse(text);
  } catch { /* not JSON: refused below */ }
  // Exactly {"r":"<id>"}: any other field is refused, so nothing else can ever be sent along with it.
  if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).join() !== 'r' || !REF_ID.test(body.r)) {
    return new Response(null, { status: 400, headers: noStore });
  }
  if (env.EVENT_LIMIT) {
    const { success } = await env.EVENT_LIMIT.limit({ key: request.headers.get('cf-connecting-ip') || 'unknown' });
    if (!success) return new Response(null, { status: 204, headers: noStore });
  }
  await ledger.fetch(`https://funnel.internal/ref?r=${body.r}`, { method: 'POST' });
  return new Response(null, { status: 204, headers: noStore });
}

export async function funnelFetch(request, env) {
  const url = new URL(request.url);
  const step = url.pathname.slice('/e/'.length);
  if (step === 'ref') return referralFetch(request, env, url);
  if (request.method === 'GET' && step === 'stats') {
    const key = url.searchParams.get('key') || '';
    if (!(await statsAllowed(key, env))) return new Response('Not found', { status: 404, headers: noStore });
    const days = Math.min(Math.max(Number(url.searchParams.get('days')) || 30, 1), 365);
    const stats = await counter(env).fetch(`https://funnel.internal/stats?days=${days}`);
    return new Response(stats.body, { headers: { ...noStore, 'content-type': 'application/json; charset=utf-8' } });
  }
  if (request.method !== 'POST' || request.headers.get('origin') !== env.SITE_ORIGIN) return new Response(null, { status: 403, headers: noStore });
  const kind = url.searchParams.get('k');
  if (!steps.has(step) || !kinds.has(kind)) return new Response(null, { status: 400, headers: noStore });
  if (env.EVENT_LIMIT) {
    const { success } = await env.EVENT_LIMIT.limit({ key: request.headers.get('cf-connecting-ip') || 'unknown' });
    if (!success) return new Response(null, { status: 204, headers: noStore }); // drop floods quietly
  }
  await counter(env).fetch(`https://funnel.internal/add?step=${step}&kind=${kind}`, { method: 'POST' });
  return new Response(null, { status: 204, headers: noStore });
}

export class FunnelCounter {
  constructor(ctx) {
    this.storage = ctx.storage;
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === '/add') {
      const key = `${new Date().toISOString().slice(0, 10)}|${url.searchParams.get('step')}|${url.searchParams.get('kind')}`;
      await this.storage.put(key, ((await this.storage.get(key)) || 0) + 1); // storage calls hold the input gate, so this cannot interleave
      return new Response(null, { status: 204 });
    }
    if (url.pathname === '/ref') { // the "referrals" object only: one count per link id
      const key = `ref|${url.searchParams.get('r')}`;
      if (request.method === 'POST') await this.storage.put(key, ((await this.storage.get(key)) || 0) + 1);
      return Response.json({ count: (await this.storage.get(key)) || 0 });
    }
    if (url.pathname === '/stats') {
      const days = Number(url.searchParams.get('days')) || 30;
      const from = new Date(Date.now() - (days - 1) * 864e5).toISOString().slice(0, 10);
      const rows = await this.storage.list({ start: from });
      const total = Object.fromEntries(STEPS.map(step => [step, 0]));
      const byKind = {}, byDay = {};
      for (const [key, n] of rows) {
        const [day, step, kind] = key.split('|');
        if (!(step in total)) continue;
        total[step] += n;
        ((byKind[kind] ??= Object.fromEntries(STEPS.map(s => [s, 0]))))[step] += n;
        ((byDay[day] ??= {}))[step] = (byDay[day][step] || 0) + n;
      }
      return Response.json({ from, days, total, byKind, byDay,
        note: 'Counts once per page load per step. view = the page ran its script (bots that skip scripts are not counted).' });
    }
    return new Response(null, { status: 404 });
  }
}
