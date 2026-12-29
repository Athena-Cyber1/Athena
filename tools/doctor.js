#!/usr/bin/env node
'use strict';
/**
 * Athéna Doctor (tools/doctor.js) — Audit global multi-couches (CSS, JS, TS, Evals, UI, Rust)
 * Usage : npm run doctor
 */
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const isWin = process.platform === 'win32';
const npmCmd = isWin ? 'npm.cmd' : 'npm';

const steps = [
  { label: 'Assets & HTML/IDs/Cache Check', cmd: process.execPath, args: ['tools/check.js'] },
  { label: 'CSS & JS Invariants Guard', cmd: process.execPath, args: ['tools/css-guard.js'] },
  { label: 'Button Guard (types, labels, wiring)', cmd: process.execPath, args: ['tools/button-guard.js'] },
  { label: 'TypeScript + JS checkJs Typecheck', cmd: npmCmd, args: ['run', 'typecheck'] },
  { label: 'Harness Eval Suite (19 evals)', cmd: process.execPath, args: ['tests/eval-harness.test.cjs'] },
  { label: 'UI & FSM Regression Suite', cmd: process.execPath, args: ['tests/ui-regression.test.cjs'] },
  { label: 'UI Smoke Browser (buttons, clipping, animations)', cmd: process.execPath, args: ['tests/ui-smoke-browser.cjs'] },
  { label: 'JS Static Guard (events, debugger, modules)', cmd: process.execPath, args: ['tools/js-guard.js'] },
  { label: 'JS Smoke Runner (bootstrap, lock, plan, error)', cmd: process.execPath, args: ['tests/js-smoke-runner.cjs'] },
  { label: 'Rust Clippy (-D warnings)', cmd: 'cargo', args: ['clippy', '--manifest-path', 'src-tauri/Cargo.toml', '--lib', '--', '-D', 'warnings'] },
  { label: 'Rust Unit Tests', cmd: 'cargo', args: ['test', '--manifest-path', 'src-tauri/Cargo.toml', '--lib'] },
];

console.log('\n=== ATHENA DOCTOR — DIAGNOSTIC MULTI-COUCHES ===\n');
const summary = [];
let failed = 0;

for (const st of steps) {
  const t0 = Date.now();
  const res = spawnSync(st.cmd, st.args, {
    cwd: ROOT,
    stdio: 'pipe',
    encoding: 'utf8',
    shell: isWin && st.cmd.endsWith('.cmd'),
  });
  const ms = Date.now() - t0;
  const ok = res.status === 0;
  if (!ok) failed++;
  summary.push({ label: st.label, ok, ms });
  console.log(`  ${ok ? 'OK  ' : 'FAIL'} [${String(ms).padStart(5)} ms] ${st.label}`);
  if (!ok) {
    const out = ((res.stdout || '') + '\n' + (res.stderr || '')).trim().split('\n').slice(-18).join('\n');
    console.log('       ' + out.replace(/\n/g, '\n       '));
  }
}

// Contrôle rapide dead CSS classes & variables
try {
  const css = fs.readFileSync(path.join(ROOT, 'design', 'athena-demo.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const html = fs.readFileSync(path.join(ROOT, 'docs', 'index.html'), 'utf8');
  const jsCorpus = fs.readdirSync(path.join(ROOT, 'docs'))
    .filter((f) => f.endsWith('.js'))
    .map((f) => fs.readFileSync(path.join(ROOT, 'docs', f), 'utf8'))
    .join('\n');
  const corpus = html + '\n' + jsCorpus;
  const varDefs = new Set();
  for (const m of css.matchAll(/(--[a-zA-Z0-9_-]+)\s*:/g)) varDefs.add(m[1]);
  const unusedVars = [...varDefs].filter((v) => !new RegExp(`var\\(\\s*${v.replace(/[-]/g, '\\-')}\\b`).test(css) && !corpus.includes(v));
  console.log(`  INFO           Variables CSS non référencées : ${unusedVars.length} (${unusedVars.join(', ') || 'aucune'})`);
} catch (_) {}

console.log(`\n=== DOCTOR VERDICT : ${summary.length - failed}/${summary.length} OK ===\n`);
process.exit(failed ? 1 : 0);
