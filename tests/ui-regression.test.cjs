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
w.eval(fs.readFileSync(path.join(ROOT, 'docs', 'modals-ui.js'), 'utf8'));
w.eval(fs.readFileSync(path.join(ROOT, 'docs', 'chat-export.js'), 'utf8'));
w.eval(fs.readFileSync(path.join(ROOT, 'docs', 'skills-mcp-ui.js'), 'utf8'));
w.eval(fs.readFileSync(path.join(ROOT, 'docs', 'git-memory.js'), 'utf8'));
w.eval(fs.readFileSync(path.join(ROOT, 'docs', 'pty-terminal.js'), 'utf8'));
w.eval(fs.readFileSync(path.join(ROOT, 'docs', 'button-guard.js'), 'utf8'));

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

  S.setPhase('reasoning');
  assert.strictEqual(w.document.body.classList.contains('athena-reflexion-en-cours'), true);
  assert.strictEqual(W.isActive(), false);
  assert.strictEqual(w.document.getElementById('athena-agent-working'), null);

  S.setPhase('streaming');
  assert.strictEqual(w.document.body.classList.contains('athena-reflexion-en-cours'), false);
  assert.strictEqual(W.isActive(), true);

  S.setPhase('tools');
  assert.strictEqual(W.isActive(), true);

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

// 4. Modular split: AthenaModals, AthenaExport, AthenaSkillsMcp exposed & functional
run('Modules découpés: AthenaModals, AthenaExport, AthenaSkillsMcp opérationnels', () => {
  assert.strictEqual(typeof w.AthenaModals.boiteModale, 'function');
  assert.strictEqual(typeof w.AthenaModals.copierTexte, 'function');
  assert.strictEqual(typeof w.AthenaModals.notifier, 'function');
  assert.strictEqual(w.AthenaExport.slugFichier('Été 2026 / Test!'), 'ete-2026-test');
  const md = w.AthenaExport.conversationVersMarkdown({
    titre: 'Demo',
    messages: [{ role: 'user', content: 'Salut' }, { role: 'assistant', content: 'Bonjour' }],
  });
  const parsed = w.AthenaExport.importerConversationsDepuisTexte(md);
  assert.strictEqual(parsed.length, 1);
  assert.strictEqual(parsed[0].messages.length, 2);
  assert.strictEqual(typeof w.AthenaSkillsMcp.init, 'function');
});

// 5. HTML structure: #file-preview inside .composeur-carte
run('HTML: #file-preview est dans .composeur-carte (Screen 2)', () => {
  const fp = w.document.getElementById('file-preview');
  assert.ok(fp && fp.closest('.composeur-carte'), '#file-preview hors .composeur-carte');
});

// 6. JS source invariants: zero NUL bytes, athena-write supported, dead code removed, animated drawer wired
run('JS invariants: zéro octet NUL, athena-write, tiroir animé, code mort purgé', () => {
  const chatBuf = fs.readFileSync(path.join(ROOT, 'docs', 'chat-demo.js'));
  assert.strictEqual(chatBuf.includes(0), false, 'octet NUL présent dans chat-demo.js');
  const chatJs = chatBuf.toString('utf8');
  const chatMdJs = fs.readFileSync(path.join(ROOT, 'docs', 'chat-markdown.js'), 'utf8');
  const chatStreamJs = fs.readFileSync(path.join(ROOT, 'docs', 'chat-streaming.js'), 'utf8');
  const chatToolsJs = fs.readFileSync(path.join(ROOT, 'docs', 'chat-tools-exec.js'), 'utf8');
  const allChatJs = chatJs + '\n' + chatMdJs + '\n' + chatStreamJs + '\n' + chatToolsJs;
  assert.ok(allChatJs.includes("basBloc === 'athena-write'"), 'alias athena-write manquant');
  assert.ok(!allChatJs.includes('/api/entrainer'), 'code mort /api/entrainer encore présent');
  assert.ok(allChatJs.includes('outil-tiroir-inner'), 'tiroir animé .outil-tiroir-inner manquant');
  assert.ok(allChatJs.includes('details.hidden = true;'), 'réflexion non masquée par défaut');
});

// 7. Git removed & Memory preserved
run('Git retiré complètement (UI + window.AthenaGit absent) et Mémoire ATHENA.md conservée', () => {
  assert.strictEqual(w.document.getElementById('btn-git-branche'), null);
  assert.strictEqual(w.document.getElementById('rside-git'), null);
  assert.strictEqual(w.AthenaGit, undefined);
  assert.ok(w.AthenaMemory && typeof w.AthenaMemory.openEditor === 'function');
});

// 8. Button Guard protections (type enforcement, auditButtons, zero unlabeled/missing-type)
run('ButtonGuard: audit complet 0 type manquant / 0 sans label + auto-fix bouton dynamique', () => {
  const G = w.AthenaButtonGuard;
  assert.ok(G && typeof G.auditButtons === 'function');
  const dynBtn = w.document.createElement('button');
  dynBtn.textContent = 'Test';
  w.document.body.appendChild(dynBtn);
  G.enforceButtonTypes(w.document);
  assert.strictEqual(dynBtn.getAttribute('type'), 'button');
  dynBtn.remove();
  const report = G.auditButtons();
  assert.strictEqual(report.missingType.length, 0, 'types manquants: ' + report.missingType.join(','));
  assert.strictEqual(report.unlabeled.length, 0, 'boutons sans label: ' + report.unlabeled.join(','));
});

// 9. Terminal controller: open, clear, ANSI parser
run('Terminal: AthenaTerminal prêt, bannière, clear et parseur ANSI fonctionnels', () => {
  assert.ok(w.AthenaTerminal && typeof w.AthenaTerminal.onOpen === 'function');
  w.AthenaTerminal.onOpen();
  const out = w.document.getElementById('rside-term-out');
  assert.ok(out && out.textContent.includes('Terminal prêt'), 'bannière terminal absente');
  const spanHost = w.document.createElement('div');
  w.AthenaTerminal.appendAnsi(spanHost, '\x1b[32mOK_ANSI\x1b[0m');
  assert.strictEqual(spanHost.textContent, 'OK_ANSI');
});

if (!process.exitCode) console.log('UI & FSM REGRESSION: ALL PASSED\n');
