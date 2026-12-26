/* ============================================================================
 * Athéna — Banc d'Évaluation Reproductible du Harnais (npm run eval:harness)
 * Évalue de façon déterministe et isolée :
 *  1. Élagage sélectif du contexte & gain de tokens
 *  2. Working Memory structurée (objectif, fichiers, tests, pistes écartées)
 *  3. Détecteur de stagnation sémantique & escalade temporaire d'effort
 *  4. Protocole natif tool_calls + role:"tool" (FC=true & repli FC=false)
 *  5. Store réactif (AthenaStore) & Client unifié (AthenaAPI)
 *  6. Patch 3 niveaux (exact / normalisé / flou) + lint syntaxique post-édition
 *  7. Visionneuse universelle (PDF Blob, CSV, délégation DOM, gros fichier 900L)
 * ============================================================================ */
'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { JSDOM } = require('jsdom');

const ROOT = path.join(__dirname, '..');
const results = [];

async function runEval(name, fn) {
  const t0 = Date.now();
  try {
    const meta = await fn();
    const ms = Date.now() - t0;
    results.push({ name, ok: true, ms, meta: meta || '' });
    console.log(`  PASS  [${String(ms).padStart(3)} ms] ${name}${meta ? ' :: ' + meta : ''}`);
  } catch (err) {
    const ms = Date.now() - t0;
    results.push({ name, ok: false, ms, error: String(err && err.message || err) });
    console.error(`  FAIL  [${String(ms).padStart(3)} ms] ${name} :: ${err && err.message || err}`);
  }
}

