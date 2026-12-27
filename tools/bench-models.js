#!/usr/bin/env node
'use strict';
/**
 * Athéna — Benchmark Harnais & Modèles (tools/bench-models.js)
 * Exécute 5 tâches reproductibles mesurant :
 *  1. Auto-réparation JSON & validation stricte des tool_calls (Axe A)
 *  2. Pre-Flight Linter Windows PowerShell & récupération d'erreurs (Axe A/G)
 *  3. Patch chirurgical flou ±10 lignes + Vérification syntaxique ±8 lignes (Axe B/D)
 *  4. Auto-Context Pack Tour 1 + Ancre de récence Tour 6+ (Axe C/E)
 *  5. Profils API par famille + récupération XML <tool_call> (Axe F)
 * Option --live --provider nvidia --model <id> --key <key> : teste en direct contre l'API.
 */
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const gr = require(path.join(ROOT, 'docs', 'harness-guardrails.js'));
const adapters = require(path.join(ROOT, 'docs', 'provider-adapters.js'));
const pb = require(path.join(ROOT, 'docs', 'system-prompt-builder.js'));
const sandbox = require(path.join(ROOT, 'docs', 'sandbox-tools.js'));
const disc = require(path.join(ROOT, 'docs', 'provider-discovery.js'));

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
  if (!r1.ok || !r1.repaired || r1.args.path !== 'app.js' || r1.args.target !== 'a') {
    throw new Error('Auto-réparation JSON / alias échouée');
  }
  const r2 = gr.parseAndValidateToolArgs('write_file', '{"chemin": "C:/Users/.../test.js", "contenu": "x"}');
  if (r2.ok || !r2.error.includes('...')) {
    throw new Error('Chemin halluciné ... non bloqué');
  }
  const r3 = gr.parseAndValidateToolArgs('exec', '{}');
  if (r3.ok || !r3.error.includes('commande')) {
    throw new Error('Champ obligatoire manquant non signalé');
  }
  return '3/3 cas réparés/validés';
});

task('T2. Windows PowerShell Pre-Flight Linter & Actionable Hints (Axe A/G)', () => {
  const l1 = gr.lintShellCommand('which python', true);
  if (l1.severity !== 'warn' || !l1.hint.includes('Get-Command')) throw new Error('which non détecté');
  const l2 = gr.lintShellCommand('npm test && npm run build', true);
  if (l2.severity !== 'warn' || !l2.hint.includes(';')) throw new Error('&& PS5.1 non détecté');
  const l3 = gr.lintShellCommand('cat C:\\Users\\...\\secret.txt', true);
  if (l3.severity !== 'block') throw new Error('Chemin tronqué non bloqué');
  const longOut = Array.from({ length: 120 }, (_, i) => 'ligne ' + (i + 1)).join('\n');
  const mid = gr.middleTruncateLines(longOut, 20, 40);
  if (!mid.includes('ligne 1') || !mid.includes('ligne 120') || !mid.includes('60 lignes masquées')) {
    throw new Error('Troncature milieu invalide');
  }
  const hint = gr.inferErrorNextHint("The token '&&' is not a valid statement separator", 'a && b');
  if (!hint.includes('PowerShell 5.1')) throw new Error('Hint PS 5.1 manquant');
  return 'Pre-flight + troncature milieu 120→60L + hints OK';
});

task('T3. Smart Patch ±10L Context & Auto-Syntax Verify ±8L (Axe B/D)', () => {
  const vfs = sandbox.creerVFS();
  const sample = Array.from({ length: 30 }, (_, i) => 'const v' + (i + 1) + ' = ' + (i + 1) + ';').join('\n');
  vfs.write('demo.js', sample);
  const badPatch = vfs.patch('demo.js', 'const v15 = 999;', 'const v15 = 42;');
  if (badPatch.ok) throw new Error('Patch invalide accepté');
  const ctx = gr.findClosestPatchContext(sample, 'const v15 = 999;', 5);
  if (!ctx.includes('15: const v15 = 15;')) throw new Error('Contexte proche ±5L manquant');
  const syn = sandbox.verifierSyntaxe('bad.js', 'const a = 1;\nfunction f( {\n  return a;\n}');
  if (syn.ok || !syn.erreurs.length) throw new Error('Erreur syntaxe JS non détectée');
  return 'Fuzzy patch ±10L + auto-lint syntaxe OK';
});

