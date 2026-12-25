'use strict';
/**
 * Tests unitaires & sécurité pour worker/index.js (Cloudflare Worker proxy).
 * Vérifie :
 *  - 403 sans Origin (et sans clé proxy)
 *  - 403 avec Origin non autorisée
 *  - 204 preflight OPTIONS avec CORS reflété
 *  - 404/405 allowlist stricte chemins & méthodes
 *  - 413 corps > 2 Mo en flux chunked (sans Content-Length)
 *  - 200 accès serveur-à-serveur via x-athena-proxy-key, suppression query & Origin, injection secret
 *  - 429 rate-limit par IP après 30 requêtes/min
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

function chargerWorker(fetchMock) {
  const src = fs.readFileSync(path.join(__dirname, '..', 'worker', 'index.js'), 'utf8');
  const modSrc = src.replace(/export\s+default\s+\{/, 'module.exports = {');
  const mod = { exports: {} };
  const sandbox = {
    module: mod,
    exports: mod.exports,
    fetch: fetchMock,
    Request,
    Response,
    Headers,
    URL,
    AbortSignal,
    Uint8Array,
    ReadableStream,
    console: { error: () => {}, log: () => {}, warn: () => {} },
  };
  vm.runInNewContext(modSrc, sandbox, { filename: 'worker/index.js' });
  return mod.exports;
}

async function run() {
  const appelsAmont = [];
  const worker = chargerWorker(async (url, init) => {
    appelsAmont.push({ url, init });
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  });
  const env = { NVIDIA_KEY: 'nvapi-secret-test', PROXY_KEY: 'proxy-secret-test' };

  // 1. 403 sans Origin ni clé
  const r1 = await worker.fetch(new Request('https://w.example/nvidia/v1/models'), env);
  assert.strictEqual(r1.status, 403, 'sans Origin doit renvoyer 403');

  // 2. 403 Origin étrangère
  const r2 = await worker.fetch(new Request('https://w.example/nvidia/v1/models', {
    headers: { Origin: 'https://evil.example' },
  }), env);
  assert.strictEqual(r2.status, 403, 'Origin non autorisée doit renvoyer 403');

  // 3. 204 OPTIONS preflight CORS reflété
  const r3 = await worker.fetch(new Request('https://w.example/nvidia/v1/chat/completions', {
    method: 'OPTIONS',
    headers: { Origin: 'https://athena-cyber1.github.io' },
  }), env);
  assert.strictEqual(r3.status, 204);
  assert.strictEqual(r3.headers.get('Access-Control-Allow-Origin'), 'https://athena-cyber1.github.io');
  assert.ok((r3.headers.get('Access-Control-Allow-Headers') || '').includes('x-athena-proxy-key'));

  // 4. 404 chemin inconnu & 405 méthode interdite
  const r404 = await worker.fetch(new Request('https://w.example/admin', {
    headers: { Origin: 'https://athena-cyber1.github.io', 'cf-connecting-ip': '10.0.0.1' },
  }), env);
  assert.strictEqual(r404.status, 404);
  const r405 = await worker.fetch(new Request('https://w.example/nvidia/v1/models', {
    method: 'POST',
    headers: { Origin: 'https://athena-cyber1.github.io', 'cf-connecting-ip': '10.0.0.1' },
  }), env);
  assert.strictEqual(r405.status, 405);

  // 5. 413 corps > 2 Mo sur flux sans Content-Length (anti-bypass chunked)
  const grosChunk = new Uint8Array(1024 * 1024 + 512 * 1024); // 1.5 Mo × 2 = 3 Mo
  const stream3Mo = new ReadableStream({
    start(ctrl) {
      ctrl.enqueue(grosChunk);
      ctrl.enqueue(grosChunk);
      ctrl.close();
    },
  });
  const r413 = await worker.fetch(new Request('https://w.example/nvidia/v1/chat/completions', {
    method: 'POST',
    headers: {
      Origin: 'https://athena-cyber1.github.io',
      'Content-Type': 'application/json',
      'cf-connecting-ip': '10.0.0.2',
    },
    body: stream3Mo,
    duplex: 'half',
  }), env);
  assert.strictEqual(r413.status, 413, 'flux chunked > 2 Mo doit renvoyer 413');

  // 6. 200 via x-athena-proxy-key : query supprimée, Origin absent, secret injecté
  const rOk = await worker.fetch(new Request('https://w.example/nvidia/v1/chat/completions?foo=bar', {
    method: 'POST',
    headers: {
      'x-athena-proxy-key': 'proxy-secret-test',
      'Content-Type': 'application/json',
      'cf-connecting-ip': '10.0.0.3',
    },
    body: JSON.stringify({ model: 'm', messages: [{ role: 'user', content: 'hi' }] }),
  }), env);
  assert.strictEqual(rOk.status, 200);
  assert.strictEqual(appelsAmont.length, 1);
  assert.strictEqual(appelsAmont[0].url, 'https://integrate.api.nvidia.com/v1/chat/completions', 'query brute ne doit pas être relayée');
  assert.strictEqual(appelsAmont[0].init.headers.get('Authorization'), 'Bearer nvapi-secret-test');
  assert.strictEqual(appelsAmont[0].init.headers.get('Origin'), null);

  // 7. 429 rate-limit après 30 requêtes/min depuis la même IP
  let statut429 = 0;
  for (let i = 0; i < 32; i++) {
    const r = await worker.fetch(new Request('https://w.example/nvidia/v1/models', {
      headers: { Origin: 'https://athena-cyber1.github.io', 'cf-connecting-ip': '10.0.0.99' },
    }), env);
    if (r.status === 429) { statut429 = 429; break; }
  }
  assert.strictEqual(statut429, 429, 'rate-limit IP doit déclencher 429 au-delà de 30 req/min');

  console.log('  OK  worker/index.js (Origin, CORS, allowlist, 413 chunked, proxy-key, 429 rate-limit)');
  console.log('RESULTAT worker-proxy : OK');
}

run().catch((e) => {
  console.error('ECHEC :', e);
  process.exit(1);
});
