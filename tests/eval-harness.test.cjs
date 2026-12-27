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

  // 8. Unified Multi-Provider SSE Parser (OpenAI, Anthropic, <think> splitter)
  await runEval('8. Unified SSE Parser (OpenAI + Anthropic + <think> tag splitter)', () => {
    const sse = require(path.join(ROOT, 'docs', 'sse-parser.js'));
    const evOA = sse.parseSseLine('data: {"choices":[{"delta":{"reasoning_content":"step1","content":"ok"}}]}');
    assert.strictEqual(evOA.reasoning, 'step1');
    assert.strictEqual(evOA.content, 'ok');
    const evAn = sse.parseSseLine('data: {"type":"content_block_delta","delta":{"type":"thinking_delta","thinking":"plan"}}');
    assert.strictEqual(evAn.reasoning, 'plan');
    const evDone = sse.parseSseLine('data: [DONE]');
    assert.strictEqual(evDone.done, true);

    const sp = sse.createThinkSplitter();
    const a = sp.push('<thi');
    const b = sp.push('nk>raisonnement secret</thi');
    const c = sp.push('nk>Réponse finale');
    const f = sp.flush();
    assert.strictEqual((a.reasoning + b.reasoning + c.reasoning + f.reasoning), 'raisonnement secret');
    assert.strictEqual((a.content + b.content + c.content + f.content), 'Réponse finale');
    return 'OpenAI + Anthropic + <think> découpé en streaming OK';
  });

  // 9. Provider Adapters (Prompt Caching cache_control, parallel_tool_calls, Retry-After)
  await runEval('9. Provider Adapters (Prompt Caching + parallel_tool_calls + Retry-After)', () => {
    const adapters = require(path.join(ROOT, 'docs', 'provider-adapters.js'));
    const payload = {
      temperature: 0.7,
      tools: [{ type: 'function', function: { name: 'edit_file' } }],
      messages: [
        { role: 'system', content: 'STATIC\n\nVOLATILE' },
        { role: 'user', content: 'hello' },
      ],
    };
    adapters.applyPromptCaching(payload, { model: 'anthropic/claude-sonnet-4' }, 'openrouter', {
      staticPrefix: 'STATIC',
      volatileSuffix: 'VOLATILE',
    });
    adapters.normalizePayload(payload, { model: 'anthropic/claude-sonnet-4' }, 'openrouter');
    assert.strictEqual(payload.temperature, undefined, 'température non supprimée');
    assert.strictEqual(payload.parallel_tool_calls, true, 'parallel_tool_calls absent');
    assert.strictEqual(payload.prompt_cache_key, 'athena:anthropic/claude-sonnet-4');
    assert.ok(Array.isArray(payload.messages[0].content), 'blocs cache_control absents');
    assert.deepStrictEqual(payload.messages[0].content[0].cache_control, { type: 'ephemeral' });
    assert.strictEqual(payload.messages[0].content[1].text, 'VOLATILE');

    assert.strictEqual(adapters.parseRetryAfterMs('5'), 5000);
    const delay = adapters.computeRetryDelay({ retryAfter: '4' }, 0, false, () => 1000);
    assert.strictEqual(delay, 4250);
    assert.strictEqual(adapters.computeRetryDelay({ retryAfter: '90' }, 0, false, () => 1000), null);
    return 'cache_control ephemeral + prompt_cache_key + parallel_tool_calls + Retry-After OK';
  });

  // 10. System Prompt Builder (strict static prefix / volatile suffix split)
  await runEval('10. System Prompt Builder (Static Prefix + Volatile RepoMap/Memory Suffix)', () => {
    const pb = require(path.join(ROOT, 'docs', 'system-prompt-builder.js'));
    const p1 = pb.buildSystemPrompt({
      staticBase: 'RULES_STATIC',
      cwd: 'C:\\proj',
      repoMap: 'CARTE DU PROJET: app.js',
      projectMemory: 'Always run tests',
      workingMemory: '<memoire_travail>Objectif: fix</memoire_travail>',
    });
    const p2 = pb.buildSystemPrompt({
      staticBase: 'RULES_STATIC',
      cwd: 'C:\\proj',
      projectMemory: 'Always run tests',
      repoMap: 'CARTE DU PROJET: app.js, utils.js',
      workingMemory: '<memoire_travail>Objectif: fix2</memoire_travail>',
    });
    assert.strictEqual(p1.staticPrefix, p2.staticPrefix, 'le préfixe statique (base+cwd+ATHENA.md) doit rester strictement identique');
    assert.ok(p1.staticPrefix.includes('ATHENA.md') && p1.volatileSuffix.includes('CARTE DU PROJET'));
    assert.ok(p1.full.startsWith('RULES_STATIC'));
    return 'préfixe statique invariant (base+cwd+ATHENA.md) + suffixe volatil (RepoMap, WM) OK';
  });

  // 11. Agent Loop: Parallel Read-Only Tool Batching & Order Preservation
  await runEval('11. Parallel Read-Only Tool Batching (Promise.allSettled + sequential mutations)', async () => {
    const loop = require(path.join(ROOT, 'docs', 'agent-loop.js'));
    const items = [
      { id: 'r1', kind: 'athena-read' },
      { id: 'r2', kind: 'athena-grep' },
      { id: 'r3', kind: 'athena-list' },
      { id: 'w1', kind: 'athena-exec' },
      { id: 'r4', kind: 'athena-read' },
    ];
    const batches = loop.planToolBatches(items);
    assert.strictEqual(batches.length, 3);
    assert.strictEqual(batches[0].parallel, true);
    assert.strictEqual(batches[0].items.length, 3);
    assert.strictEqual(batches[1].parallel, false);
    assert.strictEqual(batches[2].parallel, true);

    let activeReads = 0;
    let maxConcurrentReads = 0;
    const res = await loop.executeToolBatches(items, async (it) => {
      if (it.kind.startsWith('athena-r') || it.kind === 'athena-grep' || it.kind === 'athena-list') {
        activeReads++;
        if (activeReads > maxConcurrentReads) maxConcurrentReads = activeReads;
        await new Promise((r) => setTimeout(r, 25));
        activeReads--;
      }
      return it.id;
    });
    assert.deepStrictEqual(res, ['r1', 'r2', 'r3', 'w1', 'r4']);
    assert.ok(maxConcurrentReads >= 3, 'les 3 lectures doivent tourner en parallèle (max=' + maxConcurrentReads + ')');
    return `3 lectures parallèles (concurrence=${maxConcurrentReads}) + mutation séquentielle + ordre préservé`;
  });

  // 12. Agent Loop: Self-Verify Gate (max 1 nudge) & Semantic Compaction Checkpoint
  await runEval('12. Self-Verify Gate & Progressive Semantic Compaction Checkpoint (75%)', () => {
    const loop = require(path.join(ROOT, 'docs', 'agent-loop.js'));
    loop.resetSelfVerify('c-gate');
    const wmNoTest = { fichiers_modifies: ['src/app.js'], tests: { passes: [], echoues: [] } };
    const g1 = loop.evaluateSelfVerifyGate('c-gate', wmNoTest, false);
    assert.strictEqual(g1.trigger, true, '1re tentative sans test doit déclencher la Self-Verify Gate');
    const g2 = loop.evaluateSelfVerifyGate('c-gate', wmNoTest, false);
    assert.strictEqual(g2.trigger, false, 'jamais plus d\'une relance par cycle');
    const g3 = loop.evaluateSelfVerifyGate('c-gate', { fichiers_modifies: ['src/app.js'], tests: { passes: ['node --test'], echoues: [] } }, true);
    assert.strictEqual(g3.trigger, false, 'muet après test réussi');

    assert.strictEqual(loop.shouldCompact(7600, 10000, 0.75), true);
    assert.strictEqual(loop.shouldCompact(5000, 10000, 0.75), false);
    const hist = [{ role: 'system', content: 'SYS' }];
    for (let i = 0; i < 12; i++) hist.push({ role: i % 2 === 0 ? 'user' : 'assistant', content: 'msg-' + i });
    const comp = loop.compactWithCheckpoint(hist, {
      objectif: 'Corriger le parser',
      fichiers_modifies: ['parser.js'],
      tests: { passes: ['test:parser'], echoues: [] },
    }, 6);
    assert.strictEqual(comp.compacted, true);
    assert.strictEqual(comp.messages[0].role, 'system');
    assert.ok(comp.messages[1].content.includes('<checkpoint_contexte>') && comp.messages[1].content.includes('parser.js'));
    assert.strictEqual(comp.messages.length, 8); // system + checkpoint + 6 recent
    return `Self-Verify Gate (1 relance max) + Compaction (${hist.length} → ${comp.messages.length} msgs)`;
  });

  // 13. Model Subagents (spawn_subagent tool + parallel batching + NDJSON streaming)
  await runEval('13. Model Subagents (spawn_subagent tool + parallel batching + NDJSON jeton/final)', async () => {
    const loop = require(path.join(ROOT, 'docs', 'agent-loop.js'));
    assert.strictEqual(loop.isReadOnlyTool('athena-subagent'), true, 'athena-subagent doit être parallélisable');
    assert.strictEqual(loop.isReadOnlyTool('spawn_subagent'), true);
    const batches = loop.planToolBatches([
      { kind: 'athena-subagent', role: 'research' },
      { kind: 'athena-subagent', role: 'reviewer' },
    ]);
    assert.strictEqual(batches.length, 1);
    assert.strictEqual(batches[0].parallel, true);

    // Mock NDJSON /api/chat stream for AthenaOrchestrator.spawnSubagent
    const dom = new JSDOM('<!doctype html><html><body><div id="rside-agents-list"></div><span id="rside-agents-count">0</span><div id="rside-tasks-list"></div><span id="rside-tasks-count">0</span><button id="btn-sidebar-droite" type="button"></button></body></html>', { url: 'http://localhost:3000/', runScripts: 'dangerously' });
    const w = dom.window;
    w.fetch = async () => {
      const enc = new TextEncoder();
      const lines = [
        JSON.stringify({ type: 'jeton', canal: 'reponse', texte: 'Analyse ' }) + '\n',
        JSON.stringify({ type: 'jeton', canal: 'reponse', texte: 'complète.' }) + '\n',
        JSON.stringify({ type: 'final', reponse: 'Analyse complète.', modele: 'test-model' }) + '\n',
      ];
      let idx = 0;
      return {
        ok: true,
        status: 200,
        body: {
          getReader: () => ({
            read: async () => idx < lines.length
              ? { done: false, value: enc.encode(lines[idx++]) }
              : { done: true, value: undefined },
          }),
        },
      };
    };
    w.eval(fs.readFileSync(path.join(ROOT, 'docs', 'orchestrator.js'), 'utf8'));
    const res = await w.AthenaOrchestrator.spawnSubagent('reviewer', 'Audite auth.js', { fromModel: true });
    assert.strictEqual(res.status, 'done');
    assert.strictEqual(res.output, 'Analyse complète.');
    assert.strictEqual(res.fromModel, true);
    assert.strictEqual(w.document.getElementById('rside-agents-count').textContent, '1');
    return 'spawn_subagent NDJSON + parallélisme + sidebar sync OK';
  });

  // 14. Token Optimization: Lazy Tool Schemas + FC-Compact Prompt + KV-Cache Static Prefix
  await runEval('14. Token Optimization: Lazy Tool Schemas & FC-Compact KV-Cache Prompt', () => {
    const adapters = require(path.join(ROOT, 'docs', 'provider-adapters.js'));
    const pb = require(path.join(ROOT, 'docs', 'system-prompt-builder.js'));
    const allTools = [
      'exec', 'read_file', 'grep', 'list_dir', 'write_file', 'patch_file',
      'run_file', 'browser', 'revert_checkpoint', 'delegate_research',
      'delete_file', 'move_file', 'edit_file', 'spawn_subagent',
    ].map((name) => ({ type: 'function', function: { name, description: 'desc ' + name, parameters: { type: 'object', properties: {} } } }));

    const convTools = adapters.selectToolSchemas(allTools, [{ role: 'user', content: 'bonjour !' }], { toolsNeeded: false });
    assert.strictEqual(convTools.length, 0, 'mode conversationnel pur doit envoyer 0 schéma');

    const coreTools = adapters.selectToolSchemas(allTools, [{ role: 'user', content: 'corrige le bug dans auth.js' }], { toolsNeeded: true });
    assert.ok(coreTools.length <= 8, 'core coding doit rester compact (<=8 outils, obtenu ' + coreTools.length + ')');
    assert.ok(!coreTools.some((t) => t.function.name === 'browser'), 'browser ne doit pas être injecté sans mention web');

    const webTools = adapters.selectToolSchemas(allTools, [{ role: 'user', content: 'ouvre https://example.com dans le navigateur et clique' }], { toolsNeeded: true });
    assert.ok(webTools.some((t) => t.function.name === 'browser'), 'browser doit être activé sur requête web');

    const subTools = adapters.selectToolSchemas(allTools, [{ role: 'user', content: 'lance 2 sous-agents en parallèle pour auditer' }], { toolsNeeded: true });
    assert.ok(subTools.some((t) => t.function.name === 'spawn_subagent'), 'spawn_subagent doit être activé sur demande de délégation');

    const longLegacyBase = 'BASE_SYSTEM_PROMPT ' + 'BLOC_MARKDOWN_FENCE_DOC_'.repeat(120);
    const builtFallback = pb.buildSystemPrompt({
      staticBase: longLegacyBase,
      cwd: 'C:\\proj',
      projectMemory: 'Regle projet',
      repoMap: 'src/a.js\nsrc/b.js',
      workingMemory: '<memoire>WM</memoire>',
      nativeTools: false,
    });
    const builtNative = pb.buildSystemPrompt({
      staticBase: longLegacyBase,
      cwd: 'C:\\proj',
      projectMemory: 'Regle projet',
      repoMap: 'src/a.js\nsrc/b.js',
      workingMemory: '<memoire>WM2</memoire>',
      nativeTools: true,
    });
    assert.ok(builtNative.full.length < builtFallback.full.length * 0.5, 'mode fc natif doit réduire la taille système de >50%');
    assert.strictEqual(builtNative.staticPrefix, pb.buildSystemPrompt({
      staticBase: longLegacyBase,
      cwd: 'C:\\proj',
      projectMemory: 'Regle projet',
      repoMap: 'AUTRE_MAP',
      workingMemory: '<memoire>AUTRE_WM</memoire>',
      nativeTools: true,
    }).staticPrefix, 'staticPrefix doit être strictement identique octet par octet pour le KV-Cache');
    return `schemas ${allTools.length}→${coreTools.length} (conv=0), prompt natif -${Math.round((1 - builtNative.full.length / builtFallback.full.length) * 100)}%`;
  });

  // 15. Token Optimization: Read-File Hash Cache + Top-K Repo Map Filtering
  await runEval('15. Token Optimization: Read-File Hash Cache & Top-K Repo Map', () => {
    const H = require(path.join(ROOT, 'docs', 'harness-pruner.js'));
    const cid = 'eval-cache-' + Date.now();
    const body = Array.from({ length: 80 }, (_, i) => `${i + 1}: const line${i} = ${i};`).join('\n');

    const r1 = H.verifierCacheLecture(cid, 'docs/api-shim.js', 1, 80, body, 1);
    assert.strictEqual(r1.hit, false, '1re lecture = cache miss');
    const r2 = H.verifierCacheLecture(cid, 'docs/api-shim.js', 1, 80, body, 3);
    assert.strictEqual(r2.hit, true, '2e lecture identique = cache hit');
    assert.ok(r2.message.length < body.length * 0.15, 'message cache hit ultra-compact');

    // Auto-invalidation après écriture/patch via enregistrerResultatsTour
    H.enregistrerResultatsTour(cid, [{ type: 'write', ok: true, commande: 'enregistrer docs/api-shim.js', meta: { chemin: 'docs/api-shim.js' } }]);
    const r3 = H.verifierCacheLecture(cid, 'docs/api-shim.js', 1, 80, body, 4);
    assert.strictEqual(r3.hit, false, 'écriture doit invalider automatiquement le cache lecture');

    // Top-K Repo Map
    const bigMap = [
      'Carte du projet (50 fichiers) :',
      ...Array.from({ length: 40 }, (_, i) => `- src/module_${i}.js : export fn${i}`),
      '- docs/sse-parser.js : parseSseStream, extractDelta',
      '- docs/provider-adapters.js : selectToolSchemas, buildPayload',
    ].join('\n');
    const filtered = H.filtrerRepoMap(bigMap, 'corrige sse-parser et selectToolSchemas', { maxLignes: 10, maxChars: 900 });
    assert.ok(filtered.length < bigMap.length * 0.5, 'Repo Map filtrée doit être >50% plus petite');
    assert.ok(filtered.includes('sse-parser.js') && filtered.includes('provider-adapters.js'), 'fichiers pertinents préservés en tête');
    return `cache hit -${Math.round((1 - r2.message.length / body.length) * 100)}%, repoMap ${bigMap.length}→${filtered.length} chars`;
  });

  // 16. Token Optimization: Rolling Tool Result Condenser + AthenaConvoStore
  await runEval('16. Rolling Tool Result Condenser & AthenaConvoStore (persistance/FTS)', async () => {
    const H = require(path.join(ROOT, 'docs', 'harness-pruner.js'));
    const Store = require(path.join(ROOT, 'docs', 'conversation-store.js'));

    const bigTurn = [
      'commande: athena-read fichier="docs/chat-demo.js"',
      'succes: oui',
      'code: 0',
      'stdout:',
      'const x = 1;\n'.repeat(200),
    ].join('\n');
    const condensed = H.condenserAncienResultatOutil(bigTurn, 1);
    assert.ok(condensed.length < bigTurn.length * 0.2, 'condensation doit réduire >80% des vieux résultats');
    assert.ok(condensed.includes('OK') && condensed.includes('chat-demo.js'), 'doit préserver le reçu factuel');

    // AthenaConvoStore: normalisation + quota pruning + recherche FTS
    const norm = Store.normaliserConversations([
      null,
      { id: 'c1', titre: 'Bug SSE', messages: [{ role: 'user', content: 'stream bloqué' }, null], maj: 100 },
      { id: 'c2', titre: 'Autre', messages: [{ role: 'user', content: 'hello' }], maj: 50, epingle: true },
      { id: 'c3', titre: 'Vieille', messages: [{ role: 'user', content: 'ancien test' }], maj: 10 },
    ]);
    assert.strictEqual(norm.length, 3);
    assert.strictEqual(norm[0].messages.length, 1);

    // Simulation quota saturé au 1er essai, OK après élagage de la plus vieille non épinglée (c3)
    const mem = new Map();
    let calls = 0;
    const fakeStorage = {
      setItem(k, v) {
        if (k === 'convos') {
          calls++;
          if (calls === 1) throw new Error('QuotaExceededError');
        }
        mem.set(k, v);
      },
      getItem(k) { return mem.get(k) || null; },
    };
    const pRes = Store.persisterConversations({
      cleCourante: 'cur',
      cleConvos: 'convos',
      idConversation: 'c1',
      convosTries: norm,
      storage: fakeStorage,
      tauriStorage: null,
    });
    assert.strictEqual(pRes.ok, true);
    assert.deepStrictEqual(pRes.victimes, ['c3'], 'doit sacrifier c3 (plus vieille non épinglée), jamais c1 ni c2 épinglée');

    const hits = await Store.rechercherConversations(norm, 'bug sse', 5);
    assert.strictEqual(hits.length, 1);
    assert.strictEqual(hits[0].id, 'c1');
    return `condenser ${bigTurn.length}→${condensed.length} chars, store pruning + FTS OK`;
  });

  // 17. Dynamic Live Provider Discovery (OpenRouter + Groq /models -> live ctx, efforts, fc, filtering)
  await runEval('17. Dynamic Live Provider Discovery (ANY API key -> models, ctx, efforts, fc)', async () => {
    const D = require(path.join(ROOT, 'docs', 'provider-discovery.js'));
    const fakeFetch = async (url) => {
      if (url.includes('openrouter.ai')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            data: [
              { id: 'anthropic/claude-sonnet-4', name: 'Anthropic: Claude Sonnet 4', context_length: 200000, supported_parameters: ['tools', 'reasoning'], pricing: { prompt: '0.000003', completion: '0.000015' }, architecture: { modality: 'text+image->text' } },
              { id: 'meta-llama/llama-3.3-70b-instruct:free', name: 'Llama 3.3 70B', context_length: 131072, supported_parameters: ['tools'], pricing: { prompt: '0', completion: '0' }, architecture: { modality: 'text->text' } },
              { id: 'openai/text-embedding-3-large', name: 'Embedding', context_length: 8192, architecture: { modality: 'text->embeddings' } },
            ],
          }),
        };
      }
      if (url.includes('api.groq.com')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            data: [
              { id: 'deepseek-r1-distill-llama-70b', context_window: 131072 },
              { id: 'whisper-large-v3', context_window: 0 },
            ],
          }),
        };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    };
    const res = await D.decouvrirTousModeles({
      providers: {
        openrouter: { base: 'https://openrouter.ai/api/v1' },
        groq: { base: 'https://api.groq.com/openai/v1' },
        openai: { base: 'https://api.openai.com/v1' },
      },
      keyFor: (pk) => (pk === 'openrouter' ? 'sk-or-test' : (pk === 'groq' ? 'gsk_test' : '')),
      baseFor: (p) => p.base || '',
      realFetch: fakeFetch,
      force: true,
    });
    assert.strictEqual(res.byProvider.openrouter.length, 2, 'embedding doit être filtré sur OpenRouter');
    const claude = res.byProvider.openrouter.find((m) => m.model === 'anthropic/claude-sonnet-4');
    assert.ok(claude && claude.ctx === 200000 && claude.fc === true && Array.isArray(claude.efforts), 'Claude Sonnet 4 live ctx/fc/efforts');
    const llama = res.byProvider.openrouter.find((m) => m.model.includes('llama-3.3-70b'));
    assert.ok(llama && llama.free === true && llama.efforts === null, 'Llama 3.3 free + non-raisonneur');
    assert.strictEqual(res.byProvider.groq.length, 1, 'whisper doit être filtré sur Groq');
    assert.ok(Array.isArray(res.byProvider.groq[0].efforts), 'deepseek-r1 Groq doit activer efforts');
    assert.strictEqual(res.byProvider.openai, undefined, 'provider sans clé ne doit pas être interrogé');
    return `OpenRouter(2 live, 1 filtré) + Groq(1 live, 1 filtré) + ctx/fc/efforts OK`;
  });

  // 18. Autonomous Multi-Turn Subagents (isolated tools, async mode, checkSubagent, no recursion)
  await runEval('18. Autonomous Multi-Turn Subagents (isolated tools, async, no recursion)', async () => {
    const adapters = require(path.join(ROOT, 'docs', 'provider-adapters.js'));
    const allTools = ['exec', 'read_file', 'grep', 'list_dir', 'write_file', 'edit_file', 'run_file', 'spawn_subagent', 'check_subagent']
      .map((name) => ({ type: 'function', function: { name, parameters: { type: 'object', properties: {} } } }));
    const ro = adapters.selectToolSchemas(allTools, [], { toolsNeeded: true, subagentToolsMode: 'readonly' });
    assert.deepStrictEqual(ro.map((t) => t.function.name).sort(), ['grep', 'list_dir', 'read_file']);
    const full = adapters.selectToolSchemas(allTools, [], { toolsNeeded: true, subagentToolsMode: 'full' });
    assert.ok(!full.some((t) => t.function.name === 'spawn_subagent'), 'un sous-agent ne doit jamais pouvoir spawner récursivement');

    const dom = new JSDOM('<!doctype html><html><body><div id="rside-agents-list"></div><span id="rside-agents-count">0</span><div id="rside-tasks-list"></div><span id="rside-tasks-count">0</span><button id="btn-sidebar-droite" type="button"></button></body></html>', { url: 'http://localhost:3000/', runScripts: 'dangerously' });
    const w = dom.window;
    let chatTurn = 0;
    let readCalls = 0;
    w.fetch = async (url) => {
      if (String(url).startsWith('/api/read')) {
        readCalls++;
        return { ok: true, status: 200, json: async () => ({ ok: true, texte: '1: const SECRET = 42;' }) };
      }
      chatTurn++;
      const enc = new TextEncoder();
      const lines = chatTurn === 1
        ? [JSON.stringify({ type: 'final', reponse: '', tool_calls: [{ id: 'tc1', type: 'function', function: { name: 'read_file', arguments: '{"fichier":"app.js"}' } }] }) + '\n']
        : [JSON.stringify({ type: 'final', reponse: 'Rapport vérifié : SECRET=42 trouvé dans app.js.' }) + '\n'];
      let idx = 0;
      return {
        ok: true,
        status: 200,
        body: {
          getReader: () => ({
            read: async () => idx < lines.length
              ? { done: false, value: enc.encode(lines[idx++]) }
              : { done: true, value: undefined },
          }),
        },
      };
    };
    w.eval(fs.readFileSync(path.join(ROOT, 'docs', 'orchestrator.js'), 'utf8'));
    const asyncItem = w.AthenaOrchestrator.spawnSubagentAsync('research', 'Inspecte app.js', { fromModel: true });
    assert.ok(asyncItem && asyncItem.id && asyncItem.status === 'running', 'mode async doit retourner immédiatement running');
    const checked = await w.AthenaOrchestrator.checkSubagent(asyncItem.id, true);
    assert.strictEqual(checked.ok, true);
    assert.strictEqual(readCalls, 1, 'le sous-agent a réellement exécuté read_file en isolation');
    assert.strictEqual(chatTurn, 2, 'mini-boucle 2 tours exécutée');
    assert.ok(checked.stdout.includes('SECRET=42'), 'rapport final transmis à l\'orchestrateur');
    return `async non-bloquant + mini-boucle 2 tours + read_file isolé + 0 récursion OK`;
  });

  // 19. Working/Write Indicator + Retractable Tool Groups (no tool icons) + Diagnostics
  await runEval('19. Working↔Write Indicator, Retractable Tool Groups (no icons) & HealthReport', () => {
    const dom = new JSDOM('<!doctype html><html data-theme="dark"><body><div id="msgs"></div><button id="ok-btn" type="button">OK</button></body></html>', { url: 'http://localhost:3000/', runScripts: 'dangerously' });
    const w = dom.window;
    w.eval(fs.readFileSync(path.join(ROOT, 'docs', 'agent-working.js'), 'utf8'));
    w.eval(fs.readFileSync(path.join(ROOT, 'docs', 'button-guard.js'), 'utf8'));

    w.AthenaWorking.setActive(true);
    assert.strictEqual(w.AthenaWorking.getLabel(), 'working');
    w.AthenaWorking.setLabel('write');
    assert.strictEqual(w.AthenaWorking.getLabel(), 'write');
    const lblEl = w.document.querySelector('#athena-agent-working .bui-agent-thinking-label');
    assert.strictEqual(lblEl && lblEl.textContent, 'write');
    w.AthenaWorking.setActive(false);
    assert.strictEqual(w.AthenaWorking.getLabel(), 'working', 'doit revenir à working à l\'arrêt');

    const rep = w.__athenaHealthReport();
    assert.strictEqual(rep.ok, true);
    assert.strictEqual(rep.buttons.missingType.length, 0);

    const css = fs.readFileSync(path.join(ROOT, 'design', 'athena-demo.css'), 'utf8');
    assert.ok(css.includes('.athena-tool-group-summary'), 'CSS .athena-tool-group-summary présent');
    assert.ok(css.includes('.athena-tool-group .outil-ico') && css.includes('display: none !important'), 'icônes outils masquées');
    const html = fs.readFileSync(path.join(ROOT, 'docs', 'index.html'), 'utf8');
    assert.ok(!html.includes('btn-focus-chat'), '#btn-focus-chat bien supprimé');
    assert.ok(!html.includes('btn-retract-composeur'), '#btn-retract-composeur bien supprimé');
    return 'write↔working + .athena-tool-group sans icône + HealthReport OK';
  });

  // 20. Guardrails A-G (JSON repair, Pre-Flight Linter, Fuzzy Patch ±10L, Auto-Context, Recency Anchor, XML Recovery, Middle Truncation)
  await runEval('20. Harness Guardrails A-G (Auto-Repair, Pre-Flight, Fuzzy ±10L, Recency, XML Recovery)', () => {
    const gr = require(path.join(ROOT, 'docs', 'harness-guardrails.js'));
    const adapters = require(path.join(ROOT, 'docs', 'provider-adapters.js'));

    // A: JSON repair + validation
    const rep = gr.parseAndValidateToolArgs('edit_file', '```json\n{"chemin":"a.js","old_string":"x","new_string":"y",}\n```');
    assert.strictEqual(rep.ok, true);
    assert.strictEqual(rep.repaired, true);
    assert.strictEqual(rep.args.path, 'a.js');
    const bad = gr.parseAndValidateToolArgs('write_file', '{"chemin":"C:/Users/.../x.js","contenu":"hi"}');
    assert.strictEqual(bad.ok, false);
    assert.ok(bad.error.includes('...'));

    // A: Windows shell pre-flight
    const lWin = gr.lintShellCommand('which node', true);
    assert.strictEqual(lWin.severity, 'warn');
    assert.ok(lWin.hint.includes('Get-Command'));

    // B: Read-Before-Edit + Fuzzy patch ±10L
    gr.markFileRead('c-eval', 'src/app.js');
    assert.strictEqual(gr.wasFileRead('c-eval', 'src/app.js'), true);
    assert.strictEqual(gr.wasFileRead('c-eval', 'src/other.js'), false);
    const srcCode = Array.from({ length: 25 }, (_, i) => 'const line' + (i + 1) + ' = ' + (i + 1) + ';').join('\n');
    const ctx = gr.findClosestPatchContext(srcCode, 'const line12 = 999;', 4);
    assert.ok(ctx.includes('12: const line12 = 12;'));

    // C + E: Auto-Context + Recency Anchor
    const pack = gr.buildAutoContextPack({ os: 'Windows', shell: 'PowerShell 5.1', cwd: 'C:\\proj' });
    assert.ok(pack.includes('<contexte_environnement>'));
    assert.strictEqual(gr.buildRecencyAnchor({ objectif: 'Fix' }, 4), '');
    const anc = gr.buildRecencyAnchor({ objectif: 'Fix' }, 7, [{ title: 'Verify', status: 'pending' }]);
    assert.ok(anc.includes('<objectif_actif>') && anc.includes('Verify'));

    // F: Model profiles + XML recovery
    const prof = adapters.getModelProfile({ model: 'nvidia/nemotron-3.5-lightning-30b-a3b' }, 'nvidia');
    assert.strictEqual(prof.family, 'reasoning_open');
    const rec = gr.extractFallbackToolCalls('OK\n<tool_call>{"name":"list_dir","arguments":{"chemin":"."}}</tool_call>');
    assert.strictEqual(rec.calls.length, 1);
    assert.strictEqual(rec.calls[0].name, 'list_dir');

    // G: Middle truncation + hints
    const big = Array.from({ length: 100 }, (_, i) => 'L' + (i + 1)).join('\n');
    const trunc = gr.middleTruncateLines(big, 15, 25);
    assert.ok(trunc.includes('L1') && trunc.includes('L100') && trunc.includes('60 lignes masquées'));
    return 'A-G guardrails (repair, pre-flight, fuzzy ±10L, recency, profiles, XML, middle-trunc) OK';
  });

  // 21. Clean Models: No Pollinations, No Auto, Clean NVIDIA Filter, Provider Grouping & Chevron >
  await runEval('21. Clean Models (0 Pollinations, 0 Auto, Verified NVIDIA Filter, Chevron >)', () => {
    const disc = require(path.join(ROOT, 'docs', 'provider-discovery.js'));
    assert.strictEqual(disc.estModeleChat('google/gemma-3-12b-it', null, 'nvidia'), false, '404 NVIDIA filtré');
    assert.strictEqual(disc.estModeleChat('nvidia/nemotron-3-ultra-550b-a55b', null, 'nvidia'), false, '404 NVIDIA filtré');
    assert.strictEqual(disc.estModeleChat('nvidia/llama-3.1-nemoguard-8b-topic-control', null, 'nvidia'), false, 'guard filtré');
    assert.strictEqual(disc.estModeleChat('nvidia/nemotron-3.5-lightning-30b-a3b', null, 'nvidia'), true, 'modèle NVIDIA valide conservé');

    const shimSrc = fs.readFileSync(path.join(ROOT, 'docs', 'api-shim.js'), 'utf8');
    assert.ok(!shimSrc.includes("provider: 'pollinations'"), 'aucun modèle pollinations dans MODELS');
    const hudSrc = fs.readFileSync(path.join(ROOT, 'docs', 'hud-models.js'), 'utf8');
    assert.ok(hudSrc.includes('LABELS_FOURNISSEURS'), 'classement par fournisseur actif (hud-models.js)');
    const css = fs.readFileSync(path.join(ROOT, 'design', 'athena-demo.css'), 'utf8');
    assert.ok(/\.athena-tool-group-chev\s*\{[\s\S]*?transform:\s*rotate\(0deg\)/.test(css), 'chevron groupe outils fermé = 0deg (>)');
    assert.ok(/\.athena-tool-group\[open\]\s*>\s*\.athena-tool-group-summary\s+\.athena-tool-group-chev\s*\{[\s\S]*?transform:\s*rotate\(90deg\)/.test(css), 'chevron groupe outils ouvert = 90deg (v)');
    return '0 pollinations, 0 auto, filtre NVIDIA 404/non-chat, classement fournisseur & chevron > OK';
  });

  // 22. Level-2 Harness (outlineFile, multiEditAtomic, Compiler Diagnostics, Fast/Deep Routing, Checkpoints, Lessons, Factuality Gate, Modular CSS)
  await runEval('22. Level-2 Harness (1-6) & Modular CSS Partials (anti-flicker)', () => {
    const v2 = require(path.join(ROOT, 'docs', 'harness-v2.js'));
    const syms = v2.outlineFile('export function foo() {}\nclass Bar {}', 'a.ts');
    assert.strictEqual(syms.length, 2);
    const bad = v2.multiEditAtomic('a\nb\n', [{ target: 'a', replacement: 'A' }, { target: 'Z', replacement: 'X' }]);
    assert.strictEqual(bad.ok, false);
    assert.strictEqual(bad.content, 'a\nb\n', 'rollback atomique');
    const diags = v2.parseCompilerDiagnostics('docs/x.js(10,2): error TS2304: Cannot find name foo.');
    assert.strictEqual(diags.length, 1);
    assert.strictEqual(v2.routeEffortForTurn('bonjour', {}, 'high', ['low', 'medium', 'high']).effort, 'low');
    v2.beginTurnCheckpoint('c22', 1);
    v2.snapshotFileBeforeEdit('c22', 'x.js', 'orig');
    assert.strictEqual(v2.popTurnCheckpoint('c22').files['x.js'], 'orig');
    v2.recordProjectLesson('proj22', 'Toujours exécuter sync-design');
    assert.ok(v2.formatProjectLessons('proj22').includes('sync-design'));
    v2.resetFactualityGate('c22');
    const fg = v2.evaluateFactualityGate('c22', 'Tous les tests passent !', { tests: { passes: [], echoues: ['test1'] }, fichiers_modifies: [] });
    assert.strictEqual(fg.contradiction, true);
    const parts = fs.readdirSync(path.join(ROOT, 'design', 'parts')).filter((f) => f.endsWith('.css'));
    assert.ok(parts.length >= 7, 'CSS découpé en 7 partiels modulaires');
    return `L2(1-6) + ${parts.length} partiels CSS modulaires OK`;
  });

  // 23. Modular api-shim (Registry, Prompts, Compaction, Transport) + Unrestricted Prompt + Live Plan Checklist UI
  await runEval('23. Modular api-shim, Unrestricted Prompt & Live Plan Checklist UI', () => {
    const reg = require(path.join(ROOT, 'docs', 'api-registry.js'));
    const prm = require(path.join(ROOT, 'docs', 'api-prompts.js'));
    const cmp = require(path.join(ROOT, 'docs', 'api-compaction.js'));
    const trp = require(path.join(ROOT, 'docs', 'api-transport.js'));
    const pb = require(path.join(ROOT, 'docs', 'system-prompt-builder.js'));
    const pa = require(path.join(ROOT, 'docs', 'provider-adapters.js'));
    const toolsMod = require(path.join(ROOT, 'docs', 'api-tools.js'));
    const planUi = require(path.join(ROOT, 'docs', 'plan-ui.js'));

    // Modularity: api-shim.js trimmed >55% (3770L -> ~1550L) via 5 dedicated modules
    const shimLines = fs.readFileSync(path.join(ROOT, 'docs', 'api-shim.js'), 'utf8').split(/\r?\n/).length;
    assert.ok(shimLines < 1700, 'api-shim.js modulaire < 1700 lignes (got ' + shimLines + ')');

    // Unrestricted prompt & update_plan always exposed
    assert.ok(!/réserve\s+`?spawn_subagent`?/i.test(pb.NATIVE_FC_DIRECTIVE), 'aucune bride artificielle sur spawn_subagent');
    assert.ok(pb.NATIVE_FC_DIRECTIVE.includes('update_plan'), 'directive FC mentionne update_plan');
    assert.ok(prm.ATHENA_SYSTEM_GENERAL.includes('update_plan'), 'prompt général mentionne update_plan');
    const selectedTools = pa.selectToolSchemas(toolsMod.OUTILS_SCHEMA, [{ role: 'user', content: 'salut' }], { toolsNeeded: true });
    assert.ok(selectedTools.some((t) => t.function && t.function.name === 'update_plan'), 'update_plan toujours inclus dans CORE_TOOLS');

    // Registry, Compaction, Transport helpers
    assert.strictEqual(prm.langueDemande([{ role: 'user', content: 'Hello, explain how TCP works' }]), 'anglais');
    assert.strictEqual(cmp.jetonsEstimes([{ content: '123456' }]), 6);
    assert.ok(trp.delaiBackoff(0, false) >= 2000 && trp.delaiBackoff(0, true) >= 500);
    assert.ok(Array.isArray(reg.OR_TRIO) && reg.OR_TRIO.length >= 2);

    // Live Plan Checklist UI rendering (done / in_progress / pending)
    const dom = new JSDOM('<!doctype html><html><body><main><form id="form"></form></main></body></html>');
    const prevDoc = global.document;
    global.document = dom.window.document;
    try {
      const steps = planUi.renderPlan([
        '[x] Deep audit CSS, JS monoliths & flicker bugs',
        '[-] Modularize CSS & split large JS modules',
        '[ ] Verify doctor, bench, Rust, E2E CDP & push',
      ]);
      assert.strictEqual(steps.length, 3);
      assert.strictEqual(steps[0].status, 'done');
      assert.strictEqual(steps[1].status, 'in_progress');
      assert.strictEqual(steps[2].status, 'pending');
      const card = dom.window.document.getElementById('athena-plan-card');
      assert.ok(card && card.hidden === false, 'carte Live Plan visible');
      assert.strictEqual(card.querySelectorAll('.athena-plan-step').length, 3);
      assert.strictEqual(card.querySelectorAll('.athena-plan-dot').length, 4, 'grille 2x2 points animés pour in_progress');
      planUi.clearPlan();
      assert.strictEqual(card.hidden, true, 'clearPlan masque proprement la carte');
    } finally {
      global.document = prevDoc;
    }
    return `api-shim=${shimLines}L + 4 modules + update_plan CORE + Live Plan Checklist UI OK`;
  });

  // 24. Open-Weight Local PC (Ollama / LM Studio) & Cloud Custom Endpoint Discovery + Grouping
  await runEval('24. Open-Weight Models (Ollama, LM Studio & Cloud vLLM/RunPod)', async () => {
    const reg = require(path.join(ROOT, 'docs', 'api-registry.js'));
    const disc = require(path.join(ROOT, 'docs', 'provider-discovery.js'));
    const hud = require(path.join(ROOT, 'docs', 'hud-models.js'));

    const providers = reg.creerProviders(() => 'medium');
    assert.ok(providers.ollama && providers.ollama.local && providers.ollama.noKeyRequired, 'provider ollama local sans clé');
    assert.ok(providers.lmstudio && providers.lmstudio.local && providers.lmstudio.noKeyRequired, 'provider lmstudio local sans clé');
    assert.ok(providers.custom && providers.custom.noKeyRequired, 'provider custom cloud open-weight');

    const keysMap = {
      ollama_url: 'http://127.0.0.1:11434',
      custom_url: 'https://gpu.example.com/v1',
      custom_model: 'Qwen/Qwen3-32B',
    };
    const keyFor = (k) => keysMap[k] || '';
    const baseFor = (p) => {
      if (!p) return '';
      let u = p.base || (p.baseKey ? (keyFor(p.baseKey) || p.defaultBase || '') : '');
      u = String(u).trim().replace(/\/+$/, '');
      if (u && p.local && !/\/v1$/i.test(u)) u += '/v1';
      return u;
    };

    const res = await disc.decouvrirTousModeles({
      providers,
      keyFor,
      baseFor,
      force: true,
      realFetch: async (url) => {
        if (String(url).includes('11434/v1/models')) {
          return { ok: true, status: 200, json: async () => ({ data: [{ id: 'qwen3:14b' }, { id: 'deepseek-r1:8b' }] }) };
        }
        return { ok: false, status: 404, json: async () => ({}) };
      },
    });
    assert.ok(Array.isArray(res.byProvider.ollama) && res.byProvider.ollama.length === 2, '2 modèles Ollama locaux découverts');
    assert.strictEqual(res.byProvider.ollama[0].local, true, 'drapeau local=true sur Ollama');
    assert.ok(Array.isArray(res.byProvider.custom) && res.byProvider.custom[0].model === 'Qwen/Qwen3-32B', 'fallback custom_model cloud synthétisé');

    const grouped = hud.grouperParFournisseur([
      { id: 'ollama:qwen3:14b', model: 'qwen3:14b', name: 'qwen3:14b', providerKey: 'ollama', local: true, up: true, chat: true },
      { id: 'custom:Qwen/Qwen3-32B', model: 'Qwen/Qwen3-32B', name: 'Qwen3-32B', providerKey: 'custom', local: false, up: true, chat: true },
    ], '');
    assert.strictEqual(grouped.sections[0].providerKey, 'ollama');
    assert.strictEqual(grouped.sections[0].label, 'Ollama (Local PC)');
    assert.strictEqual(grouped.sections[1].providerKey, 'custom');
    assert.strictEqual(grouped.sections[1].label, 'Open-Weight (Cloud / Serveur)');
    return 'Ollama local + LM Studio + Cloud Open-Weight (vLLM/RunPod + fallback manuel) OK';
  });

  const passed = results.filter((r) => r.ok).length;
  const total = results.length;
  const totalMs = results.reduce((s, r) => s + r.ms, 0);
  console.log(`\n=== SCORECARD: ${passed}/${total} PASS (${Math.round((passed / total) * 100)}%) en ${totalMs} ms ===\n`);
  process.exit(passed === total ? 0 : 1);
})();
