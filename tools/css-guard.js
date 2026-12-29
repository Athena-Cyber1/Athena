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

console.log('=== ATHENA CSS & JS GUARD ===');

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
check(bal === 0 && !inCom && !inStr, `Accolades et commentaires CSS équilibrés (bal=${bal})`);

// 2. Global [hidden] invariant
check(/\[hidden\]\s*\{[\s\S]*?display:\s*none\s*!important;[\s\S]*?\}/m.test(css), 'Invariant global [hidden] { display: none !important; } présent');

// 3. athena-plan hidden visually, while .file-bloc remains VISIBLE
check(/#hud-plan,\s*\.hud-plan,\s*\.md pre\.plan-bloc\s*\{\s*display:\s*none\s*!important;\s*\}/m.test(css), 'UI interne athena-plan (#hud-plan, .plan-bloc) masquée');
check(!/\.file-bloc\s*\{[^}]*display:\s*none\s*!important/m.test(css) && !/\.file-bloc,\s*\.patch-bloc\s*\{\s*display:\s*none/m.test(css), 'Cartes fichiers .file-bloc (jeu_arcade.html +N) bien visibles');

// 4. Shell & tool rows transparent (no heavy terminal background) + smooth Grid drawer animation
const shTermMatch = css.match(/\.md pre\.sh-term,\s*\.md pre\.sh-term\.deplie,\s*\.md pre\.sh-term\.en-cours\s*\{([^}]+)\}/);
check(Boolean(shTermMatch && /background:\s*transparent\s*!important/.test(shTermMatch[1])), 'Blocs shell (.sh-term) sans fond (background: transparent !important)');
check(/\.md pre\.outil-ligne > \.outil-tiroir\s*\{[^}]*grid-template-rows:\s*0fr/m.test(css), 'Tiroir outils animé en CSS Grid (0fr <-> 1fr)');

// 5. Reasoning clean (no blur mask, no left bar or dark background, smooth ::details-content)
const shReasMatch = css.match(/\.activite-live\.sh-reasoning\s*>\s*\.activite-corps\s*\{([^}]+)\}/);
check(
  Boolean(shReasMatch && /border-left:\s*none/.test(shReasMatch[1]) && /background:\s*transparent/.test(shReasMatch[1])),
  'Réflexion sans fond ni barre latérale (.activite-live.sh-reasoning > .activite-corps)'
);
check(/\.activite-live\.sh-reasoning::details-content/.test(css), 'Animation fluide d\'ouverture/fermeture sur la réflexion (::details-content)');
check(!/\.activite-live\.en-cours\s+\.pensee-vive\s*\{[^}]*mask-image/i.test(css), 'Aucun flou/mask-image sur la réflexion en cours');

// 6. BoardUI "working" aligned on --colonne
const workMatch = css.match(/\.bui-agent-thinking\s*\{([^}]+)\}/);
check(
  Boolean(workMatch && /max-width:\s*var\(--colonne\)/.test(workMatch[1]) && /margin:\s*0 auto/.test(workMatch[1])),
  'Indicateur "working" aligné sur var(--colonne) (margin: 0 auto)'
);

// 7. .message-actions hidden during generation
check(/body\.athena-gen-en-cours\s+#msgs\s*>\s*\.row\.bot:last-of-type\s+\.message-actions/.test(css), 'Actions Copier/Régénérer masquées tant que athena-gen-en-cours est actif');

// 8. Green checkmarks hidden on tool rows
check(/\.outil-statut\.ok[\s\S]*?display:\s*none\s*!important/.test(css), 'Coches vertes .outil-statut.ok/.file-statut.ok masquées');

// 8b. Anti-flicker & dead CSS hygiene invariants
check(!/\.interpreteur-tete\s*\{/.test(css) && !/\.interpreteur-cadre\s*\{/.test(css), 'Classes mortes .interpreteur-* purgées du CSS');
check(!/\.row\s*\{\s*animation:\s*athenaMsgIn/.test(css), 'Zéro animation replay athenaMsgIn sur .row (anti-flicker)');
check(!/display:\s*(?:flex|inline-flex|grid|block)\s*!important/i.test(css), 'Zéro display:flex/block !important susceptible d’écraser [hidden]');

// 9. JS source hygiene: zero NUL bytes & zero dead legacy regressions across docs/*.js
const jsFiles = fs.readdirSync(path.join(ROOT, 'docs')).filter((f) => f.endsWith('.js'));
const nulFiles = jsFiles.filter((f) => fs.readFileSync(path.join(ROOT, 'docs', f)).includes(0));
check(nulFiles.length === 0 && !Buffer.from(css).includes(0), `Zéro octet NUL (\\0) dans docs/*.js et CSS (${nulFiles.join(',') || 'clean'})`);

const chatJs = fs.readFileSync(path.join(ROOT, 'docs', 'chat-demo.js'), 'utf8');
const chatMdJs = fs.readFileSync(path.join(ROOT, 'docs', 'chat-markdown.js'), 'utf8');
check(!chatJs.includes('/api/entrainer'), 'Aucune régression morte /api/entrainer dans chat-demo.js');
check(!chatJs.includes("id = 'hud-fichier'"), 'Aucune régression morte #hud-fichier dans chat-demo.js');
check((chatJs + chatMdJs).includes('obtenirZoneSortieOutil') && (chatJs + chatMdJs).includes('outil-tiroir-inner'), 'Tiroir animé .outil-tiroir-inner câblé dans chat-demo/chat-markdown.js');

// 10. Anti-clipping invariant: no ancestor of .hud-modeles / [role="dialog"] / [aria-haspopup] may set overflow: hidden|clip
const html = fs.readFileSync(path.join(ROOT, 'docs', 'index.html'), 'utf8');
const overflowHiddenClasses = new Set();
const cssNoCom = css.replace(/\/\*[\s\S]*?\*\//g, '');
for (const m of cssNoCom.matchAll(/([^{}]+)\{([^{}]+)\}/g)) {
  if (/overflow(?:-[xy])?\s*:\s*(?:hidden|clip)\b/i.test(m[2])) {
    for (const cls of m[1].matchAll(/\.([a-zA-Z0-9_-]+)/g)) {
      overflowHiddenClasses.add(cls[1]);
    }
  }
}
const clippingViolations = [];
const popupTagRe = /<(?:div|button|section)\b[^>]*?(?:class="[^"]*\bhud-modeles\b[^"]*"|role="dialog"|aria-haspopup="dialog")[^>]*>/gi;
const knownContainers = ['composeur-pill-gauche', 'composeur-ligne-outils', 'composeur-barre', 'composeur-boite', 'composeur-inner'];
for (const kc of knownContainers) {
  if (overflowHiddenClasses.has(kc) && popupTagRe.test(html)) {
    clippingViolations.push(`.${kc} a overflow:hidden/clip alors que le composeur héberge des popovers/dialogues`);
  }
}
check(clippingViolations.length === 0, `Aucun conteneur du composeur avec overflow:hidden/clip (${clippingViolations.join('; ') || 'clean'})`);

if (errors.length) {
  console.error('\nCSS & JS GUARD FAILED:');
  errors.forEach((e) => console.error('  FAIL:', e));
  process.exit(1);
}
console.log('CSS & JS GUARD: ALL INVARIANTS PASSED\n');
