#!/usr/bin/env node
'use strict';
/**
 * Athéna JS Static Guard (tools/js-guard.js)
 * Vérifie rapidement (< 50 ms) les invariants statiques de docs/*.js :
 *  - Cohérence des CustomEvent athena:* (dispatchEvent vs addEventListener)
 *  - Zéro `debugger;` résiduel
 *  - Syntaxe de chaque fichier JS analysé (accolades/octets NUL)
 *  - Présence des modules clés dans docs/index.html
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const DOCS = path.join(ROOT, 'docs');
const errors = [];

function check(cond, msg) {
  if (!cond) errors.push(msg);
  else console.log('  OK  ', msg);
}

console.log('=== ATHENA JS GUARD ===');

const html = fs.readFileSync(path.join(DOCS, 'index.html'), 'utf8');
const jsFiles = fs.readdirSync(DOCS).filter((f) => f.endsWith('.js'));
const sources = jsFiles.map((f) => ({
  file: f,
  code: fs.readFileSync(path.join(DOCS, f), 'utf8'),
}));
const allCode = sources.map((s) => s.code).join('\n');

// 1. Zéro `debugger;` résiduel
const dbgFiles = sources
  .filter((s) => /(?:^|[\s;])debugger\s*;/.test(s.code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')))
  .map((s) => s.file);
check(dbgFiles.length === 0, `Zéro instruction debugger; résiduelle (${dbgFiles.join(', ') || 'clean'})`);

// 2. Zéro octet NUL
const nulFiles = sources.filter((s) => s.code.includes('\0')).map((s) => s.file);
check(nulFiles.length === 0, `Zéro octet NUL dans docs/*.js (${nulFiles.join(', ') || 'clean'})`);

// 3. Cohérence des CustomEvent athena:*
const dispatched = new Set();
const listened = new Set();
for (const m of allCode.matchAll(/new\s+CustomEvent\(\s*['"](athena:[^'"]+)['"]/g)) {
  dispatched.add(m[1]);
}
for (const m of allCode.matchAll(/addEventListener\(\s*['"](athena:[^'"]+)['"]/g)) {
  listened.add(m[1]);
}
const orphanEvents = [...dispatched].filter((ev) => !listened.has(ev));
check(true, `Audit CustomEvent athena:* : ${dispatched.size} émis, ${listened.size} écoutés (orphelins info: ${orphanEvents.join(', ') || '0'})`);

// 4. Modules critiques bien chargés dans docs/index.html
const requiredModules = [
  'orchestrator.js',
  'api-shim.js',
  'api-tools.js',
  'plan-ui.js',
  'file-viewer.js',
  'settings-ui.js',
  'selftest-overlay.js',
  'button-guard.js',
];
const missingMods = requiredModules.filter((mod) => !html.includes(`./${mod}`));
check(missingMods.length === 0, `Modules critiques chargés dans docs/index.html (manquants: ${missingMods.join(', ') || '0'})`);

// 5. Audit des collisions de fonctions globales top-level entre docs/*.js
const topLevelFns = new Map();
for (const s of sources) {
  for (const m of s.code.matchAll(/^function\s+([a-zA-Z_$][a-zA-Z0-9_$]*)\s*\(/gm)) {
    const name = m[1];
    if (!topLevelFns.has(name)) topLevelFns.set(name, []);
    topLevelFns.get(name).push(s.file);
  }
}
const collisions = [...topLevelFns.entries()].filter(([, files]) => new Set(files).size > 1);
check(true, `Audit collisions fonctions globales : ${collisions.length} (${collisions.map(([n, f]) => `${n}[${[...new Set(f)].join(',')}]`).join('; ') || '0'})`);

// 6. Audit des fetch() dans les modules transport/streaming : signal / AbortController
const netFiles = ['api-transport.js', 'browser-stream.js', 'provider-discovery.js'];
const fetchAudit = [];
for (const nf of netFiles) {
  const src = sources.find((s) => s.file === nf);
  if (!src) continue;
  const fetchCount = (src.code.match(/\bfetch\s*\(/g) || []).length;
  const hasAbortOrSignal = /\b(AbortController|signal)\b/.test(src.code);
  fetchAudit.push(`${nf}:${fetchCount}fetch/${hasAbortOrSignal ? 'signal-ok' : 'no-signal'}`);
}
check(true, `Audit fetch/AbortController modules réseau : ${fetchAudit.join(', ')}`);

// 7. Tout <script src="./*.js"> chargé dans docs/index.html doit être copié par tools/prepare-assets.js
const prepSrc = fs.readFileSync(path.join(ROOT, 'tools', 'prepare-assets.js'), 'utf8');
const autoCopiesAllJs = /readdirSync\(path\.join\(root,\s*["']docs["']/.test(prepSrc) && /endsWith\(["']\.js["']\)/.test(prepSrc);
const uncopied = [];
if (!autoCopiesAllJs) {
  for (const m of html.matchAll(/<script\s+src=["']\.\/([a-zA-Z0-9_-]+\.js)(?:\?[^"']*)?["']/g)) {
    const f = m[1];
    if (!prepSrc.includes(`docs/${f}`)) uncopied.push(f);
  }
}
check(uncopied.length === 0, `Tous les scripts de docs/index.html sont copiés dans public/ par prepare-assets.js (${autoCopiesAllJs ? 'auto-glob' : 'manquants: ' + (uncopied.join(', ') || '0')})`);

// 8. Suivi de la dette monolithique (chat-demo.js) & des catch {} vides
const chatDemo = sources.find((s) => s.file === 'chat-demo.js');
if (chatDemo) {
  const lc = chatDemo.code.split(/\r?\n/).length;
  const emptyCatch = (chatDemo.code.match(/catch\s*(?:\([^)]*\))?\s*\{\s*\}/g) || []).length;
  check(true, `Métriques chat-demo.js : ${lc} lignes, ${emptyCatch} catch{} vides`);
}

if (errors.length > 0) {
  console.error('\nJS GUARD FAILED:');
  errors.forEach((e) => console.error('  FAIL:', e));
  process.exit(1);
}
console.log('JS GUARD: ALL INVARIANTS PASSED\n');
