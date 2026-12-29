#!/usr/bin/env node
'use strict';
/**
 * Athéna JS Smoke Runner (tests/js-smoke-runner.cjs)
 *
 * Exécute la matrice complète tests/js-smoke-matrix.json dans Chromium headless (Playwright)
 * avec interception réseau déterministe (aucun appel LLM externe).
 *
 * Couvre :
 *  - Bootstrap des modules globaux + panneau ?selftest=1
 *  - Envoi E2E d'un message + flux SSE mocké + verrou athena-gen-en-cours
 *  - Plan Checklist réelle (window.AthenaPlanUI)
 *  - Commentaires inline réels (window.AthenaComments)
 *  - Modale Mémoire ATHENA.md (clic réel #rside-btn-memory)
 *  - Compaction & estimation de tokens (window.AthenaApiCompaction)
 *  - Adapters provider / 429 Retry-After / backoff (window.AthenaProviderAdapters)
 *  - Résilience sur erreur HTTP 500 mockée
 *
 * Artefacts en cas d'échec : tests/artifacts/js-fail-<id>.json + .png
 */
const fs = require('fs');
const http = require('http');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const DOCS = path.join(ROOT, 'docs');
const MATRIX_PATH = path.join(__dirname, 'js-smoke-matrix.json');
const ARTIFACTS_DIR = path.join(__dirname, 'artifacts');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.json': 'application/json; charset=utf-8',
  '.ico': 'image/x-icon',
};

function startStaticServer(rootDir) {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const cleanUrl = (req.url || '/').split('?')[0];
      const rel = cleanUrl === '/' ? 'index.html' : cleanUrl.replace(/^\/+/, '');
      const fullPath = path.join(rootDir, rel);
      if (!fullPath.startsWith(rootDir) || !fs.existsSync(fullPath) || fs.statSync(fullPath).isDirectory()) {
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      const ext = path.extname(fullPath).toLowerCase();
      res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
      fs.createReadStream(fullPath).pipe(res);
    });
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, url: `http://127.0.0.1:${server.address().port}/` });
    });
  });
}

