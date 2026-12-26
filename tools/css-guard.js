'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const cssPath = path.join(ROOT, 'design', 'athena-demo.css');
const css = fs.readFileSync(cssPath, 'utf8');
const errors = [];

function check(cond, msg) {
  if (!cond) errors.push(msg);
  else console.log('  OK ', msg);
}

console.log('=== ATHENA CSS GUARD ===');

// 1. Balanced braces & comments
let bal = 0;
let inStr = null;
let inCom = false;
for (let i = 0; i < css.length; i++) {
  const c = css[i];
  if (inCom) {
    if (c === '*' && css[i + 1] === '/') { inCom = false; i++; }
    continue;
  }
  if (inStr) {
    if (c === '\\') { i++; continue; }
    if (c === inStr) inStr = null;
    continue;
  }
  if (c === '/' && css[i + 1] === '*') { inCom = true; i++; continue; }
  if (c === '"' || c === "'") { inStr = c; continue; }
  if (c === '{') bal++;
  else if (c === '}') bal--;
  if (bal < 0) break;
}
check(bal === 0 && !inCom && !inStr, `Accolades et commentaires équilibrés (bal=${bal})`);

// 2. Global [hidden] invariant
check(/\[hidden\]\s*\{\s*display:\s*none\s*!important;\s*\}/m.test(css), 'Invariant global [hidden] { display: none !important; } présent');

// 3. athena-plan & athena-write/file hidden visually
check(/#hud-plan[\s\S]*?\.file-bloc[\s\S]*?\.patch-bloc\s*\{\s*display:\s*none\s*!important;\s*\}/m.test(css), 'UI internes athena-plan (#hud-plan, .plan-bloc) et athena-write (.file-bloc, .patch-bloc) masquées');

// 4. Reasoning clean (no blur mask, no left bar or dark background on .activite-live.sh-reasoning > .activite-corps)
const shReasMatch = css.match(/\.activite-live\.sh-reasoning\s*>\s*\.activite-corps\s*\{([^}]+)\}/);
check(
  Boolean(shReasMatch && /border-left:\s*none/.test(shReasMatch[1]) && /background:\s*transparent/.test(shReasMatch[1])),
  'Réflexion sans fond ni barre latérale (.activite-live.sh-reasoning > .activite-corps)'
);
check(!/\.activite-live\.en-cours\s+\.pensee-vive\s*\{[^}]*mask-image/i.test(css), 'Aucun flou/mask-image sur la réflexion en cours');

// 5. BoardUI "working" aligned on --colonne
const workMatch = css.match(/\.bui-agent-thinking\s*\{([^}]+)\}/);
check(
  Boolean(workMatch && /max-width:\s*var\(--colonne\)/.test(workMatch[1]) && /margin:\s*0 auto/.test(workMatch[1])),
  'Indicateur "working" aligné sur var(--colonne) (margin: 0 auto)'
);

// 6. .message-actions hidden during generation
check(/body\.athena-gen-en-cours\s+#msgs\s*>\s*\.row\.bot:last-of-type\s+\.message-actions/.test(css), 'Actions Copier/Régénérer masquées tant que athena-gen-en-cours est actif');

// 7. Green checkmarks hidden on tool rows
check(/\.outil-statut\.ok[\s\S]*?display:\s*none\s*!important/.test(css), 'Coches vertes .outil-statut.ok/.file-statut.ok masquées');

if (errors.length) {
  console.error('\nCSS GUARD FAILED:');
  errors.forEach((e) => console.error('  FAIL:', e));
  process.exit(1);
}
console.log('CSS GUARD: ALL INVARIANTS PASSED\n');
