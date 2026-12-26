'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const ROOT = path.join(__dirname, '..');

function run(name, fn) {
  try {
    fn();
    console.log('  OK ', name);
  } catch (e) {
    console.error('  FAIL', name, '::', e && e.message || e);
    process.exitCode = 1;
  }
}

console.log('\n=== ATHENA UI & FSM REGRESSION SUITE ===');

const html = fs.readFileSync(path.join(ROOT, 'docs', 'index.html'), 'utf8');
const dom = new JSDOM(html, { url: 'http://localhost:3000/', runScripts: 'dangerously' });
const w = dom.window;
w.eval(fs.readFileSync(path.join(ROOT, 'docs', 'store.js'), 'utf8'));
w.eval(fs.readFileSync(path.join(ROOT, 'docs', 'agent-working.js'), 'utf8'));

// 1. Single Finite State Machine transitions
run('FSM: idle -> working -> reasoning -> streaming -> tools -> idle', () => {
  const S = w.AthenaStore;
  const W = w.AthenaWorking;
  assert.strictEqual(S.getPhase(), 'idle');
  assert.strictEqual(W.isActive(), false);

  S.setPhase('working');
  assert.strictEqual(w.document.body.dataset.athenaPhase, 'working');
  assert.strictEqual(w.document.body.classList.contains('athena-gen-en-cours'), true);
  assert.strictEqual(w.document.body.classList.contains('athena-reflexion-en-cours'), false);
  assert.strictEqual(W.isActive(), true);

  // During reasoning, "working" MUST be hidden!
  S.setPhase('reasoning');
  assert.strictEqual(w.document.body.classList.contains('athena-reflexion-en-cours'), true);
  assert.strictEqual(W.isActive(), false);
  assert.strictEqual(w.document.getElementById('athena-agent-working'), null);

  // Back to streaming/tools -> "working" resumes
  S.setPhase('streaming');
  assert.strictEqual(w.document.body.classList.contains('athena-reflexion-en-cours'), false);
  assert.strictEqual(W.isActive(), true);

  S.setPhase('tools');
  assert.strictEqual(W.isActive(), true);

  // Back to idle -> everything cleanly off
  S.setPhase('idle');
  assert.strictEqual(w.document.body.classList.contains('athena-gen-en-cours'), false);
  assert.strictEqual(W.isActive(), false);
  assert.strictEqual(w.document.getElementById('athena-agent-working'), null);
});

// 2. Invalid phase guard & safe() error boundary
run('FSM & ErrorGuard: phase invalide -> idle, safe() capture sans crash', () => {
  const S = w.AthenaStore;
  S.clearErrors();
  S.setPhase('invalid_phase_xyz');
  assert.strictEqual(S.getPhase(), 'idle');
  const res = S.safe(() => { throw new Error('boom test'); }, 'fallback_ok');
  assert.strictEqual(res, 'fallback_ok');
  assert.strictEqual(S.getErrors().length, 1);
  S.clearErrors();
});

// 3. "working" DOM structure: 9 dots, label "working", NO timer, stays last in #msgs
run('Working DOM: 9 points vague, label "working", zéro timer, suit #msgs', () => {
  const S = w.AthenaStore;
  const msgs = w.document.getElementById('msgs');
  S.setPhase('working');
  const el = w.document.getElementById('athena-agent-working');
  assert.ok(el, '#athena-agent-working absent');
  assert.strictEqual(el.querySelectorAll('.bui-agent-thinking-dot').length, 9);
  assert.strictEqual(el.querySelector('.bui-agent-thinking-label').textContent, 'working');
  assert.strictEqual(el.querySelector('.bui-agent-thinking-timer'), null);
  const newRow = w.document.createElement('div');
  newRow.className = 'row bot';
  msgs.appendChild(newRow);
  w.AthenaWorking.keepAtBottom();
  assert.strictEqual(msgs.lastElementChild, el);
  S.setPhase('idle');
  newRow.remove();
});

// 4. HTML structure: #file-preview inside .composeur-carte
run('HTML: #file-preview est dans .composeur-carte (Screen 2)', () => {
  const fp = w.document.getElementById('file-preview');
  assert.ok(fp && fp.closest('.composeur-carte'), '#file-preview hors .composeur-carte');
});

// 5. JS source invariants: athena-write supported, dead Entrainement tab removed, reasoning hidden by default
run('JS invariants: athena-write supporté, onglet Entraînement mort retiré, réflexion hidden par défaut', () => {
  const chatJs = fs.readFileSync(path.join(ROOT, 'docs', 'chat-demo.js'), 'utf8');
  assert.ok(chatJs.includes("basBloc === 'athena-write'"), 'alias athena-write manquant');
  assert.ok(!chatJs.includes("nom: 'Entraînement'"), 'onglet mort Entraînement encore présent');
  assert.ok(chatJs.includes('details.hidden = true;'), 'réflexion non masquée par défaut');
});

if (!process.exitCode) console.log('UI & FSM REGRESSION: ALL PASSED\n');