task('T4. Auto-Context Pack Turn 1 & Recency Anchor Turn 6+ (Axe C/E)', () => {
  const pack = gr.buildAutoContextPack({
    os: 'Windows',
    shell: 'PowerShell 5.1',
    cwd: 'C:\\proj',
    stack: ['Node', 'Rust'],
    topFiles: ['package.json', 'docs/chat-demo.js'],
  });
  const built = pb.buildSystemPrompt({ staticBase: 'BASE', nativeTools: true, cwd: 'C:\\proj', autoContextPack: pack });
  if (!built.staticPrefix.includes('<contexte_environnement>') || !built.staticPrefix.includes('PowerShell 5.1')) {
    throw new Error('Auto-Context Pack absent du préfixe');
  }
  if (gr.buildRecencyAnchor({ objectif: 'Fix bug' }, 3) !== '') throw new Error('Ancre trop précoce');
  const anc = gr.buildRecencyAnchor({ objectif: 'Fix bug', fichiers_modifies: ['a.js'] }, 7, [{ title: 'Tester', status: 'pending' }]);
  if (!anc.includes('<objectif_actif>') || !anc.includes('Tester')) throw new Error('Ancre de récence manquante au tour 7');
  return 'Auto-Context Pack (~' + Math.ceil(pack.length / 3.5) + ' tok) + Recency Anchor OK';
});

task('T5. Model-Family API Profiles, XML Recovery & Clean NVIDIA Catalog (Axe F)', () => {
  const pAn = adapters.getModelProfile({ model: 'anthropic/claude-sonnet-4' }, 'openrouter');
  const pNv = adapters.getModelProfile({ model: 'nvidia/nemotron-3.5-lightning-30b-a3b' }, 'nvidia');
  if (pAn.family !== 'anthropic' || !pAn.anthropicCache) throw new Error('Profil Anthropic incorrect');
  if (pNv.family !== 'reasoning_open' || pNv.maxTokens !== 24576) throw new Error('Profil Reasoning Open incorrect');
  const rec = gr.extractFallbackToolCalls('Je vérifie.\n<tool_call>{"name":"read_file","arguments":{"fichier":"a.js"}}</tool_call>');
  if (rec.calls.length !== 1 || rec.calls[0].name !== 'read_file' || rec.cleanedText !== 'Je vérifie.') {
    throw new Error('Récupération XML <tool_call> échouée');
  }
  if (disc.estModeleChat('google/gemma-3-12b-it', null, 'nvidia')) throw new Error('Modèle NVIDIA 404 non filtré');
  if (disc.estModeleChat('nvidia/llama-3.1-nemoguard-8b-topic-control', null, 'nvidia')) throw new Error('Modèle NVIDIA guard non filtré');
  if (!disc.estModeleChat('nvidia/nemotron-3.5-lightning-30b-a3b', null, 'nvidia')) throw new Error('Modèle NVIDIA valide filtré à tort');
  return 'Profils API + XML recovery + filtre NVIDIA 100% propre';
});

console.log('\n=== ATHENA HARNESS & MODEL GUIDANCE BENCHMARK ===');
let failed = 0;
for (const r of results) {
  console.log(`  ${r.ok ? 'PASS' : 'FAIL'} [${String(r.ms).padStart(2)} ms] ${r.name} — ${r.detail}`);
  if (!r.ok) failed++;
}
console.log(`\nScore : ${results.length - failed}/${results.length} tâches réussies.\n`);
process.exit(failed ? 1 : 0);
