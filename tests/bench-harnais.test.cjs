#!/usr/bin/env node
'use strict';
/**
 * Benchmark complet du harnais Athéna (synthétique + live).
 *
 * Usage :
 *   node tests/bench-harnais.test.cjs          # synthétique + live auto si localhost:3000 actif
 *   node tests/bench-harnais.test.cjs --no-live # synthétique uniquement (CI)
 *   node tests/bench-harnais.test.cjs --live    # exige localhost:3000 actif
 */
const fs = require('fs');
const path = require('path');
const { performance } = require('perf_hooks');
const { JSDOM } = require('jsdom');

const ROOT = path.join(__dirname, '..');
const HTML = fs.readFileSync(path.join(ROOT, 'docs', 'index.html'), 'utf8');
const JS_CHAT = fs.readFileSync(path.join(ROOT, 'docs', 'chat-demo.js'), 'utf8');
const args = new Set(process.argv.slice(2));

const resultats = [];
let echecs = 0;

function noter(section, nom, ok, detail, ms) {
  resultats.push({ section, nom, ok, detail, ms });
  if (!ok) echecs++;
  const badge = ok ? '  OK  ' : ' FAIL ';
  const temps = ms != null ? ` (${ms.toFixed(1)} ms)` : '';
  console.log(`${badge}[${section}] ${nom}${temps} :: ${detail}`);
}

function percentile(arr, p) {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b);
  const idx = Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1));
  return s[idx];
}

function ndjsonReponse(texte) {
  const lignes = [
    JSON.stringify({ type: 'jeton', texte }),
    JSON.stringify({ type: 'final', reponse: texte, outil: null }),
  ].join('\n') + '\n';
  const octets = Buffer.from(lignes, 'utf8');
  let lu = false;
  return {
    ok: true,
    status: 200,
    headers: { get: (k) => (k.toLowerCase() === 'content-type' ? 'application/x-ndjson' : null) },
    body: {
      getReader: () => ({
        read: async () => {
          if (lu) return { done: true, value: undefined };
          lu = true;
          return { done: false, value: new Uint8Array(octets) };
        },
      }),
    },
    text: async () => lignes,
    json: async () => ({ reponse: texte }),
  };
}

