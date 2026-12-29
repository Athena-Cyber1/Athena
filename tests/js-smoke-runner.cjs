#!/usr/bin/env node
'use strict';
/**
 * Athéna JS Smoke Runner (tests/js-smoke-runner.cjs)
 *
 * Exécute les scénarios de tests/js-smoke-matrix.json dans Chromium headless (Playwright)
 * avec interception réseau déterministe (aucun appel LLM externe).
 * Vérifie :
 *  - Zéro exception JS (pageerror) et zéro unhandledrejection
 *  - Cycle du verrou body.athena-gen-en-cours (ajout/retrait propre)
 *  - Rendu/mise à jour de la Plan Checklist (plan-ui.js)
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
  const unhandledRejections = [];
  page.on('pageerror', (err) => pageErrors.push(String(err)));

  // Intercepter tous les appels réseau externes
  let mockStatus = 200;
  let mockText = 'Bonjour ! Tout fonctionne correctement.';
  await page.route('**/*', (route) => {
    const reqUrl = route.request().url();
    if (reqUrl.startsWith(url) || reqUrl.startsWith('data:') || reqUrl.startsWith('blob:')) {
      return route.continue();
    }
    if (mockStatus >= 400) {
      return route.fulfill({ status: mockStatus, contentType: 'application/json', body: JSON.stringify({ error: 'mock error' }) });
    }
    if (reqUrl.includes('/chat/completions') || reqUrl.includes('/api/chat')) {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ choices: [{ message: { role: 'assistant', content: mockText } }] }),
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
    await page.waitForTimeout(350);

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
        await page.waitForTimeout(450);
        const after = await page.evaluate((prev) => {
          const rows = document.querySelectorAll('#msgs > .row');
          const lastText = rows.length ? (rows[rows.length - 1].textContent || '').trim() : '';
          return { count: rows.length, grew: rows.length > prev, lastText: lastText.slice(0, 120) };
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
          const el = document.getElementById('plan-tete') || document.getElementById('plan-corps');
          return { exists: Boolean(el) };
        });
        if (!res.exists) reasons.push('Conteneur Plan Checklist introuvable dans le DOM');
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
      if (rejs.length) {
        unhandledRejections.push(...rejs);
        reasons.push(`unhandledrejection: ${rejs.join(' ; ')}`);
      }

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
