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
      repoMap: 'CARTE DU PROJET: app.js, utils.js',
      workingMemory: '<memoire_travail>Objectif: fix2</memoire_travail>',
    });
    assert.strictEqual(p1.staticPrefix, p2.staticPrefix, 'le préfixe statique doit rester strictement identique');
    assert.ok(p1.volatileSuffix.includes('CARTE DU PROJET') && p1.volatileSuffix.includes('ATHENA.md'));
    assert.ok(p1.full.startsWith('RULES_STATIC'));
    return 'préfixe statique invariant + suffixe volatil (cwd, RepoMap, ATHENA.md, WM) OK';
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

  const passed = results.filter((r) => r.ok).length;
  const total = results.length;
  const totalMs = results.reduce((s, r) => s + r.ms, 0);
  console.log(`\n=== SCORECARD: ${passed}/${total} PASS (${Math.round((passed / total) * 100)}%) en ${totalMs} ms ===\n`);
  process.exit(passed === total ? 0 : 1);
})();
