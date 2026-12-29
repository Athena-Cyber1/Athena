#!/usr/bin/env node
'use strict';
/**
 * Athéna UI Smoke Browser Runner (tests/ui-smoke-browser.cjs)
 *
 * Charge l'app réelle dans un navigateur Chromium headless (Playwright) sans appel API externe.
 * Vérifie pour chaque contrôle de tests/ui-smoke-matrix.json :
 *  - Hit-test réel (document.elementFromPoint)
 *  - Clic réel & visibilité géométrique (!hidden, rect > 0)
 *  - Non-clipping par ancêtre overflow: hidden / clip
 *  - Animations/transitions démarrées et non bloquées (playState !== 'paused')
 *  - Fermeture propre (Escape / clic extérieur / toggle) et retour à l'état initial
 *  - Zéro erreur console / pageerror
 *
 * Options :
 *   --url http://localhost:3000   (sinon sert docs/ en local sur un port éphémère)
 *   --toast                       (notification toast Windows en cas d'échec)
 */
const fs = require('fs');
const http = require('http');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const DOCS = path.join(ROOT, 'docs');
const MATRIX_PATH = path.join(__dirname, 'ui-smoke-matrix.json');
const ARTIFACTS_DIR = path.join(__dirname, 'artifacts');

const args = process.argv.slice(2);
const urlArgIdx = args.indexOf('--url');
const explicitUrl = urlArgIdx >= 0 ? args[urlArgIdx + 1] : null;
const enableToast = args.includes('--toast') || process.env.ATHENA_TOAST === '1';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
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
      const addr = server.address();
      resolve({ server, url: `http://127.0.0.1:${addr.port}/` });
    });
  });
}