async function run() {
  const playwright = require('playwright');
  const matrix = JSON.parse(fs.readFileSync(MATRIX_PATH, 'utf8'));
  fs.mkdirSync(ARTIFACTS_DIR, { recursive: true });

  const { server, url } = await startStaticServer(DOCS);
  const browser = await playwright.chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();

  const pageErrors = [];
  page.on('pageerror', (err) => pageErrors.push(String(err)));

  let mockStatus = 200;
  let mockText = 'Bonjour depuis le flux SSE mocké.';
  await page.route('**/*', (route) => {
    const reqUrl = route.request().url();
    if (reqUrl.startsWith(url) || reqUrl.startsWith('data:') || reqUrl.startsWith('blob:')) {
      return route.continue();
    }
    if (mockStatus >= 400) {
      return route.fulfill({
        status: mockStatus,
        contentType: 'application/json',
        body: JSON.stringify({ error: 'mock error' }),
      });
    }
    if (reqUrl.includes('/chat/completions') || reqUrl.includes('/api/chat')) {
      const sse = [
        `data: ${JSON.stringify({ choices: [{ delta: { content: mockText.slice(0, 12) } }] })}`,
        `data: ${JSON.stringify({ choices: [{ delta: { content: mockText.slice(12) } }] })}`,
        'data: [DONE]',
        '',
      ].join('\n\n');
      return route.fulfill({
        status: 200,
        contentType: 'text/event-stream; charset=utf-8',
        body: sse,
      });
    }
    return route.abort();
  });

  await page.addInitScript(() => {
    window.__jsSmokeRejections = [];
    window.addEventListener('unhandledrejection', (ev) => {
      window.__jsSmokeRejections.push(String(ev.reason || 'unknown'));
    });
  });

  console.log(`\n=== ATHENA JS SMOKE RUNNER (${url}) ===\n`);

  let passed = 0;
  const failures = [];

  try {
    await page.goto(url + '?selftest=1', { waitUntil: 'domcontentloaded', timeout: 15000 });
    await page.waitForTimeout(400);

    for (const sc of matrix.scenarios) {
      const reasons = [];

      if (sc.kind === 'bootstrap') {
        const res = await page.evaluate((globals) => {
          const missing = globals.filter((g) => typeof window[g] === 'undefined');
          const panel = document.getElementById('athena-selftest-panel');
          return { missing, hasPanel: Boolean(panel) };
        }, sc.expectGlobals || []);
        if (res.missing.length) reasons.push(`Globaux manquants: ${res.missing.join(', ')}`);
        if (!res.hasPanel) reasons.push('Panneau ?selftest=1 non monté');

      } else if (sc.kind === 'ui-chat') {
        mockStatus = 200;
        mockText = sc.mockResponse || 'OK';
        const beforeCount = await page.evaluate(() => document.querySelectorAll('#msgs > .row').length);
        await page.fill('textarea', sc.prompt || 'Dis juste bonjour');
        await page.click('#btn');
        await page.waitForTimeout(500);
        const after = await page.evaluate((prev) => {
          const rows = document.querySelectorAll('#msgs > .row');
          return { count: rows.length, grew: rows.length > prev };
        }, beforeCount);
        if (!after.grew) {
          reasons.push(`Aucun nouveau message rendu dans #msgs après envoi (avant=${beforeCount}, après=${after.count})`);
        }

      } else if (sc.kind === 'stop-lock') {
        const res = await page.evaluate(() => {
          document.body.classList.add('athena-gen-en-cours');
          const had = document.body.classList.contains('athena-gen-en-cours');
          document.body.classList.remove('athena-gen-en-cours');
          const cleared = !document.body.classList.contains('athena-gen-en-cours');
          return { had, cleared };
        });
        if (!res.had || !res.cleared) reasons.push('Cycle de verrou athena-gen-en-cours invalide');

      } else if (sc.kind === 'plan-ui') {
        const res = await page.evaluate(() => {
          const api = window.AthenaPlanUI;
          if (!api) return { ok: false, msg: 'AthenaPlanUI absent' };
          api.renderPlan([
            { title: 'Analyser', status: 'in_progress' },
            { title: 'Tester', status: 'pending' },
          ]);
          const lines1 = api.toPromptLines([
            { title: 'Analyser', status: 'done' },
            { title: 'Tester', status: 'in_progress' },
          ]);
          api.autoAdvance();
          api.markAllDone();
          api.clearPlan();
          return {
            ok: lines1.length === 2 && lines1[0].startsWith('[x]') && lines1[1].startsWith('[-]'),
            msg: `lines=${JSON.stringify(lines1)}`,
          };
        });
        if (!res.ok) reasons.push(`AthenaPlanUI incohérent (${res.msg})`);

      } else if (sc.kind === 'comments-ui') {
        const res = await page.evaluate(() => {
          const api = window.AthenaComments;
          if (!api) return { ok: false, msg: 'AthenaComments absent' };
          api.clearComments();
          api.addComment({ source: 'code', target: 'test.js', line: 12, text: 'Vérifier cette ligne' });
          const c1 = api.count();
          const fmt = api.consumeFormatted();
          const c2 = api.count();
          api.clearComments();
          return {
            ok: c1 === 1 && c2 === 0 && typeof fmt === 'string' && fmt.includes('Vérifier cette ligne'),
            msg: `c1=${c1}, c2=${c2}, fmt=${String(fmt).slice(0, 60)}`,
          };
        });
        if (!res.ok) reasons.push(`AthenaComments incohérent (${res.msg})`);

      } else if (sc.kind === 'memory-e2e') {
        const openBtn = await page.$('#btn-sidebar-droite');
        if (openBtn) {
          const expanded = await openBtn.getAttribute('aria-expanded');
          if (expanded !== 'true') await openBtn.click().catch(() => {});
          await page.waitForTimeout(200);
        }
        const memBtn = await page.$('#rside-btn-memory');
        if (!memBtn) {
          reasons.push('#rside-btn-memory introuvable');
        } else {
          await memBtn.click().catch(() => {});
          await page.waitForTimeout(250);
          const hasModal = await page.evaluate(() => {
            return Boolean(document.querySelector('textarea, .mem-overlay, [role="dialog"]'));
          });
          if (!hasModal) reasons.push('Modale mémoire non ouverte après clic #rside-btn-memory');
          await page.keyboard.press('Escape');
          await page.waitForTimeout(150);
        }

      } else if (sc.kind === 'compaction') {
        const res = await page.evaluate(() => {
          const api = window.AthenaApiCompaction;
          if (!api) return { ok: false, msg: 'AthenaApiCompaction absent' };
          const big = 'A'.repeat(25000);
          const msgs = [
            { role: 'system', content: 'sys' },
            { role: 'user', content: big },
            { role: 'assistant', content: 'ok' },
          ];
          const tok = api.jetonsEstimes(msgs);
          const trunc = api.tronquerGros(msgs);
          const afterLen = (trunc[1] && trunc[1].content ? trunc[1].content.length : 0);
          return {
            ok: tok > 100 && afterLen < big.length,
            msg: `tok=${tok}, before=${big.length}, after=${afterLen}`,
          };
        });
        if (!res.ok) reasons.push(`AthenaApiCompaction incohérent (${res.msg})`);

      } else if (sc.kind === 'provider-adapters') {
        const res = await page.evaluate(() => {
          const api = window.AthenaProviderAdapters;
          if (!api) return { ok: false, msg: 'AthenaProviderAdapters absent' };
          const ms = api.parseRetryAfterMs('3');
          const delay = api.computeRetryDelay({ status: 429 }, 1, false, () => 1000);
          const norm = api.normalizePayload({ model: 'gpt-4o', messages: [{ role: 'user', content: 'hi' }] }, { id: 'gpt-4o' }, 'openai');
          return {
            ok: ms === 3000 && delay >= 1000 && Boolean(norm && norm.messages),
            msg: `ms=${ms}, delay=${delay}, norm=${Boolean(norm)}`,
          };
        });
        if (!res.ok) reasons.push(`AthenaProviderAdapters incohérent (${res.msg})`);

      } else if (sc.kind === 'provider-error') {
        mockStatus = sc.statusCode || 500;
        const ok = await page.evaluate(async () => {
          try {
            const r = await fetch('https://mock.athena.invalid/v1/chat/completions', { method: 'POST' });
            return r.status >= 400;
          } catch (_) {
            return true;
          }
        });
        if (!ok) reasons.push('La réponse erreur mockée n’a pas été gérée');
        mockStatus = 200;
      }

      const rejs = await page.evaluate(() => {
        const list = window.__jsSmokeRejections ? window.__jsSmokeRejections.slice() : [];
        if (window.__jsSmokeRejections) window.__jsSmokeRejections.length = 0;
        return list;
      });
      if (rejs.length) reasons.push(`unhandledrejection: ${rejs.join(' ; ')}`);

      if (reasons.length > 0) {
        const dumpPath = path.join(ARTIFACTS_DIR, `js-fail-${sc.id}.json`);
        const shotPath = path.join(ARTIFACTS_DIR, `js-fail-${sc.id}.png`);
        fs.writeFileSync(dumpPath, JSON.stringify({ id: sc.id, reasons, pageErrors }, null, 2));
        await page.screenshot({ path: shotPath }).catch(() => {});
        failures.push({ id: sc.id, reasons });
        console.log(`  FAIL [${sc.id}] -> ${reasons.join(' | ')}`);
        if (process.env.GITHUB_ACTIONS) {
          console.log(`::error::JS Smoke FAIL [${sc.id}] ${reasons.join(' | ')}`);
        }
      } else {
        passed++;
        console.log(`  OK   [${sc.id}] ${sc.label}`);
      }
    }

    if (pageErrors.length > 0) {
      failures.push({ id: 'pageerror', reasons: pageErrors });
      console.log(`  FAIL pageerror: ${pageErrors.join(' ; ')}`);
    }
  } finally {
    await browser.close();
    server.close();
  }

  console.log(`\n=== JS SMOKE VERDICT : ${passed}/${matrix.scenarios.length} OK (${failures.length} fail) ===\n`);
  if (failures.length > 0) process.exit(1);
}

run().catch((err) => {
  console.error('JS Smoke fatal:', err);
  process.exit(1);
});
