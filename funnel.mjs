// Anonymous funnel counts for the website: how many browsers reached each step, per day and per kind of browser.
// A request is POST /e/<step>?k=<kind> with no body. Nothing about the chat is ever sent, no cookie or ID is set,
// and no IP address is stored (the rate limit uses it only in passing, like every Cloudflare request).
// Read the totals at GET /e/stats?key=<STATS_KEY> once the STATS_KEY secret is set; without it that page does not exist.

export const STEPS = ['view', 'guide', 'sample', 'file', 'recap', 'error', 'offer', 'buy', 'checkout', 'paid', 'share'];
export const KINDS = ['ios', 'android', 'desktop', 'tiktok', 'instagram', 'facebook', 'other'];
const steps = new Set(STEPS), kinds = new Set(KINDS);
const noStore = { 'cache-control': 'private, no-store', 'x-robots-tag': 'noindex, nofollow' };

function counter(env) {
  return env.FUNNEL.get(env.FUNNEL.idFromName('funnel'));
}

async function sameKey(given, expected) {
  const encoder = new TextEncoder();
  const [a, b] = await Promise.all([given, expected].map(value => crypto.subtle.digest('SHA-256', encoder.encode(value))));
  return crypto.subtle.timingSafeEqual ? crypto.subtle.timingSafeEqual(a, b)
    : new Uint8Array(a).every((byte, i) => byte === new Uint8Array(b)[i]);
}

export async function funnelFetch(request, env) {
  const url = new URL(request.url);
  const step = url.pathname.slice('/e/'.length);
  if (request.method === 'GET' && step === 'stats') {
    const key = url.searchParams.get('key') || '';
    if (!env.STATS_KEY || !key || !(await sameKey(key, env.STATS_KEY))) return new Response('Not found', { status: 404, headers: noStore });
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