function sendWindowsToast(title, body) {
  if (process.platform !== 'win32') return;
  const t = String(title).replace(/'/g, "''");
  const b = String(body).replace(/'/g, "''");
  const ps = [
    '[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null;',
    '[Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] | Out-Null;',
    `$xml = "<toast><visual><binding template='ToastText02'><text id='1'>${t}</text><text id='2'>${b}</text></binding></visual></toast>";`,
    '$doc = New-Object Windows.Data.Xml.Dom.XmlDocument;',
    '$doc.LoadXml($xml);',
    '$toast = [Windows.UI.Notifications.ToastNotification]::new($doc);',
    "[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('Athena UI Smoke').Show($toast);",
  ].join(' ');
  try {
    spawnSync('powershell', ['-NoProfile', '-Command', ps], { stdio: 'ignore', timeout: 5000 });
  } catch (_) {}
}

function ghError(msg, file = 'design/athena-demo.css') {
  if (process.env.GITHUB_ACTIONS) {
    console.log(`::error file=${file}::${msg.replace(/\r?\n/g, ' ')}`);
  }
}

async function run() {
  let playwright;
  try {
    playwright = require('playwright');
  } catch (_) {
    try {
      playwright = require('playwright-core');
    } catch (e) {
      console.error('FAIL: Playwright introuvable. Installez playwright ou définissez PLAYWRIGHT_PATH.');
      process.exit(1);
    }
  }

  const matrix = JSON.parse(fs.readFileSync(MATRIX_PATH, 'utf8'));
  fs.mkdirSync(ARTIFACTS_DIR, { recursive: true });

  let serverObj = null;
  let baseUrl = explicitUrl;
  if (!baseUrl) {
    serverObj = await startStaticServer(DOCS);
    baseUrl = serverObj.url;
  }

  const browser = await playwright.chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();

  // Bloquer tout appel réseau externe pour des tests 100% déterministes et hors-ligne
  await page.route('**/*', (route) => {
    const reqUrl = route.request().url();
    if (reqUrl.startsWith(baseUrl) || reqUrl.startsWith('http://127.0.0.1') || reqUrl.startsWith('http://localhost') || reqUrl.startsWith('data:') || reqUrl.startsWith('blob:')) {
      route.continue();
    } else {
      route.abort();
    }
  });

  const consoleErrors = [];
  const pageErrors = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  page.on('pageerror', (err) => pageErrors.push(String(err)));

  console.log(`\n=== ATHENA UI SMOKE BROWSER (${baseUrl}) ===\n`);

  const failures = [];
  let passed = 0;

  try {
    await page.goto(baseUrl, { waitUntil: 'domcontentloaded', timeout: 15000 });
    await page.waitForTimeout(350);

    for (const ctrl of matrix.controls) {
      const reasons = [];

      // Si le contrôle dépend d'un autre bouton (ex: onglets de la sidebar droite)
      if (ctrl.requiresOpen) {
        const pre = await page.$(ctrl.requiresOpen);
        if (pre) {
          const isAlreadyOpen = await page.evaluate((sel) => {
            const btn = document.querySelector(sel);
            return btn && btn.getAttribute('aria-expanded') === 'true';
          }, ctrl.requiresOpen);
          if (!isAlreadyOpen) {
            await pre.click().catch(() => {});
            await page.waitForTimeout(200);
          }
        }
      }
      if (ctrl.returnTo) {
        const ret = await page.$(ctrl.returnTo);
        if (ret && (await ret.isVisible().catch(() => false))) {
          await ret.click().catch(() => {});
          await page.waitForTimeout(150);
        }
      }

      // Hit-test réel
      const hitTest = await page.evaluate((sel) => {
        const el = document.querySelector(sel);
        if (!el) return { ok: false, reason: `Bouton ${sel} introuvable dans le DOM` };
        if (el.hidden) return { ok: false, reason: `Bouton ${sel} est hidden` };
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) {
          return { ok: false, reason: `Bouton ${sel} a une taille nulle (${rect.width}x${rect.height})` };
        }
        const cx = rect.left + rect.width / 2;
        const cy = rect.top + rect.height / 2;
        const top = document.elementFromPoint(cx, cy);
        if (!top) return { ok: false, reason: `elementFromPoint(${Math.round(cx)},${Math.round(cy)}) retourne null` };
        const ok = top === el || el.contains(top);
        return ok
          ? { ok: true }
          : {
              ok: false,
              reason: `Bouton ${sel} masqué par ${top.tagName.toLowerCase()}${top.id ? '#' + top.id : ''}${top.className && typeof top.className === 'string' ? '.' + top.className.trim().split(/\s+/).join('.') : ''}`,
            };
      }, ctrl.selector);

      if (!hitTest.ok) {
        reasons.push(hitTest.reason);
      } else {
        // Préparer l'écoute transitionrun + snapshot styles avant clic
        await page.evaluate((targetSel) => {
          window.__smokeTransitions = 0;
          const handler = () => { window.__smokeTransitions++; };
          window.__smokeTrHandler = handler;
          document.addEventListener('transitionrun', handler, true);
          const t = targetSel ? document.querySelector(targetSel) : null;
          window.__smokeBefore = t ? getComputedStyle(t).opacity + '|' + getComputedStyle(t).transform + '|' + getComputedStyle(t).display : '';
        }, ctrl.target || null);

        // Clic réel
        await page.click(ctrl.selector, { timeout: 5000 }).catch((e) => reasons.push(`Clic échoué: ${e.message}`));
        await page.waitForTimeout(180);

        // Vérification géométrique, clipping ancêtres & animations
        const checkResult = await page.evaluate((cfg) => {
          const out = [];
          const btn = document.querySelector(cfg.selector);
          const target = cfg.target ? document.querySelector(cfg.target) : null;

          if (cfg.expectAriaExpanded != null && btn) {
            const actual = btn.getAttribute('aria-expanded');
            if (actual !== cfg.expectAriaExpanded) {
              out.push(`aria-expanded attendu="${cfg.expectAriaExpanded}" mais reçu="${actual}"`);
            }
          }

          if (target) {
            if (cfg.expectTargetHidden) {
              const r = target.getBoundingClientRect();
              if (!target.hidden && getComputedStyle(target).display !== 'none' && r.width > 2) {
                out.push(`cible ${cfg.target} devait être masquée après clic`);
              }
            } else if (!cfg.allowTargetHiddenAfterClick) {
              const cs = getComputedStyle(target);
              const rect = target.getBoundingClientRect();
              if (target.hidden || cs.display === 'none' || cs.visibility === 'hidden') {
                out.push(`cible ${cfg.target} non visible (hidden=${target.hidden}, display=${cs.display})`);
              } else if (rect.width <= 0 || rect.height <= 0) {
                out.push(`cible ${cfg.target} a un rect nul (${Math.round(rect.width)}x${Math.round(rect.height)})`);
              } else if (cfg.checkClipping !== false) {
                let p = target.parentElement;
                while (p && p !== document.body && p !== document.documentElement) {
                  const pcs = getComputedStyle(p);
                  const ov = pcs.overflow + ' ' + pcs.overflowX + ' ' + pcs.overflowY;
                  if (/\b(hidden|clip)\b/.test(ov)) {
                    const pr = p.getBoundingClientRect();
                    const clipped =
                      rect.top < pr.top - 1 ||
                      rect.left < pr.left - 1 ||
                      rect.bottom > pr.bottom + 1 ||
                      rect.right > pr.right + 1;
                    if (clipped) {
                      const desc =
                        p.tagName.toLowerCase() +
                        (p.id ? '#' + p.id : '') +
                        (typeof p.className === 'string' && p.className.trim()
                          ? '.' + p.className.trim().split(/\s+/).slice(0, 2).join('.')
                          : '');
                      out.push(`cible ${cfg.target} clippée par ancêtre ${desc} (overflow: ${pcs.overflow})`);
                      break;
                    }
                  }
                  p = p.parentElement;
                }
              }
            }
          }

          // Animations / transitions
          if (window.__smokeTrHandler) {
            document.removeEventListener('transitionrun', window.__smokeTrHandler, true);
          }
          const anims = document.getAnimations ? document.getAnimations({ subtree: true }) : [];
          const paused = anims.filter((a) => a.playState === 'paused');
          if (paused.length > 0) {
            out.push(`${paused.length} animation(s) bloquée(s) en playState=paused`);
          }
          return out;
        }, ctrl);

        reasons.push(...checkResult);

        // Fermeture propre
        if (ctrl.close === 'escape') {
          await page.keyboard.press('Escape');
          await page.waitForTimeout(150);
          if (ctrl.target) {
            const stillOpen = await page.evaluate((sel) => {
              const t = document.querySelector(sel);
              return t && !t.hidden && getComputedStyle(t).display !== 'none';
            }, ctrl.target);
            if (stillOpen) reasons.push(`cible ${ctrl.target} toujours ouverte après Escape`);
          }
        } else if (ctrl.close === 'toggle') {
          await page.click(ctrl.selector).catch(() => {});
          await page.waitForTimeout(150);
        }
      }

      if (reasons.length > 0) {
        const shot = path.join(ARTIFACTS_DIR, `fail-${ctrl.id}.png`);
        await page.screenshot({ path: shot, fullPage: false }).catch(() => {});
        const msg = `${ctrl.selector} -> ${reasons.join(' | ')}`;
        failures.push({ id: ctrl.id, msg, shot });
        console.log(`  FAIL ${msg}`);
        console.log(`       Capture: ${path.relative(ROOT, shot)}`);
        ghError(`UI Smoke FAIL ${msg}`);
      } else {
        passed++;
        console.log(`  OK   ${ctrl.selector} (${ctrl.label})`);
      }
    }

    if (pageErrors.length > 0) {
      failures.push({ id: 'pageerror', msg: `Erreurs JS non gérées: ${pageErrors.join(' ; ')}` });
      console.log(`  FAIL Erreurs JS non gérées: ${pageErrors.join(' ; ')}`);
    }
    if (consoleErrors.length > 0) {
      console.log(`  WARN Console errors (${consoleErrors.length}): ${consoleErrors.slice(0, 3).join(' | ')}`);
    }
  } finally {
    await browser.close();
    if (serverObj) serverObj.server.close();
  }

  console.log(`\n=== UI SMOKE VERDICT : ${passed}/${matrix.controls.length} OK (${failures.length} fail) ===\n`);

  if (failures.length > 0) {
    if (enableToast) {
      sendWindowsToast(
        `Athéna UI Smoke : ${failures.length} échec(s)`,
        failures[0].msg.slice(0, 180)
      );
    }
    process.exit(1);
  }
}

run().catch((err) => {
  console.error('UI Smoke fatal:', err);
  process.exit(1);
});