function jsonReponse(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function monterHarnais(scriptTours, handlers) {
  const dom = new JSDOM(HTML, { url: 'https://athena.test/', runScripts: 'outside-only', pretendToBeVisual: true });
  const { window } = dom;
  if (!window.Response) window.Response = Response;
  if (!window.Headers) window.Headers = Headers;
  window.localStorage.setItem('chat-preferences', JSON.stringify({ executionAuto: true }));
  window.matchMedia = () => ({ matches: false, addEventListener: () => {} });
  window.requestAnimationFrame = (fn) => setTimeout(fn, 0);
  window.cancelAnimationFrame = (id) => clearTimeout(id);
  window.HTMLElement.prototype.scrollIntoView = () => {};
  window.URL.createObjectURL = () => 'blob:mock';
  window.URL.revokeObjectURL = () => {};
  window.AudioContext = undefined;

  let tour = 0;
  const appels = { chat: [], exec: [], read: [], write: [], patch: [] };

  window.fetch = async (url, init) => {
    const u = String(url);
    const meth = (init && init.method) || 'GET';
    const body = init && init.body ? JSON.parse(init.body) : {};
    if (u.startsWith('/api/chat')) {
      if (meth === 'GET') return jsonReponse({ modele_charge: true });
      appels.chat.push(body);
      const rep = scriptTours[Math.min(tour++, scriptTours.length - 1)];
      return jsonReponse({ reponse: rep });
    }
    if (u.startsWith('/api/exec')) {
      appels.exec.push(body);
      if (handlers && handlers.exec) return handlers.exec(body);
      return jsonReponse({ ok: true, code: 0, stdout: 'OK_BENCH\n', stderr: '', duree_ms: 2 });
    }
    if (u.startsWith('/api/read')) {
      appels.read.push(u);
      return jsonReponse({ ok: true, chemin: 'a.js', debut: 1, fin: 20, lignes_total: 20, texte: 'const x = 42;\n' });
    }
    if (u.startsWith('/api/write')) {
      if (body.confirme === true) appels.write.push(body);
      return jsonReponse({ ok: true, chemin: body.chemin || 'out.txt', octets: (body.contenu || '').length });
    }
    if (u.startsWith('/api/patch')) {
      appels.patch.push(body);
      return jsonReponse({ ok: true, chemin: body.chemin, remplacements: 1 });
    }
    if (u.startsWith('/api/modeles')) return jsonReponse({ dispo: true, modeles: [] });
    if (u.startsWith('/api/skills')) return jsonReponse({ dispo: false, skills: [] });
    if (u.startsWith('/api/mcp')) return jsonReponse({ dispo: false, serveurs: [] });
    return jsonReponse({ ok: true });
  };

  window.eval(JS_CHAT);
  return {
    dom,
    window,
    appels,
    envoyer: async (texte) => {
      const co = window.conversationOuverte();
      co.messages.push({ role: 'user', content: texte });
      await window.genererReponse(co);
      const limite = Date.now() + 5000;
      while (Date.now() < limite) {
        await new Promise((r) => setTimeout(r, 25));
        if (appels.chat.length >= scriptTours.length) {
          await new Promise((r) => setTimeout(r, 120));
          break;
        }
      }
      return co;
    },
  };
}

async function benchSynthetique() {
  console.log('\n=== 1. BENCHMARK SYNTHÉTIQUE DU HARNAIS ===');

  // B1: Chaîne multi-tours exec (3 commandes enchaînées + verdict)
  {
    const t0 = performance.now();
    const h = monterHarnais([
      '```athena-exec\necho step1\n```',
      '```athena-exec\necho step2\n```',
      '```athena-exec\necho step3\n```',
      'Toutes les étapes sont validées.',
    ]);
    await h.envoyer('Lance 3 étapes');
    const ms = performance.now() - t0;
    const ok = h.appels.chat.length === 4 && h.appels.exec.length === 3 && ms < 3000;
    noter('HARNAIS', 'Chaîne 3× athena-exec + verdict', ok, `chat=${h.appels.chat.length} exec=${h.appels.exec.length}`, ms);
    h.dom.window.close();
  }

  // B2: Lectures parallèles (4 athena-read dans 1 tour)
  {
    const t0 = performance.now();
    const h = monterHarnais([
      [1, 2, 3, 4].map((n) => `\`\`\`athena-read\nfichier="f${n}.js" debut=1 fin=10\n\`\`\``).join('\n'),
      'Lecture terminée.',
    ]);
    await h.envoyer('Lis 4 fichiers');
    const ms = performance.now() - t0;
    const ok = h.appels.chat.length === 2 && h.appels.read.length === 4 && ms < 2500;
    noter('HARNAIS', '4× athena-read parallèles en 1 tour', ok, `chat=${h.appels.chat.length} read=${h.appels.read.length}`, ms);
    h.dom.window.close();
  }

  // B3: Détection d'échec répété (escalade harnais)
  {
    const t0 = performance.now();
    const h = monterHarnais(
      [
        '```athena-exec\nfailing_cmd\n```',
        '```athena-exec\nfailing_cmd\n```',
        'Je change d approche.',
      ],
      { exec: (b) => jsonReponse({ ok: false, code: 1, stdout: '', stderr: 'boom', duree_ms: 1, commande: b.commande }) }
    );
    await h.envoyer('Teste résilience échec répété');
    const ms = performance.now() - t0;
    const dernierTour = JSON.stringify(h.appels.chat[h.appels.chat.length - 1] || {});
    const escalade = dernierTour.includes('ÉCHEC RÉPÉTÉ');
    noter('HARNAIS', 'Escalade sur échec répété (×2)', escalade && h.appels.chat.length === 3, `escalade=${escalade} chat=${h.appels.chat.length}`, ms);
    h.dom.window.close();
  }

  // B4: Écriture + relecture automatique (VERIFICATION ECRITURE)
  {
    const t0 = performance.now();
    const h = monterHarnais([
      '```athena-file chemin="demo.js"\nconsole.log("ok");\n```',
      'Fichier vérifié.',
    ]);
    await h.envoyer('Crée demo.js');
    const ms = performance.now() - t0;
    const tour2 = JSON.stringify(h.appels.chat[1] || {});
    const verif = tour2.includes('VERIFICATION ECRITURE');
    noter('HARNAIS', 'Écriture + VERIFICATION ECRITURE auto', verif && h.appels.write.length === 1 && h.appels.read.length === 1, `write=${h.appels.write.length} read=${h.appels.read.length} verif=${verif}`, ms);
    h.dom.window.close();
  }
}

async function benchLive() {
  const BASE = 'http://localhost:3000';
  const H = { Origin: BASE, 'Content-Type': 'application/json' };

  let actif = false;
  try {
    const r = await fetch(BASE + '/api/health', { signal: AbortSignal.timeout(1500) });
    if (r.ok) {
      const d = await r.json();
      actif = Boolean(d && d.ok);
    }
  } catch (_) {}

  if (!actif) {
    if (args.has('--live')) {
      noter('LIVE', 'Serveur localhost:3000 requis (--live)', false, 'injoignable ou /api/health != ok', 0);
    } else {
      console.log('\n=== 2. BENCHMARK LIVE (ignoré : localhost:3000 inactif) ===');
    }
    return;
  }

  console.log('\n=== 2. BENCHMARK INFRA LIVE (localhost:3000 + local-agent) ===');

  // L1: /api/health
  {
    const t0 = performance.now();
    const r = await fetch(BASE + '/api/health');
    const d = await r.json();
    const ms = performance.now() - t0;
    noter('LIVE', 'GET /api/health', r.ok && d.ok === true && d.degraded === false, `ok=${d.ok} degraded=${d.degraded}`, ms);
  }

  // L2: 5× POST /api/exec séquentiels (worker PS persistant : objectif p50 < 150ms après warm-up)
  {
    // warm-up
    await fetch(BASE + '/api/exec', { method: 'POST', headers: H, body: JSON.stringify({ commande: 'Write-Output WARM', confirme: true }) });
    const durs = [];
    let toutOk = true;
    for (let i = 0; i < 5; i++) {
      const t0 = performance.now();
      const r = await fetch(BASE + '/api/exec', { method: 'POST', headers: H, body: JSON.stringify({ commande: `Write-Output BENCH_${i}`, confirme: true }) });
      const d = await r.json();
      durs.push(performance.now() - t0);
      if (!r.ok || !d.ok || !String(d.stdout || '').includes(`BENCH_${i}`)) toutOk = false;
    }
    const p50 = percentile(durs, 50);
    const p95 = percentile(durs, 95);
    noter('LIVE', '5× POST /api/exec (worker persistant)', toutOk && p50 < 200, `p50=${p50.toFixed(0)}ms p95=${p95.toFixed(0)}ms`, p50);
  }

  // L3: POST /api/batch (4 ops) vs 4× GET /api/read
  {
    const tB = performance.now();
    const rB = await fetch(BASE + '/api/batch', {
      method: 'POST',
      headers: H,
      body: JSON.stringify({
        ops: [
          { outil: 'list', chemin: '.' },
          { outil: 'read', chemin: 'package.json', debut: 1, fin: 15 },
          { outil: 'read', chemin: 'docs/index.html', debut: 1, fin: 15 },
          { outil: 'read', chemin: 'tools/dev-all.js', debut: 1, fin: 15 },
        ],
      }),
    });
    const dB = await rB.json();
    const msB = performance.now() - tB;
    const allOk = rB.ok && dB.ok && Array.isArray(dB.resultats) && dB.resultats.every((x) => x.ok);
    noter('LIVE', 'POST /api/batch (4 lectures en 1 appel)', allOk && msB < 250, `count=${dB.count} toutOk=${allOk}`, msB);
  }

  // L4: POST /api/run
  {
    const t0 = performance.now();
    const r = await fetch(BASE + '/api/run', { method: 'POST', headers: H, body: JSON.stringify({ chemin: 'tools/cache-version.js' }) });
    const d = await r.json();
    const ms = performance.now() - t0;
    noter('LIVE', 'POST /api/run (Node)', r.ok && d.ok && d.interpreteur === 'node', `interpreteur=${d.interpreteur} code=${d.code}`, ms);
  }

  // L5: Cycle write -> patch -> read -> cleanup
  {
    const tmp = 'scratch_bench_harnais.tmp.txt';
    const t0 = performance.now();
    const w = await fetch(BASE + '/api/write', { method: 'POST', headers: H, body: JSON.stringify({ chemin: tmp, contenu: 'a\nb\nc\n', confirme: true, ecraser: true }) });
    const p = await fetch(BASE + '/api/patch', { method: 'POST', headers: H, body: JSON.stringify({ chemin: tmp, recherche: 'b', remplacement: 'B_PATCHED', confirme: true }) });
    const rd = await fetch(BASE + '/api/read?chemin=' + tmp + '&debut=1&fin=10');
    const rdJson = await rd.json();
    try { fs.unlinkSync(path.join(ROOT, tmp)); } catch (_) {}
    const ms = performance.now() - t0;
    const ok = w.ok && p.ok && rd.ok && String(rdJson.texte || '').includes('B_PATCHED');
    noter('LIVE', 'Cycle write → patch → read', ok, `statuses=${w.status}/${p.status}/${rd.status}`, ms);
  }

  // L6: Navigateur Chromium CDP (ouvrir + defiler + fermer)
  {
    const tOpen = performance.now();
    const rO = await fetch(BASE + '/api/browser', { method: 'POST', headers: H, body: JSON.stringify({ action: 'ouvrir', arg: 'https://example.com', confirme: true }) });
    const msOpen = performance.now() - tOpen;
    const tScr = performance.now();
    const rS = await fetch(BASE + '/api/browser', { method: 'POST', headers: H, body: JSON.stringify({ action: 'defiler', arg: '640,400,0,250' }) });
    const msScr = performance.now() - tScr;
    await fetch(BASE + '/api/browser', { method: 'POST', headers: H, body: JSON.stringify({ action: 'fermer' }) });
    noter('LIVE', 'Navigateur Chromium ouvrir + defiler', rO.ok && rS.ok && msScr < 150, `ouvrir=${msOpen.toFixed(0)}ms defiler=${msScr.toFixed(0)}ms`, msScr);
  }
}

(async () => {
  await benchSynthetique();
  if (!args.has('--no-live')) await benchLive();

  const total = resultats.length;
  const passes = total - echecs;
  console.log(`\n=== BILAN BENCHMARK HARNAIS : ${passes}/${total} OK ===`);
  process.exit(echecs === 0 ? 0 : 1);
})();
