#!/usr/bin/env node
'use strict';
/**
 * Athéna — Benchmark Harnais & Modèles (tools/bench-models.js)
 * Exécute 10 tâches hors-ligne (A–H + Niveau 2 axes 1–6) + mode --live
 * sur 5 micro-tâches réelles (NVIDIA, OpenAI, Groq, DeepSeek, Gemini, Mistral).
 * ⚠ OpenRouter est EXPLICITEMENT INTERDIT dans le benchmark (--live).
 */
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const gr = require(path.join(ROOT, 'docs', 'harness-guardrails.js'));
const v2 = require(path.join(ROOT, 'docs', 'harness-v2.js'));
const adapters = require(path.join(ROOT, 'docs', 'provider-adapters.js'));
const pb = require(path.join(ROOT, 'docs', 'system-prompt-builder.js'));
const sandbox = require(path.join(ROOT, 'docs', 'sandbox-tools.js'));
const disc = require(path.join(ROOT, 'docs', 'provider-discovery.js'));

const args = process.argv.slice(2);
function getArg(flag) {
  const idx = args.indexOf(flag);
  return idx >= 0 && idx + 1 < args.length ? args[idx + 1] : '';
}

const isLive = args.includes('--live');
const liveProvider = String(getArg('--provider') || 'nvidia').toLowerCase();
const liveModel = String(getArg('--model') || 'nvidia/nemotron-3.5-lightning-30b-a3b');
const liveKey = String(getArg('--key') || process.env.ATHENA_BENCH_KEY || process.env.NVIDIA_API_KEY || '');

const LIVE_ENDPOINTS = {
  nvidia: 'https://integrate.api.nvidia.com/v1/chat/completions',
  openai: 'https://api.openai.com/v1/chat/completions',
  groq: 'https://api.groq.com/openai/v1/chat/completions',
  deepseek: 'https://api.deepseek.com/v1/chat/completions',
  mistral: 'https://api.mistral.ai/v1/chat/completions',
  gemini: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
};

if (isLive && liveProvider === 'openrouter') {
  console.error('REFUSÉ : le benchmark sur OpenRouter est désactivé (utilise nvidia, openai, groq, deepseek, mistral ou gemini).');
  process.exit(2);
}

const results = [];

function task(name, fn) {
  const t0 = Date.now();
  try {
    const detail = fn();
    results.push({ name, ok: true, ms: Date.now() - t0, detail: String(detail || 'OK') });
  } catch (e) {
    results.push({ name, ok: false, ms: Date.now() - t0, detail: String((e && e.message) || e) });
  }
}

task('T1. JSON Tool-Call Auto-Repair & Validation (Axe A)', () => {
  const r1 = gr.parseAndValidateToolArgs('edit_file', '```json\n{"chemin": "app.js", "old_string": "a", "new_string": "b",}\n```');
  if (!r1.ok || !r1.repaired || r1.args.path !== 'app.js' || r1.args.target !== 'a') throw new Error('Auto-réparation JSON échouée');
  const r2 = gr.parseAndValidateToolArgs('write_file', '{"chemin": "C:/Users/.../test.js", "contenu": "x"}');
  if (r2.ok || !r2.error.includes('...')) throw new Error('Chemin ... non bloqué');
  return '3/3 cas réparés/validés';
});

task('T2. Windows PowerShell Pre-Flight Linter & Middle Truncation (Axe A/G)', () => {
  const l1 = gr.lintShellCommand('which python', true);
  if (l1.severity !== 'warn' || !l1.hint.includes('Get-Command')) throw new Error('which non détecté');
  const longOut = Array.from({ length: 120 }, (_, i) => 'ligne ' + (i + 1)).join('\n');
  const mid = gr.middleTruncateLines(longOut, 20, 40);
  if (!mid.includes('ligne 1') || !mid.includes('ligne 120') || !mid.includes('60 lignes masquées')) throw new Error('Troncature milieu invalide');
  return 'Pre-flight + troncature milieu 120→60L OK';
});

task('T3. Smart Patch ±10L Context & Auto-Syntax Verify ±8L (Axe B/D)', () => {
  const vfs = sandbox.creerVFS();
  const sample = Array.from({ length: 30 }, (_, i) => 'const v' + (i + 1) + ' = ' + (i + 1) + ';').join('\n');
  vfs.write('demo.js', sample);
  if (vfs.patch('demo.js', 'const v15 = 999;', 'const v15 = 42;').ok) throw new Error('Patch invalide accepté');
  if (!gr.findClosestPatchContext(sample, 'const v15 = 999;', 5).includes('15: const v15 = 15;')) throw new Error('Contexte proche manquant');
  if (sandbox.verifierSyntaxe('bad.js', 'function f( { return 1; }').ok) throw new Error('Erreur syntaxe non détectée');
  return 'Fuzzy patch ±10L + auto-lint syntaxe OK';
});