(async function main() {
  console.log('\n=== ATHENA HARNESS EVAL SUITE ===\n');

  const harness = require(path.join(ROOT, 'docs', 'harness-pruner.js'));
  const store = require(path.join(ROOT, 'docs', 'store.js'));
  const sandbox = require(path.join(ROOT, 'docs', 'sandbox-tools.js'));

  // 1. Élagage sélectif du contexte & gain de tokens
  await runEval('1. Context Pruning (read dedup + browser decay + truncation)', () => {
    const bigBody = 'x'.repeat(12000);
    const hist = [
      { role: 'user', content: 'Corrige app.js' },
      { role: 'user', content: '<resultat_lecture>\nathena-read fichier="src/app.js"\n' + 'A'.repeat(4000) + '\n</resultat_lecture>' },
      { role: 'user', content: '<resultat_navigateur>\nURL: https://example.com\nTitre: Accueil\n' + 'B'.repeat(3000) + '\n</resultat_navigateur>' },
      { role: 'user', content: '<resultat_commande>\n' + bigBody + '\n</resultat_commande>' },
      { role: 'assistant', content: 'Je relis le fichier et la page.' },
      { role: 'user', content: '<resultat_lecture>\nathena-read fichier="src/app.js"\nVERSION_FRAICHE\n</resultat_lecture>' },
      { role: 'user', content: '<resultat_navigateur>\nURL: https://example.com/2\nTitre: Page 2\nCONTENU_ACTUEL\n</resultat_navigateur>' },
    ];
    const charsAvant = JSON.stringify(hist).length;
    const elague = harness.elaguerHistoriqueOutils(hist);
    const charsApres = JSON.stringify(elague).length;
    const gainPct = Math.round((1 - charsApres / charsAvant) * 100);

    assert.ok(elague[1].content.includes('remplacée par une version plus récente'), 'ancienne lecture non dédupliquée');
    assert.ok(elague[2].content.includes('Ancien snapshot navigateur condensé'), 'ancien snapshot non condensé');
    assert.ok(elague[3].content.length < 6200, 'ancien retour commande non tronqué');
    assert.ok(elague[5].content.includes('VERSION_FRAICHE'), 'lecture récente altérée');
    assert.ok(elague[6].content.includes('CONTENU_ACTUEL'), 'snapshot récent altéré');
    assert.ok(gainPct >= 50, `gain attendu >= 50%, obtenu ${gainPct}%`);
    return `gain contexte -${gainPct}% (${charsAvant} → ${charsApres} chars)`;
  });

  // 2. Working Memory structurée
  await runEval('2. Structured Working Memory (objective, edits, tests, dead-ends)', () => {
    const cid = 'eval-wm-' + Date.now();
    harness.resetMemoireTravail(cid);
    harness.definirObjectif(cid, 'Corriger le calcul TVA dans billing.js et valider les tests unitaires');
    harness.enregistrerResultatsTour(cid, [
      { commande: 'athena-read fichier="src/billing.js"', ok: true, stdout: '...' },
      { commande: 'patch src/billing.js', ok: true, stdout: 'Patch appliqué' },
      { commande: 'athena-run chemin="tests/billing.test.js"', ok: false, stderr: 'AssertionError: expected 120 got 100' },
    ]);
    let block = harness.formaterMemoireTravail(cid);
    assert.ok(block.includes('<memoire_travail>'), 'balise manquante');
    assert.ok(block.includes('billing.js'), 'fichier modifié manquant');
    assert.ok(block.includes('Tests/vérifications en échec'), 'test échoué non suivi');
    assert.ok(block.includes('Pistes échouées'), 'hypothèse écartée non suivie');

    // Réussite du test -> bascule en passes
    harness.enregistrerResultatsTour(cid, [
      { commande: 'athena-run chemin="tests/billing.test.js"', ok: true, stdout: 'ok' },
    ]);
    block = harness.formaterMemoireTravail(cid);
    assert.ok(block.includes('Tests/vérifications réussis'), 'test réussi non promu');
    assert.ok(!block.includes('Tests/vérifications en échec'), 'test réussi resté en échec');
    harness.resetMemoireTravail(cid);
    return 'cycle échec → succès + nettoyage OK';
  });

  // 3. Détecteur de stagnation sémantique & escalade d'effort
  await runEval('3. Semantic Stagnation Detector & Temporary Effort Escalation', () => {
    const cid = 'eval-stag-' + Date.now();
    harness.resetMemoireTravail(cid);

    // Tour 1 : erreur initiale (pas encore stagnation)
    const t1 = harness.enregistrerResultatsTour(cid, [
      { commande: 'athena-run chemin="app.js"', ok: false, stderr: 'TypeError: Cannot read properties of undefined at C:\\proj\\app.js:42:10' },
    ]);
    assert.strictEqual(t1.stagnation, false);
    assert.strictEqual(harness.escaladeEffortActive(cid), false);

    // Tour 2 : même erreur sémantique à une autre ligne -> stagnation + boost effort !
    const t2 = harness.enregistrerResultatsTour(cid, [
      { commande: 'athena-run chemin="app.js"', ok: false, stderr: 'TypeError: Cannot read properties of undefined at C:\\proj\\app.js:58:4' },
    ]);
    assert.strictEqual(t2.stagnation, true);
    assert.strictEqual(t2.effortBoost, true);
    assert.ok(t2.alerte.includes('<alerte_stagnation>'), 'alerte stagnation absente');
    assert.strictEqual(harness.escaladeEffortActive(cid), true);
    assert.strictEqual(harness.escaladerEffort('low'), 'medium');
    assert.strictEqual(harness.escaladerEffort('medium'), 'high');
    assert.strictEqual(harness.escaladerEffort('high'), 'high');

    // Tour 3 : correction réussie -> reset automatique
    const t3 = harness.enregistrerResultatsTour(cid, [
      { commande: 'athena-run chemin="app.js"', ok: true, stdout: 'All tests passed' },
    ]);
    assert.strictEqual(t3.stagnation, false);
    assert.strictEqual(harness.escaladeEffortActive(cid), false);
    harness.resetMemoireTravail(cid);
    return 'détection x2 normalisée + boost medium→high + reset OK';
  });

  // 4. Protocole natif tool_calls + role:"tool"
  await runEval('4. Native tool_calls + role:"tool" Protocol (FC=true & FC=false)', () => {
    const tcs = [
      { id: 'call_abc1', type: 'function', function: { name: 'read_file', arguments: '{"fichier":"a.js"}' } },
    ];
    const toolMsgs = harness.construireMessagesOutils(tcs, [{ ok: true, stdout: 'const x = 1;' }]);
    assert.strictEqual(toolMsgs.length, 1);
    assert.strictEqual(toolMsgs[0].role, 'tool');
    assert.strictEqual(toolMsgs[0].tool_call_id, 'call_abc1');

    const convo = [
      { role: 'user', content: 'Lis a.js' },
      { role: 'assistant', content: '', tool_calls: tcs },
      toolMsgs[0],
    ];
    const fcOn = harness.normaliserMessagesNatifs(convo, true);
    assert.strictEqual(fcOn[1].tool_calls[0].id, 'call_abc1');
    assert.strictEqual(fcOn[2].role, 'tool');

    const fcOff = harness.normaliserMessagesNatifs(convo, false);
    assert.strictEqual(fcOff[1].tool_calls, undefined);
    assert.strictEqual(fcOff[2].role, 'user');

    // Sécurité : paire incomplète (assistant tool_calls sans role:tool) -> repli sûr sans 400
    const broken = [{ role: 'assistant', content: 'test', tool_calls: tcs }];
    const repaired = harness.normaliserMessagesNatifs(broken, true);
    assert.strictEqual(repaired[0].tool_calls, undefined);
    return 'FC=true natif, FC=false aplati, orphelin sécurisé';
  });

  // 5. AthenaStore & AthenaAPI
  await runEval('5. Reactive Store (AthenaStore) & Unified Client (AthenaAPI)', async () => {
    let notified = '';
    const unsub = store.subscribe('folder', (v) => { notified = v; });
    store.set('folder', 'C:\\Projets\\Demo');
    assert.strictEqual(store.get('folder'), 'C:\\Projets\\Demo');
    assert.strictEqual(notified, 'C:\\Projets\\Demo');
    unsub();

    // Test AthenaAPI dans un contexte global avec fetch mocké
    const calls = [];
    global.window = { AthenaStore: store };
    global.fetch = async (url, init) => {
      calls.push({ url, method: (init && init.method) || 'GET', body: init && init.body });
      return { ok: true, status: 200, json: async () => ({ ok: true, texte: 'hello', carte: '# MAP' }) };
    };
    const api = require(path.join(ROOT, 'docs', 'athena-api.js'));
    const rRead = await api.read('index.js', { debut: 1, fin: 20 });
    assert.strictEqual(rRead.ok, true);
    assert.ok(calls[0].url.includes('cwd=C%3A%5CProjets%5CDemo'), 'dossier actif non propagé');
    const rPatch = await api.patch('index.js', 'old', 'new');
    assert.strictEqual(rPatch.ok, true);
    const bodyPatch = JSON.parse(calls[1].body);
    assert.strictEqual(bodyPatch.dossier, 'C:\\Projets\\Demo');
    delete global.window;
    delete global.fetch;
    return 'AthenaStore + AthenaAPI (2 appels typés, cwd propagé)';
  });

  // 6. Post-edit syntax check & Sandbox patch/lint
  await runEval('6. Sandbox VFS Patch & Post-Edit Syntax Diagnostics', () => {
    const validSrc = 'function add(a, b) { return a + b; }\n';
    sandbox.vfs.write('eval_ok.js', validSrc);
    const readBack = sandbox.vfs.read('eval_ok.js');
    const txtBack = typeof readBack === 'string' ? readBack : (readBack && (readBack.contenu || readBack.texte) || validSrc);
    const okLint = sandbox.verifierSyntaxe('eval_ok.js', txtBack);
    assert.strictEqual(okLint.ok, true, 'JS valide rejeté');

    const badLint = sandbox.verifierSyntaxe('eval_bad.js', 'function broken( { return ;');
    assert.strictEqual(badLint.ok, false, 'JS invalide non détecté');

    const badJson = sandbox.verifierSyntaxe('cfg.json', '{"a": 1,}');
    assert.strictEqual(badJson.ok, false, 'JSON invalide non détecté');

    const pRes = sandbox.vfs.patch('eval_ok.js', 'return a + b;', 'return Number(a) + Number(b);');
    assert.strictEqual(pRes.ok, true);
    assert.ok(pRes.contenu.includes('Number(a)'));
    return 'lint JS/JSON + VFS patch OK';
  });

  // 7. Visionneuse Universelle (PDF Blob, CSV table, gros fichier 900L + délégation)
  await runEval('7. Universal File Viewer (PDF Blob, CSV, 900L incremental + delegation)', () => {
    const dom = new JSDOM(`<!doctype html><html><body>
      <span id="rside-code-crumb"></span>
      <button id="rside-code-preview"></button>
      <button id="rside-code-copy"></button>
      <button id="rside-code-dl"></button>
      <button id="rside-code-find-btn"></button>
      <div id="rside-code-findbar" hidden>
        <input id="rside-code-find-input" />
        <span id="rside-code-find-count"></span>
        <button id="rside-code-find-prev"></button>
        <button id="rside-code-find-next"></button>
        <button id="rside-code-find-close"></button>
      </div>
      <div id="rside-code-body"></div>
    </body></html>`, { url: 'http://localhost:3000/', runScripts: 'dangerously' });
    const w = dom.window;
    let blobCount = 0;
    w.URL.createObjectURL = () => 'blob:http://localhost:3000/mock-' + (++blobCount);
    w.URL.revokeObjectURL = () => {};
    w.eval(fs.readFileSync(path.join(ROOT, 'docs', 'file-viewer.js'), 'utf8'));

    const viewer = w.AthenaFileViewer;
    assert.ok(viewer && typeof viewer.renderUniversalFile === 'function');
    const deps = { icoSvg: () => w.document.createElement('span'), formater: () => w.document.createElement('div') };

    // 7a. PDF -> <embed type="application/pdf" src="blob:...">
    viewer.renderUniversalFile({
      nom: 'doc.pdf', chemin: 'doc.pdf', categorie: 'pdf', mime: 'application/pdf',
      data_url: 'data:application/pdf;base64,' + Buffer.from('%PDF-1.4\n').toString('base64'),
      contenu: 'Bonjour',
    }, deps);
    const emb = w.document.querySelector('#rside-code-body embed[type="application/pdf"]');
    assert.ok(emb && emb.getAttribute('src').startsWith('blob:'), 'PDF Blob embed absent');

    // 7b. CSV -> table
    viewer.renderUniversalFile({
      nom: 'data.csv', chemin: 'data.csv', categorie: 'csv', contenu: 'nom,score\nAlice,95\nBob,88',
    }, deps);
    assert.strictEqual(w.document.querySelectorAll('#rside-code-body table tbody tr').length, 2);

    // 7c. 900-line file -> fast first chunk + delegated click selection
    const tBig = Date.now();
    const bigSrc = Array.from({ length: 900 }, (_, i) => `const v${i} = ${i};`).join('\n');
    viewer.renderUniversalFile({ nom: 'big.js', chemin: 'big.js', langage: 'javascript', contenu: bigSrc }, deps);
    const renderMs = Date.now() - tBig;
    const firstRows = w.document.querySelectorAll('#rside-code-body .rside-code-row');
    assert.ok(firstRows.length >= 350, 'premier lot incrémental trop petit');
    firstRows[2].querySelector('.rside-code-ln').click();
    assert.ok(firstRows[2].classList.contains('is-selected'), 'sélection déléguée de ligne échouée');
    return `PDF blob + CSV 2 lignes + 900L rendu initial en ${renderMs} ms`;
  });

  const passed = results.filter((r) => r.ok).length;
  const total = results.length;
  const totalMs = results.reduce((s, r) => s + r.ms, 0);
  console.log(`\n=== SCORECARD: ${passed}/${total} PASS (${Math.round((passed / total) * 100)}%) en ${totalMs} ms ===\n`);
  process.exit(passed === total ? 0 : 1);
})();
