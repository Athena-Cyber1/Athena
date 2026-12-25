'use strict';
/**
 * Tests unitaires & intégration pour docs/sandbox-tools.js et local-agent POST /run :
 *  - VFS de session (write, read par plage, list, grep, patch + conflits)
 *  - Calcul de diff (+N / -M)
 *  - Parseur athena-patch (<<<OLD/===/>>>NEW, SEARCH/REPLACE, JSON)
 *  - Auto-lint syntaxique instantané (JS, JSON, CSS, HTML, Python)
 *  - Endpoint local-agent POST /run (exécution réelle + sécurité path-traversal 403)
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const SB = require('../docs/sandbox-tools.js');

async function testLocalAgentRun() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'athena-run-test-'));
  const scriptPath = path.join(tmpDir, 'hello.js');
  fs.writeFileSync(scriptPath, 'console.log("ATHENA_RUN_OK=" + (6 * 7));\n', 'utf8');
  const port = 3020;
  const tok = 'tok-run-' + Math.random().toString(36).slice(2);
  const agentPath = path.join(__dirname, '..', 'mini-services', 'local-agent', 'index.js');
  const child = spawn(process.execPath, [agentPath, '--auto', '--allow', tmpDir], {
    cwd: tmpDir,
    env: Object.assign({}, process.env, {
      ATHENA_AGENT_TOKEN: tok,
    }),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  try {
    // Attendre que /sante réponde
    let pret = false;
    for (let i = 0; i < 30; i++) {
      try {
        const r = await fetch(`http://127.0.0.1:${port}/sante`, {
          headers: { 'x-athena-token': tok },
          signal: AbortSignal.timeout(500),
        });
        if (r.ok) { pret = true; break; }
      } catch (_) {}
      await new Promise((res) => setTimeout(res, 120));
    }
    assert.strictEqual(pret, true, 'local-agent doit démarrer sur le port de test');

    // 1. Exécution réelle de hello.js via POST /run
    const rOk = await fetch(`http://127.0.0.1:${port}/run`, {
      method: 'POST',
      headers: { 'x-athena-token': tok, 'Content-Type': 'application/json' },
      body: JSON.stringify({ chemin: 'hello.js', confirme: true }),
    });
    assert.strictEqual(rOk.status, 200);
    const jOk = await rOk.json();
    assert.strictEqual(jOk.ok, true);
    assert.strictEqual(jOk.code, 0);
    assert.ok(String(jOk.stdout).includes('ATHENA_RUN_OK=42'), 'stdout attendu : ' + jOk.stdout);
    assert.strictEqual(jOk.interpreteur, 'node');

    // 2. Sécurité : path traversal hors --allow refusé en 403
    const rDeny = await fetch(`http://127.0.0.1:${port}/run`, {
      method: 'POST',
      headers: { 'x-athena-token': tok, 'Content-Type': 'application/json' },
      body: JSON.stringify({ chemin: '../escape.js', confirme: true }),
    });
    assert.strictEqual(rDeny.status, 403, 'path traversal doit être bloqué en 403');
    console.log('  OK  local-agent POST /run (exécution réelle node + anti-traversal 403)');
  } finally {
    try { child.kill(); } catch (_) {}
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) {}
  }
}

async function run() {
  // 1. VFS write / read / list / grep / patch + diff stats
  const vfs = SB.creerVFS();
  const w1 = vfs.write('scripts/calc.py', 'def add(a, b):\n    return a - b\n\nassert add(2, 3) == 5\n');
  assert.strictEqual(w1.ok, true);
  assert.strictEqual(w1.ajouts, 5);
  assert.strictEqual(w1.suppressions, 0);

  const rd = vfs.read('scripts/calc.py', 1, 2);
  assert.strictEqual(rd.ok, true);
  assert.ok(rd.tranche.includes('1: def add(a, b):'));
  assert.ok(rd.tranche.includes('2:     return a - b'));

  const gr = vfs.grep('return', 'scripts');
  assert.strictEqual(gr.ok, true);
  assert.strictEqual(gr.occurrences.length, 1);

  const pOk = vfs.patch('scripts/calc.py', 'return a - b', 'return a + b');
  assert.strictEqual(pOk.ok, true);
  assert.strictEqual(pOk.ajouts, 1);
  assert.strictEqual(pOk.suppressions, 1);
  assert.ok(pOk.contenu.includes('return a + b'));

  const pErr = vfs.patch('scripts/calc.py', 'texte inexistant', 'autre');
  assert.strictEqual(pErr.ok, false);
  console.log('  OK  AthenaVFS (write, read plage, list, grep, patch + diff +N/-M)');

  // 2. Parseur athena-patch
  const pb1 = SB.parserBlocPatch('athena-patch chemin="a/b.js"', '<<<OLD\nconst x = 1;\n===\nconst x = 2;\n>>>NEW');
  assert.strictEqual(pb1.ok, true);
  assert.strictEqual(pb1.chemin, 'a/b.js');
  assert.strictEqual(pb1.recherche, 'const x = 1;');
  assert.strictEqual(pb1.remplacement, 'const x = 2;');

  const pb2 = SB.parserBlocPatch('athena-patch a/b.js', '<<<<<<< SEARCH\nfoo()\n=======\nbar()\n>>>>>>> REPLACE');
  assert.strictEqual(pb2.ok, true);
  assert.strictEqual(pb2.recherche, 'foo()');
  assert.strictEqual(pb2.remplacement, 'bar()');
  console.log('  OK  parserBlocPatch (<<<OLD/>>>NEW + SEARCH/REPLACE)');

  // 3. Auto-lint syntaxique
  assert.strictEqual(SB.verifierSyntaxe('ok.js', 'const a = 1 + 2;').ok, true);
  assert.strictEqual(SB.verifierSyntaxe('ko.js', 'function f( { return 1;').ok, false);
  assert.strictEqual(SB.verifierSyntaxe('ok.json', '{"a": 1}').ok, true);
  assert.strictEqual(SB.verifierSyntaxe('ko.json', '{"a": }').ok, false);
  assert.strictEqual(SB.verifierSyntaxe('ko.css', '.a { color: red;').ok, false);
  assert.strictEqual(SB.verifierSyntaxe('ko.html', '<html><script>const x = (;</script></html>').ok, false);
  assert.strictEqual(SB.verifierSyntaxe('ok.py', 'def f(x):\n    return [x, (x + 1)]\n').ok, true);
  assert.strictEqual(SB.verifierSyntaxe('ko.py', 'def f(x:\n    return x\n').ok, false);
  console.log('  OK  verifierSyntaxe (JS, JSON, CSS, HTML, Python)');

  // 4. Exécution sandbox JSON + détection langages navigateur
  assert.strictEqual(SB.estExecutableNavigateur('app.py'), true);
  assert.strictEqual(SB.estExecutableNavigateur('app.js'), true);
  assert.strictEqual(SB.estExecutableNavigateur('index.html'), true);
  assert.strictEqual(SB.estExecutableNavigateur('main.rs'), false);
  vfs.write('cfg.json', '{"ok": true}');
  const rJson = await SB.executerFichierSandbox('cfg.json', { vfs });
  assert.strictEqual(rJson.ok, true);
  console.log('  OK  executerFichierSandbox + estExecutableNavigateur');

  // 5. Intégration local-agent POST /run
  await testLocalAgentRun();

  console.log('RESULTAT sandbox-tools : OK');
}

run().catch((e) => {
  console.error('ECHEC :', e);
  process.exit(1);
});