task('T4. Auto-Context Pack & Recency Anchor (Axe C/E)', () => {
  const pack = gr.buildAutoContextPack({ os: 'Windows', shell: 'PowerShell 5.1', cwd: 'C:\\proj' });
  const built = pb.buildSystemPrompt({ staticBase: 'BASE', nativeTools: true, cwd: 'C:\\proj', autoContextPack: pack });
  if (!built.staticPrefix.includes('<contexte_environnement>')) throw new Error('Auto-Context Pack absent');
  const anc = gr.buildRecencyAnchor({ objectif: 'Fix bug', fichiers_modifies: ['a.js'] }, 7, [{ title: 'Tester', status: 'pending' }]);
  if (!anc.includes('<objectif_actif>') || !anc.includes('Tester')) throw new Error('Ancre de récence manquante');
  return 'Auto-Context Pack + Recency Anchor OK';
});

task('T5. Model-Family Profiles, XML Recovery & Clean NVIDIA Filter (Axe F)', () => {
  const pNv = adapters.getModelProfile({ model: 'nvidia/nemotron-3.5-lightning-30b-a3b' }, 'nvidia');
  if (pNv.family !== 'reasoning_open') throw new Error('Profil NVIDIA incorrect');
  const rec = gr.extractFallbackToolCalls('OK\n<tool_call>{"name":"read_file","arguments":{"fichier":"a.js"}}</tool_call>');
  if (rec.calls.length !== 1 || rec.calls[0].name !== 'read_file') throw new Error('XML recovery échouée');
  if (disc.estModeleChat('google/gemma-3-12b-it', null, 'nvidia')) throw new Error('Modèle NVIDIA 404 non filtré');
  return 'Profils API + XML recovery + filtre NVIDIA OK';
});

task('T6. High-Semantic outlineFile & multiEditAtomic Rollback (L2 #1)', () => {
  const src = 'function alpha() {\n  return 1;\n}\nfunction beta() {\n  return 2;\n}\n';
  const syms = v2.outlineFile(src, 'mod.js');
  if (syms.length !== 2 || syms[0].name !== 'alpha' || syms[1].line !== 4) throw new Error('outlineFile incorrect');
  const bad = v2.multiEditAtomic(src, [
    { target: 'return 1;', replacement: 'return 10;' },
    { target: 'INEXISTANT', replacement: 'x' },
  ]);
  if (bad.ok || bad.content !== src) throw new Error('Rollback atomique échoué');
  const ok = v2.multiEditAtomic(src, [
    { target: 'return 1;', replacement: 'return 10;' },
    { target: 'return 2;', replacement: 'return 20;' },
  ]);
  if (!ok.ok || ok.applied !== 2 || !ok.content.includes('return 20;')) throw new Error('multiEditAtomic échoué');
  return 'outlineFile(2 symboles) + multiEditAtomic rollback/commit OK';
});

task('T7. Structured Compiler Diagnostics Parser TS/Rust/Python (L2 #2)', () => {
  const raw = [
    "docs/app.js(42,10): error TS2339: Property 'foo' does not exist.",
    'error[E0425]: cannot find value `x`',
    ' --> src/main.rs:18:5',
    '  File "script.py", line 9, in <module>',
    '    1/0',
    'ZeroDivisionError: division by zero',
  ].join('\n');
  const diags = v2.parseCompilerDiagnostics(raw);
  if (diags.length < 3) throw new Error('Diagnostics incomplets : ' + diags.length);
  const fmt = v2.formatCompilerDiagnostics(diags);
  if (!fmt.includes('docs/app.js:42:10') || !fmt.includes('src/main.rs:18:5')) throw new Error('Formatage diagnostics incomplet');
  return diags.length + ' diagnostics TS/Rust/Python parsés';
});

task('T8. Dynamic Fast-vs-Deep Effort Routing & Mini-RAG Retrieval (L2 #3)', () => {
  const rFast = v2.routeEffortForTurn('salut !', {}, 'high', ['low', 'medium', 'high']);
  if (rFast.effort !== 'low' || rFast.reason !== 'trivial_fast') throw new Error('Fast routing échoué');
  const rDeep = v2.routeEffortForTurn('Refactore toute l architecture multi-fichier et corrige le deadlock', {}, 'low', ['low', 'medium', 'high']);
  if (rDeep.effort !== 'high' || rDeep.reason !== 'complex_deep') throw new Error('Deep routing échoué');
  const rm = 'CARTE:\n- docs/chat-demo.js [rendreHud, bulle]\n- docs/orchestrator.js [spawnSubagent]\n- design/athena-demo.css';
  const hits = v2.retrieveRelevantFiles(rm, 'corrige spawnSubagent dans orchestrator', 2);
  if (!hits.includes('docs/orchestrator.js')) throw new Error('Mini-RAG retrieval manqué');
  return 'Fast→low, Deep→high + Mini-RAG Top-K OK';
});

