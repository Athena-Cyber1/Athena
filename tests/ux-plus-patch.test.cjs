'use strict';
/**
 * Tests d'intégration pour :
 *  1) local-agent v1.4 : POST /patch (428 nonce + diff, 200 patch atomique,
 *     409 ambigu/introuvable) et --mode read (403 sur /exec, /write, /patch).
 *  2) ux-plus.js (jsdom) : palette Ctrl+K, ouverture #hud-journal,
 *     rendreDiff sans XSS, exposition window.AthenaRuns.
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { JSDOM } = require('jsdom');

const ROOT = path.join(__dirname, '..');
const AGENT_SCRIPT = path.join(ROOT, 'mini-services', 'local-agent', 'index.js');

async function attendreAgent(token, timeoutMs = 6000) {
  const fin = Date.now() + timeoutMs;
  while (Date.now() < fin) {
    try {
      const r = await fetch('http://127.0.0.1:3020/sante', {
        headers: { 'x-athena-token': token },
      });
      if (r.ok) return await r.json();
    } catch (_) {}
    await new Promise((res) => setTimeout(res, 120));
  }
  throw new Error('local-agent non démarré à temps');
}

function lancerAgent(args, token, cwd) {
  return spawn(process.execPath, [AGENT_SCRIPT, ...args], {
    cwd,
    env: { ...process.env, ATHENA_AGENT_TOKEN: token },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

async function arreterAgent(proc) {
  if (!proc || proc.exitCode !== null) return;
  proc.kill();
  await new Promise((res) => {
    proc.once('exit', res);
    setTimeout(res, 1500);
  });
}

async function testerLocalAgentPatchEtReadOnly() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'athena-patch-test-'));
  const cible = path.join(tmpDir, 'demo.txt');
  fs.writeFileSync(cible, 'ligne 1\nvaleur = 10\nligne 3\n', 'utf8');
  const token = 'test-token-patch-' + Date.now();

  // A) Mode confirm (défaut) : /patch exige nonce (428) puis applique (200)
  const pConfirm = lancerAgent(['--allow', tmpDir], token, tmpDir);
  try {
    const sante = await attendreAgent(token);
    assert.strictEqual(sante.mode, 'confirm', 'sante.mode attendu confirm');

    const r428 = await fetch('http://127.0.0.1:3020/patch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-athena-token': token },
      body: JSON.stringify({ chemin: 'demo.txt', recherche: 'valeur = 10', remplacement: 'valeur = 42' }),
    });
    assert.strictEqual(r428.status, 428, 'probe /patch doit renvoyer 428');
    const j428 = await r428.json();
    assert.ok(j428.nonce, 'nonce requis dans 428');
    assert.ok(j428.diff.includes('- valeur = 10') && j428.diff.includes('+ valeur = 42'), 'diff aperçu dans 428');

    const r200 = await fetch('http://127.0.0.1:3020/patch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-athena-token': token },
      body: JSON.stringify({
        chemin: 'demo.txt',
        recherche: 'valeur = 10',
        remplacement: 'valeur = 42',
        confirme: true,
        nonce: j428.nonce,
      }),
    });
    assert.strictEqual(r200.status, 200, '/patch confirmé doit renvoyer 200');
    const j200 = await r200.json();
    assert.strictEqual(j200.remplacements, 1);
    assert.strictEqual(fs.readFileSync(cible, 'utf8'), 'ligne 1\nvaleur = 42\nligne 3\n');

    const r409 = await fetch('http://127.0.0.1:3020/patch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-athena-token': token },
      body: JSON.stringify({ chemin: 'demo.txt', recherche: 'valeur = 999', remplacement: 'x' }),
    });
    assert.strictEqual(r409.status, 409, 'motif absent doit renvoyer 409');
    const j409 = await r409.json();
    assert.ok(Array.isArray(j409.lignes_proches) && j409.lignes_proches.length >= 1, '409 /patch doit fournir lignes_proches (fuzzy hint)');
    assert.ok(j409.lignes_proches[0].texte.includes('valeur = 42'), 'ligne la plus proche attendue');

    // Batch lecture : 2 opérations en 1 aller-retour (read + list) + 1 chemin bloqué (403)
    const cheminBloque = process.platform === 'win32' ? 'C:\\Windows\\win.ini' : '/etc/passwd';
    const rBatch = await fetch('http://127.0.0.1:3020/batch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-athena-token': token },
      body: JSON.stringify({
        requetes: [
          { action: 'read', chemin: 'demo.txt' },
          { action: 'list', chemin: '.' },
          { action: 'read', chemin: cheminBloque },
        ],
      }),
    });
    assert.strictEqual(rBatch.status, 200, '/batch doit renvoyer 200');
    const jBatch = await rBatch.json();
    assert.strictEqual(jBatch.count, 3);
    assert.strictEqual(jBatch.resultats[0].ok, true);
    assert.ok(jBatch.resultats[0].texte.includes('valeur = 42'));
    assert.strictEqual(jBatch.resultats[1].ok, true);
    assert.strictEqual(jBatch.resultats[2].status, 403, '/batch doit bloquer les zones système');
    console.log('  OK  local-agent /patch (428 + diff -> 200 + 409) et /batch');
  } finally {
    await arreterAgent(pConfirm);
  }

  // B) Mode lecture seule (--mode read) : /exec, /write, /patch -> 403
  const pRead = lancerAgent(['--mode', 'read', '--allow', tmpDir], token, tmpDir);
  try {
    const sante = await attendreAgent(token);
    assert.strictEqual(sante.mode, 'read', 'sante.mode attendu read');
    for (const route of ['/exec', '/write', '/patch']) {
      const r = await fetch('http://127.0.0.1:3020' + route, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-athena-token': token },
        body: JSON.stringify({ commande: 'echo hi', chemin: 'demo.txt', contenu: 'x', recherche: 'a', remplacement: 'b' }),
      });
      assert.strictEqual(r.status, 403, `--mode read doit bloquer ${route} en 403`);
    }
    console.log('  OK  local-agent --mode read bloque /exec, /write, /patch en 403');
  } finally {
    await arreterAgent(pRead);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function testerUxPlusJsdom() {
  const dom = new JSDOM(`<!doctype html><html><body>
    <div id="chat-tete"></div>
    <div id="liste-conversations"><div class="convo-ligne"><span class="convo-titre">Discussion Alpha</span></div></div>
    <div id="msgs"></div>
    <form id="form"><textarea id="saisie"></textarea></form>
    <div id="hud-journal" hidden><button id="jclose">X</button></div>
  </body></html>`, { url: 'https://athena-cyber1.github.io/Athena/', runScripts: 'outside-only' });

  const code = fs.readFileSync(path.join(ROOT, 'docs', 'ux-plus.js'), 'utf8');
  dom.window.eval(code);

  assert.ok(dom.window.AthenaUX, 'window.AthenaUX exposé');
  assert.ok(dom.window.AthenaRuns, 'window.AthenaRuns exposé');
  assert.ok(dom.window.document.getElementById('btn-palette-pill'), 'pilule Ctrl+K montée dans #chat-tete');

  // Ctrl+K ouvre la palette et liste "Discussion Alpha" + "Ouvrir le journal"
  dom.window.document.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }));
  const pal = dom.window.document.getElementById('palette-cmd');
  assert.ok(pal && !pal.hidden, 'Ctrl+K doit ouvrir #palette-cmd');
  assert.ok(pal.textContent.includes('Discussion Alpha'), 'palette liste les discussions');
  assert.ok(pal.textContent.includes('Ouvrir le journal'), 'palette répare l’accès au journal');

  // Escape ferme la palette, puis ouvre et ferme le journal via Escape unifié
  dom.window.document.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  assert.strictEqual(pal.hidden, true, 'Escape doit fermer la palette');
  dom.window.AthenaUX.ouvrirHudJournal();
  assert.strictEqual(dom.window.document.getElementById('hud-journal').hidden, false);
  dom.window.document.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  assert.strictEqual(dom.window.document.getElementById('hud-journal').hidden, true, 'Escape unifié doit fermer #hud-journal');

  // rendreDiff est sans XSS
  const diffEl = dom.window.AthenaUX.rendreDiff('--- a/x\n+++ b/x\n- <img src=x onerror=alert(1)>\n+ safe', 'patch');
  assert.strictEqual(diffEl.querySelectorAll('img').length, 0, 'rendreDiff ne doit injecter aucun HTML');
  assert.ok(diffEl.textContent.includes('<img src=x onerror=alert(1)>'), 'texte littéral conservé');
  console.log('  OK  ux-plus.js (Ctrl+K, journal, rendreDiff anti-XSS, AthenaRuns)');
}

(async () => {
  await testerLocalAgentPatchEtReadOnly();
  testerUxPlusJsdom();
  console.log('RESULTAT ux-plus + patch : OK');
})().catch((e) => {
  console.error('ECHEC :', e);
  process.exit(1);
});
