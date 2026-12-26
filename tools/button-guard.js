'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(ROOT, 'docs', 'index.html'), 'utf8');
const allJs = fs.readdirSync(path.join(ROOT, 'docs'))
  .filter((f) => f.endsWith('.js'))
  .map((f) => fs.readFileSync(path.join(ROOT, 'docs', f), 'utf8'))
  .join('\n');

const errors = [];
function check(cond, msg) {
  if (!cond) errors.push(msg);
  else console.log('  OK ', msg);
}

console.log('=== ATHENA BUTTON GUARD ===');

const btnRe = /<button\b([^>]*)>([\s\S]*?)<\/button>/gi;
let m;
let total = 0;
const missingType = [];
const unwired = [];
const unlabeled = [];
const forbiddenGit = [];

while ((m = btnRe.exec(html)) !== null) {
  total++;
  const attrs = m[1];
  const inner = m[2].replace(/<[^>]+>/g, '').trim();
  const idM = /\bid=["']([^"']+)["']/.exec(attrs);
  const typeM = /\btype=["']([^"']+)["']/.exec(attrs);
  const ariaM = /\baria-label=["']([^"']+)["']/.exec(attrs);
  const titleM = /\btitle=["']([^"']+)["']/.exec(attrs);
  const isHidden = /\bhidden\b/.test(attrs) || /\baria-hidden=["']true["']/.test(attrs);
  const id = idM ? idM[1] : null;

  if (!typeM) missingType.push(id || ('button#' + total));
  if (!isHidden && !inner && !ariaM && !titleM) unlabeled.push(id || ('button#' + total));

  if (id) {
    if (/git/i.test(id)) forbiddenGit.push(id);
    if (!isHidden) {
      const esc = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const reRef = new RegExp(`['"\`]${esc}['"\`]|#${esc}(?![a-zA-Z0-9_-])`);
      if (!reRef.test(allJs)) unwired.push(id);
    }
  }
}

check(total >= 20, `Audit effectué sur ${total} boutons dans docs/index.html`);
check(missingType.length === 0, `Tous les boutons ont un attribut type explicite (manquants: ${missingType.join(', ') || '0'})`);
check(unwired.length === 0, `Tous les boutons visibles avec id sont câblés en JS (orphelins: ${unwired.join(', ') || '0'})`);
check(unlabeled.length === 0, `Tous les boutons visibles ont un texte ou aria-label/title (sans label: ${unlabeled.join(', ') || '0'})`);
check(forbiddenGit.length === 0 && !html.includes('id="rside-git"'), `Aucun bouton ni vue Git résiduel (trouvés: ${forbiddenGit.join(', ') || '0'})`);

// Vérifier que button-guard.js est bien chargé dans docs/index.html
check(html.includes('./button-guard.js'), 'Protection runtime docs/button-guard.js chargée dans docs/index.html');

if (errors.length) {
  console.error('\nBUTTON GUARD FAILED:');
  errors.forEach((e) => console.error('  FAIL:', e));
  process.exit(1);
}
console.log('BUTTON GUARD: ALL INVARIANTS PASSED\n');