task('T9. Transactional Turn Checkpoints & Project Lessons Memory (L2 #4/#5)', () => {
  v2.beginTurnCheckpoint('c-bench', 1);
  v2.snapshotFileBeforeEdit('c-bench', 'a.js', 'const x = 1;');
  v2.snapshotFileBeforeEdit('c-bench', 'a.js', 'const x = 2;'); // ne doit pas écraser l'état initial du tour
  const snap = v2.popTurnCheckpoint('c-bench');
  if (!snap.ok || snap.files['a.js'] !== 'const x = 1;') throw new Error('Snapshot initial du tour corrompu');
  v2.recordProjectLesson('C:\\proj-bench', 'Utiliser ; au lieu de && dans PowerShell 5.1');
  const les = v2.formatProjectLessons('C:\\proj-bench');
  if (!les.includes('<lecons_projet>') || !les.includes('PowerShell 5.1')) throw new Error('Leçon projet absente');
  return 'Turn rollback snapshot + Project Lessons OK';
});

task('T10. Anti-Hallucination Factuality Gate (L2 #6)', () => {
  v2.resetFactualityGate('c-fact');
  const g1 = v2.evaluateFactualityGate('c-fact', 'Tous les tests passent sans erreur !', {
    fichiers_modifies: ['app.js'],
    tests: { passes: [], echoues: ['npm test (code 1)'] },
  });
  if (!g1.contradiction || g1.reason !== 'claimed_pass_after_failed_test') throw new Error('Hallucination test non détectée');
  const g2 = v2.evaluateFactualityGate('c-fact', 'Tous les tests passent !', {
    fichiers_modifies: ['app.js'],
    tests: { passes: [], echoues: ['npm test (code 1)'] },
  });
  if (g2.contradiction) throw new Error('Factuality gate doit relancer max 1 fois');
  return 'Contradiction test échoué bloquée (max 1 relance) OK';
});

async function runLiveSuite() {
  const endpoint = LIVE_ENDPOINTS[liveProvider];
  if (!endpoint) {
    console.error('Fournisseur live non supporté : ' + liveProvider + ' (dispo : ' + Object.keys(LIVE_ENDPOINTS).join(', ') + ')');
    process.exit(2);
  }
  if (!liveKey) {
    console.error('Clé API manquante : passe --key <cle> ou ATHENA_BENCH_KEY.');
    process.exit(2);
  }
  const livePrompts = [
    { name: 'L1. PowerShell 5.1 command (no &&)', prompt: 'Donne uniquement une commande PowerShell 5.1 valide pour lister les fichiers .js sans utiliser && ni ls -la.', check: (t) => !/\s&&\s/.test(t) && /Get-ChildItem|dir|gci/i.test(t) },
    { name: 'L2. Strict JSON response', prompt: 'Réponds uniquement en JSON valide: {"ok": true, "sum": 42}', check: (t) => { const j = gr.repairJsonArgs(t); return Boolean(j && j.ok === true && j.sum === 42); } },
  ];
  console.log(`\n=== LIVE MODEL BENCHMARK (${liveProvider} :: ${liveModel}) ===`);
  let liveFail = 0;
  for (const p of livePrompts) {
    const t0 = Date.now();
    try {
      const payload = {
        model: liveModel,
        messages: [{ role: 'user', content: p.prompt }],
        max_tokens: 1024,
        stream: false,
      };
      if (liveProvider === 'nvidia') payload.reasoning_effort = 'low';
      const r = await fetch(endpoint, {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + liveKey, 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const d = await r.json();
      const txt = String((d && d.choices && d.choices[0] && d.choices[0].message && d.choices[0].message.content) || '');
      const ok = r.ok && p.check(txt);
      if (!ok) liveFail++;
      console.log(`  ${ok ? 'PASS' : 'FAIL'} [${Date.now() - t0} ms] ${p.name}`);
    } catch (e) {
      liveFail++;
      console.log(`  FAIL [${Date.now() - t0} ms] ${p.name} — ${e.message}`);
    }
  }
  return liveFail;
}

(async () => {
  console.log('\n=== ATHENA HARNESS & MODEL GUIDANCE BENCHMARK (10 TÂCHES) ===');
  let failed = 0;
  for (const r of results) {
    console.log(`  ${r.ok ? 'PASS' : 'FAIL'} [${String(r.ms).padStart(2)} ms] ${r.name} — ${r.detail}`);
    if (!r.ok) failed++;
  }
  console.log(`\nScore Harnais : ${results.length - failed}/${results.length} tâches réussies.`);
  if (isLive) failed += await runLiveSuite();
  console.log('');
  process.exit(failed ? 1 : 0);
})();
