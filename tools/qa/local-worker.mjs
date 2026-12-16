// Run worker.mjs in Node for end-to-end checks, with in-memory Durable Objects and public/ as the static assets.
// Used by tools/qa/licence-e2e.mjs. Not part of the deployed site.
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import worker, { RecapDelivery } from '../../worker.mjs';
import { FunnelCounter } from '../../funnel.mjs';
import { LicenceLedger } from '../../licence.mjs';

const root = new URL('../../public/', import.meta.url);
const types = { '.html': 'text/html; charset=UTF-8', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png',
  '.svg': 'image/svg+xml', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.ico': 'image/x-icon',
  '.txt': 'text/plain', '.xml': 'application/xml', '.woff2': 'font/woff2' };

// Swap constants in the page (e.g. the licence public key) and recompute the CSP hash so the edited script still runs.
export function rewritePage(page, constants) {
  for (const [name, value] of Object.entries(constants)) {
    const pattern = new RegExp(`const ${name} = '[^']*';`);
    if (!pattern.test(page)) throw new Error(`No constant ${name} in the page`);
    page = page.replace(pattern, `const ${name} = '${value}';`);
  }
  const script = page.match(/<script>([\s\S]*?)<\/script>/)[1];
  return page.replace(/script-src 'sha256-[^']+'/, `script-src 'sha256-${createHash('sha256').update(script).digest('base64')}'`);
}

function namespace(Class, env) {
  const objects = new Map();
  return {
    objects,
    idFromName: name => name,
    get(id) {
      if (!objects.has(id)) {
        const values = new Map();
        let timer = null;
        const storage = {
          async get(key) { return structuredClone(values.get(key)); },
          async put(key, value) {
            for (const [k, v] of typeof key === 'object' ? Object.entries(key) : [[key, value]]) values.set(k, structuredClone(v));
          },
          async delete(key) { values.delete(key); },
          async list({ start = '' } = {}) {
            return new Map([...values].filter(([k]) => k >= start).sort(([a], [b]) => (a < b ? -1 : 1)));
          },
          async setAlarm(time) {
            clearTimeout(timer);
            timer = setTimeout(() => object.alarm?.().catch(error => console.error('alarm', error.message)), Math.max(0, time - Date.now()));
            timer.unref();
          },
          async deleteAlarm() { clearTimeout(timer); },
          async deleteAll() { values.clear(); },
        };
        const object = new Class({ storage }, env);
        objects.set(id, object);
      }
      const object = objects.get(id);
      return { fetch: (input, init) => object.fetch(new Request(input, init)) };
    },
  };
}

export async function startLocalWorker({ port = 8788, vars = {}, constants = {}, intercept } = {}) {
  const origin = `http://127.0.0.1:${port}`;
  const allow = { limit: async () => ({ success: true }) };
  const env = { SITE_ORIGIN: origin, RECAP_UPLOAD_LIMIT: allow, EVENT_LIMIT: allow, LICENCE_LIMIT: allow, ...vars };
  env.DELIVERIES = namespace(RecapDelivery, env);
  env.LICENCES = namespace(LicenceLedger, env);
  env.FUNNEL = namespace(FunnelCounter, env);
  env.ASSETS = {
    async fetch(request) {
      let path = new URL(request.url).pathname;
      if (path.endsWith('/')) path += 'index.html';
      try {
        let body = await readFile(new URL('.' + path, root));
        if (path === '/index.html') body = rewritePage(body.toString('utf8'), constants);
        return new Response(body, { headers: { 'content-type': types[extname(path)] || 'application/octet-stream' } });
      } catch (error) {
        if (error.code === 'ENOENT' || error.code === 'EISDIR') return new Response('Not found', { status: 404 });
        throw error;
      }
    },
  };
  const server = createServer(async (req, res) => {
    try {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = chunks.length ? Buffer.concat(chunks) : undefined;
      const request = new Request(origin + req.url, { method: req.method, headers: req.headers, body: ['GET', 'HEAD'].includes(req.method) ? undefined : body });
      const response = (intercept && await intercept(request)) || await worker.fetch(request, env, { waitUntil() {} });
      res.writeHead(response.status, Object.fromEntries(response.headers));
      res.end(Buffer.from(await response.arrayBuffer()));
    } catch (error) {
      console.error('local worker', error);
      res.writeHead(500).end('error');
    }
  });
  await new Promise(resolve => server.listen(port, '127.0.0.1', resolve));
  return { origin, env, close: () => new Promise(resolve => server.close(resolve)) };
}

// `node tools/qa/local-worker.mjs`: serve the site on :8788 for the QA scripts, with a throwaway licence key pair.
// GET /__test/licence?device=<uuid> returns a licence signed with that throwaway key. It exists only in this local server.
if (import.meta.url === `file://${process.argv[1]}`) {
  const { generateKeyPairSync } = await import('node:crypto');
  const { signLicence } = await import('../../licence.mjs');
  const pair = generateKeyPairSync('ed25519');
  const key = pair.privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64');
  const server = await startLocalWorker({
    port: Number(process.env.QA_PORT) || 8788,
    constants: { LICENCE_PUBLIC_KEY: pair.publicKey.export({ format: 'jwk' }).x },
    vars: { LICENCE_PRIVATE_KEY: key },
    async intercept(request) {
      const url = new URL(request.url);
      if (url.pathname !== '/__test/licence') return null;
      const device = url.searchParams.get('device') || '';
      return new Response(await signLicence({ LICENCE_PRIVATE_KEY: key }, { v: 1, c: 'qa', d: device, p: 'qa', t: Date.now() }));
    },
  });
  console.log(`Serving ${server.origin} (test licences at /__test/licence?device=<id>)`);
}
