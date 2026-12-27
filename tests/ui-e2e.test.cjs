#!/usr/bin/env node
'use strict';
/**
 * Athéna — Suite E2E visuelle, géométrique & parité Dark/Light via CDP (tests/ui-e2e.test.cjs)
 * Vérifie sur une instance live (WebView2 / Chromium avec --remote-debugging-port=PORT) :
 * - 0 erreur console, 0 exception runtime ;
 * - 0 overflow horizontal ;
 * - parité couleurs calculées Thème Sombre & Thème Clair (header, body, composeur) ;
 * - boutons 100 % typés, labellisés et géométriquement valides (ButtonGuard) ;
 * - indicateur "working" <-> "write" fonctionnel ;
 * - absence des éléments supprimés (#btn-focus-chat, #interpreteur, icônes outils).
 */
const http = require('http');

const port = process.argv[2] || '9233';

function fail(msg) {
  console.error('  ECHEC ', msg);
  process.exit(1);
}

http.get(`http://127.0.0.1:${port}/json`, (res) => {
  let raw = '';
  res.on('data', (c) => (raw += c));
  res.on('end', () => {
    let pages = [];
    try { pages = JSON.parse(raw); } catch (e) { fail('JSON CDP invalide : ' + e.message); }
    const page = pages.find((x) => x.url && (x.url.includes('localhost') || x.url.includes('tauri') || x.url.includes('index'))) || pages[0];
    if (!page || !page.webSocketDebuggerUrl) fail('Aucune page CDP trouvée sur le port ' + port);

    const sock = new WebSocket(page.webSocketDebuggerUrl);
    let mid = 1;
    const pending = new Map();
    const consoleErrs = [];

    sock.addEventListener('message', (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id && pending.has(m.id)) {
        const { resolve, reject } = pending.get(m.id);
        pending.delete(m.id);
        if (m.error) reject(m.error);
        else resolve(m.result);
      }
      if (m.method === 'Runtime.exceptionThrown') consoleErrs.push(m.params.exceptionDetails.text);
      if (m.method === 'Console.messageAdded' && m.params.message.level === 'error') consoleErrs.push(m.params.message.text);
    });

    const call = (method, params = {}) => new Promise((resolve, reject) => {
      const id = mid++;
      pending.set(id, { resolve, reject });
      sock.send(JSON.stringify({ id, method, params }));
    });

    sock.addEventListener('open', async () => {
      try {
        await call('Runtime.enable');
        await call('Console.enable');

        const expr = '(' + (() => {
          const prevTheme = document.documentElement.dataset.theme || 'dark';
          const out = { checks: [] };
          const check = (ok, name, detail) => out.checks.push({ ok: Boolean(ok), name, detail: detail || '' });

          // 1. Health report & ButtonGuard
          const rep = typeof window.__athenaHealthReport === 'function' ? window.__athenaHealthReport() : null;
          check(Boolean(rep && rep.ok), 'HealthReport global OK', JSON.stringify(rep && { overflowX: rep.overflowX, errs: rep.errors.length, missingType: rep.buttons.missingType.length }));

          // 2. Removed elements stay removed
          check(!document.getElementById('btn-focus-chat'), '#btn-focus-chat bien supprimé');
          check(!document.getElementById('interpreteur'), '#interpreteur bien supprimé');
          check(!document.getElementById('btn-retract-composeur'), '#btn-retract-composeur bien supprimé');
          check(!document.querySelector('.btn-plier-msg'), 'bouton replier message bien supprimé');

          // 3. Dark & Light computed theme parity
          document.documentElement.dataset.theme = 'dark';
          const darkBg = getComputedStyle(document.body).backgroundColor;
          const darkText = getComputedStyle(document.body).color;
          document.documentElement.dataset.theme = 'light';
          const lightBg = getComputedStyle(document.body).backgroundColor;
          const lightText = getComputedStyle(document.body).color;
          document.documentElement.dataset.theme = prevTheme;
          check(darkBg !== lightBg && darkText !== lightText, 'Parité Thème Sombre / Clair distincte', darkBg + ' vs ' + lightBg);

          // 4. Working <-> Write label toggle
          const wk = window.AthenaWorking;
          let wkOk = false;
          if (wk && typeof wk.setLabel === 'function') {
            wk.setLabel('write');
            const l1 = wk.getLabel();
            wk.setLabel('working');
            const l2 = wk.getLabel();
            wkOk = l1 === 'write' && l2 === 'working';
          }
          check(wkOk, 'AthenaWorking bascule write <-> working');

          // 5. Tool group chevron points > (not ^)
          const det = document.createElement('details');
          det.className = 'athena-tool-group';
          const sum = document.createElement('summary');
          sum.className = 'athena-tool-group-summary';
          const ch = document.createElement('span');
          ch.className = 'athena-tool-group-chev';
          sum.appendChild(ch);
          det.appendChild(sum);
          document.body.appendChild(det);
          const tClosed = getComputedStyle(ch).transform;
          det.open = true;
          const tOpen = getComputedStyle(ch).transform;
          det.remove();
          check(tClosed === 'none' || tClosed === 'matrix(1, 0, 0, 1, 0, 0)', 'Chevron groupe outils fermé = > (0deg)', tClosed + ' -> ' + tOpen);

          // 6. No auto / pollinations in model selector
          const hudTxt = (document.getElementById('hud-modeles') && document.getElementById('hud-modeles').textContent) || '';
          check(!/pollinations/i.test(hudTxt), 'Aucun modèle Pollinations dans le sélecteur');

          // 7. No horizontal overflow
          const over = Math.max(0, document.documentElement.scrollWidth - window.innerWidth);
          check(over <= 1, 'Zéro débordement horizontal (overflowX=' + over + 'px)');

          // 8. Core modules loaded
          check(Boolean(window.AthenaDiscovery && window.AthenaOrchestrator && window.AthenaConvoStore && window.AthenaGuardrails && window.AthenaHarnessV2 && window.AthenaToolUI && window.AthenaApiTools && window.AthenaApiRegistry && window.AthenaApiPrompts && window.AthenaApiCompaction && window.AthenaApiTransport && window.AthenaPlanUI && window.AthenaHudModels), 'Modules clés chargés (Registry, Prompts, Compaction, Transport, PlanUI, Discovery, Orchestrator, ConvoStore, Guardrails, HarnessV2, ToolUI, ApiTools, HudModels)');

          // 9. Live Plan Checklist UI (render + dots + clear)
          let planUiOk = false;
          if (window.AthenaPlanUI && typeof window.AthenaPlanUI.renderPlan === 'function') {
            window.AthenaPlanUI.renderPlan(['[x] Étape 1', '[-] Étape 2', '[ ] Étape 3']);
            const pc = document.getElementById('athena-plan-card');
            planUiOk = Boolean(pc && !pc.hidden && pc.querySelectorAll('.athena-plan-step').length === 3 && pc.querySelectorAll('.athena-plan-dot').length === 4);
            window.AthenaPlanUI.clearPlan();
            planUiOk = planUiOk && Boolean(pc && pc.hidden);
          }
          check(planUiOk, 'Live Plan Checklist UI (#athena-plan-card) rendu & nettoyage OK');

          return out;
        }).toString() + ')()';

        const r = await call('Runtime.evaluate', { returnByValue: true, expression: expr });
        const val = r && r.result && r.result.value;
        if (!val || !Array.isArray(val.checks)) fail('Évaluation CDP vide');

        console.log('\n=== ATHENA LIVE E2E & GEOMETRY AUDIT (CDP) ===');
        let failed = 0;
        for (const c of val.checks) {
          console.log(`  ${c.ok ? 'OK  ' : 'FAIL'} ${c.name}${c.detail ? ' :: ' + c.detail : ''}`);
          if (!c.ok) failed++;
        }
        console.log(`  ${consoleErrs.length === 0 ? 'OK  ' : 'FAIL'} Erreurs console/runtime CDP :: ${consoleErrs.length}`);
        if (consoleErrs.length) {
          failed++;
          console.error('       ', consoleErrs);
        }
        sock.close();
        process.exit(failed ? 1 : 0);
      } catch (e) {
        sock.close();
        fail(String((e && e.message) || e));
      }
    });
  });
}).on('error', (e) => fail('CDP injoignable sur port ' + port + ' : ' + e.message));
