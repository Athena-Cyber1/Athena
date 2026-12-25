const fs = require('fs');
const path = require('path');
const dir = path.join(__dirname, '..', 'docs');
const h = fs.readFileSync(path.join(dir, 'index.html'), 'utf8');

/* v20261007 (B1) : ce script DIAGNOSTIQUE depuis toujours, mais ne faisait
   jamais échouer le build : `npm run check` et l'étape CI « Static checks »
   sortaient en 0 même avec `MISSING=["hud-fichier"]`. Un contrôle qui ne peut
   pas échouer n'est pas un contrôle. On accumule désormais les anomalies
 *bloquantes* et on fixe process.exitCode — sans casser l'usage en lecture
   (les avertissements restent affichés). */
const bloquants = [];
const signaler = (msg) => { bloquants.push(msg); console.error('  BLOQUANT ' + msg); };

/* Les scripts inline et les styles NE sont pas du HTML : on les retire avant
   de compter les balises (sinon `if (a<b)` ou `i < 3` devient une « balise »
   et le rapport perd tout son sens). */
const htmlScan = h
  .replace(/<script\b[\s\S]*?<\/script>/gi, '')
  .replace(/<style\b[\s\S]*?<\/style>/gi, '')
  .replace(/<!--[\s\S]*?-->/g, '');

const voids = new Set(['area','base','br','col','embed','hr','img','input','link','meta','param','source','track','wbr']);
const re = /<(\/?)([a-zA-Z][a-zA-Z0-9-]*)([^>]*?)(\/?)>/g;
let m, stack = [], errs = [];
while ((m = re.exec(htmlScan))) {
  const close = m[1] === '/', tag = m[2].toLowerCase(), self = m[4] === '/';
  if (voids.has(tag) || self) continue;
  if (!close) stack.push({ tag, i: m.index });
  else {
    if (stack.length === 0) { errs.push('extra </' + tag + '> at ' + m.index); continue; }
    const top = stack.pop();
    if (top.tag !== tag) errs.push('mismatch: <' + top.tag + '> closed by </' + tag + '> at ' + m.index);
  }
}
for (const s of stack) errs.push('unclosed <' + s.tag + '> at ' + s.i);
console.log(errs.length ? errs.join('\n') : 'HTML tags balanced');
if (errs.length) signaler(errs.length + ' probleme(s) de balisage HTML');

const ids = [...h.matchAll(/id="([^"]+)"/g)].map(x => x[1]);
const dups = [...new Set(ids.filter((v, i) => ids.indexOf(v) !== i))];
console.log('ids=' + ids.length + ' dups=' + JSON.stringify(dups));
if (dups.length) signaler('id duplique(s) : ' + dups.join(', '));

const js = fs.readFileSync(path.join(dir, 'chat-demo.js'), 'utf8');
/* v20261007 (ey) : une ERREUR DE SYNTAXE dans chat-demo.js etait invisible ici.
   Le fichier a ete casse (`Missing catch or finally after try`) et ce controle
   a affiche « aucune anomalie bloquante » : il verifiait des chaines de
   caracteres, jamais le parsing. Or chat-demo.js EST l'application ; une
   accolade de trop et toute la page est morte, sans qu'aucune porte ne
   bronche. On compile donc le fichier pour de vrai.
   `vm.Script` parse SANS executer : rien ne tourne, aucun effet de bord. */
try {
  new (require('vm').Script)(js, { filename: 'docs/chat-demo.js' });
} catch (e) {
  signaler('chat-demo.js ne compile pas : ' + e.message);
}

/* v20261007 (fb) : meme coup pour le CSS. En retirant un selecteur
   `.btn-nav.nav-occupe .hnav-badge` d'une liste dont l'accoladeOuvrante etait
   a la LIGNE SUIVANTE, la declaration `animation: none` a disparu avec — le
   fichier ne compilait plus du tout et `tools/check.js` affichait
   « aucune anomalie bloquante ». On verifie donc l'equilibrage des accolades,
   hors commentaires et hors chaines. */
(function verifieCSS() {
  const chemin = path.join(__dirname, '..', 'design', 'athena-demo.css');
  if (!fs.existsSync(chemin)) return;
  const brut = fs.readFileSync(chemin, 'utf8');
  const sans = brut
    .replace(/\/\*[\s\S]*?\*\//g, '')          // commentaires
    .replace(/"(?:[^"\\]|\\.)*"/g, '""')      // chaines doubles
    .replace(/'(?:[^'\\]|\\.)*'/g, "''")      // chaines simples
    .replace(/data:image\/svg\+xml,[^)]*\)/g, 'url()');
  const ouvrantes = (sans.match(/\{/g) || []).length;
  const fermantes = (sans.match(/\}/g) || []).length;
  if (ouvrantes !== fermantes) {
    signaler('athena-demo.css : accolades desequilibrees (' + ouvrantes + ' ouvrantes, ' + fermantes + ' fermantes)');
  }
  /* un selecteur suivi d'un autre selecteur sans accolade : la liste a ete
     cassee en retirant un membre (le piege ci-dessus). */
  const orphelin = sans.match(/^\s*[,]\s*$/m);
  if (orphelin) signaler('athena-demo.css : selecteur orphelin (virgule seule sur une ligne)');
})();
/* v20261007 (B1/U1) : on scannait UNIQUEMENT `getElementById("x")`. Or le code
   utilise massivement l'alias `$('x')` — `const statutEl = $('statut')` n'était
   donc jamais vérifié, et #statut/#dot ont pu disparaître du HTML sans que
   l'outil ne voie rien (la garde `if (!statutEl) return` masquait la panne).
   Les deux formes sont désormais détectées. */
const besoin = [];
for (const m of js.matchAll(/getElementById\(\s*["'`]([^"'`]+)["'`]\s*\)/g)) besoin.push(m[1]);
for (const m of js.matchAll(/(?:^|[^.\w$])\$\(\s*["'`]([a-z][a-z0-9-]*)["'`]\s*\)/g)) besoin.push(m[1]);
const need = [...new Set(besoin)];
/* Ids créés DYNAMIQUEMENT par le JS : détectés automatiquement
   (`document.createElement(...)` puis `.id = '…'`), au lieu d'une liste
   manuelle quiothekait déjà un faux positif (`hud-fichier`). */
const dyn = new Set([
  'entrainement-exemples','entrainement-progres','entrainement-sujets','entrainement-web','entrainement-info','entrainement-lancer',
  'import-fichiers','bandeau-stockage',
]);
for (const m2 of js.matchAll(/\.id\s*=\s*["'`]([^"'`]+)["'`]/g)) dyn.add(m2[1]);
for (const m2 of js.matchAll(/\.id\s*=\s*["'`]([^"'`]*?)["'`]\s*\+\s*[A-Za-z_$][\w$]*/g)) dyn.add(m2[1] + '#suffixe');
/* Affectations par variable (`hud.id = CLE_HUD` avec `const CLE_HUD = 'hud-fichier'`)
   : on récupère les littéraux affectés à des constantes et on les accepte. */
for (const m2 of js.matchAll(/(?:const|let|var)\s+[A-Za-z_$][\w$]*\s*=\s*["'`]([a-z][a-z0-9-]{2,})["`]/gi)) dyn.add(m2[1]);
const missing = need.filter(i => !ids.includes(i) && !dyn.has(i));
console.log('JS needs=' + need.length + ' (dynamiques=' + dyn.size + ') MISSING=' + JSON.stringify(missing));
if (missing.length) signaler('id appele par le JS mais absent du HTML : ' + missing.join(', '));
/* v20261007 (dq) : nav-artefacts et nav-code sortent du contrat — boutons
   retirés de la barre latérale. Le contrat décrit l'interface ACTUELLE, donc
   le faire échouer ici aurait signalé une régression inexistante. */
const uiContract = ['side-nav', 'nav-projets', 'nav-personnaliser', 'titre-conversation', 'btn-sidebar-droite', 'sidebar-droite', 'saisie-mirror'];
const uiMissing = uiContract.filter(i => !ids.includes(i) && !h.includes('class="' + i) && !h.includes(' ' + i + '"') && !h.includes(i + ' '));
console.log('UI contract missing=' + JSON.stringify(uiMissing));
if (uiMissing.length) signaler('contrat UI manquant : ' + uiMissing.join(', '));

const needClasses = ['chat-shell', 'page-demo'];
for (const c of needClasses) console.log('class ' + c + ': ' + (h.includes('class="' + c) || h.includes(' ' + c + '"') || h.includes(c + ' ')));

if (!fs.existsSync(path.join(dir, 'design'))) {
  signaler('miroirs générés absents (docs/design) — lancez d\'abord : node tools/prepare-assets.js (ou npm run check)');
}
const scripts = [...h.matchAll(/<script src="([^"]+)"/g)].map(x => x[1]);
console.log('scripts: ' + JSON.stringify(scripts));
for (const s of scripts) {
  const clean = s.replace(/\?[^*]*$/, '').replace('./', '');
  const f = path.join(dir, clean);
  const ok = fs.existsSync(f);
  console.log('  ' + s + ' exists=' + ok);
  if (!ok) signaler('script reference absent : ' + s);
}
const css = [...h.matchAll(/<link rel="stylesheet" href="([^"]+)"/g)].map(x => x[1]);
for (const s of css) {
  const clean = s.replace(/\?[^*]*$/, '').replace('./', '');
  const f = path.join(dir, clean);
  const ok = fs.existsSync(f);
  console.log('  css ' + s + ' exists=' + ok);
  if (!ok) signaler('feuille de style absente : ' + s);
  /* v20261007 (dh) : EQUILIBRE DES ACCOLADES.
     check.js ne lisait pas le CSS. Une édition qui tronque une règle (fermeture
     ou sélecteur suivant mangé) laissait des déclarations orphelines et le
     site perdait des styles — sans qu'aucun contrôle ne bronche, puisque le
     fichier existe et que le HTML reste valide. On compte la profondeur. */
  if (ok) {
    const texte = fs.readFileSync(f, 'utf8');
    let profondeur = 0, premierNégatif = 0, ligne = 1;
    for (let i = 0; i < texte.length; i++) {
      const c = texte[i];
      if (c === '\n') ligne++;
      else if (c === '{') profondeur++;
      else if (c === '}') {
        profondeur--;
        if (profondeur < 0 && !premierNégatif) { premierNégatif = ligne; profondeur = 0; }
      }
    }
    const equilibre = profondeur === 0 && !premierNégatif;
    console.log('  css ' + s + ' accolades=' + (equilibre ? 'equilibrees' : 'DESEQUILIBREES (profondeur ' + profondeur + ', fermeture orpheline L' + premierNégatif + ')'));
    if (!equilibre) signaler('CSS desequilibre : ' + s + ' (accolades)');
  }
}
/* v20261011 (fa) — INVALIDATION DE CACHE.
   La coloration syntaxique a ete livree sans que `chat-demo.js` ni
   `athena-demo.css` changent de `?v=`. Un navigateur ayant visite le site
   avant a continue de servir l'ancien JS et l'ancien CSS : aucune
   coloration, et — bien pire — AUCUNE erreur. La panne la plus silencieuse
   du fichier, et la seule qui ne se voyait qu'a l'usage.
   Le controle compare l'empreinte reelle des fichiers servis a celle du
   manifeste : un contenu modifie sans regenereer le `?v=` echoue. */
try {
  require('./cache-version.js').verifie();
} catch (e) {
  signaler('controle de cache indisponible : ' + e.message);
}

/* Garde sur le dossier ui/ (refactorisation modulaire en cours) :
   vérifie que les scripts/CSS référencés existent, compilent/s'équilibrent,
   et que api-shim.js + keys.js ne dérivent pas de docs/. */
(function verifieUiModulaire() {
  const uiDir = path.join(__dirname, '..', 'ui');
  const uiHtmlPath = path.join(uiDir, 'index.html');
  if (!fs.existsSync(uiHtmlPath)) return;
  const uiHtml = fs.readFileSync(uiHtmlPath, 'utf8');
  for (const m of uiHtml.matchAll(/<script src="([^"]+)"/g)) {
    const clean = m[1].replace(/\?[^*]*$/, '').replace(/^\.\//, '');
    const f = path.join(uiDir, clean);
    if (!fs.existsSync(f)) {
      signaler('ui/ script absent : ' + m[1]);
    } else if (clean.startsWith('js/')) {
      try {
        new (require('vm').Script)(fs.readFileSync(f, 'utf8'), { filename: 'ui/' + clean });
      } catch (e) {
        signaler('ui/' + clean + ' ne compile pas : ' + e.message);
      }
    }
  }
  for (const m of uiHtml.matchAll(/<link rel="stylesheet" href="([^"]+)"/g)) {
    const clean = m[1].replace(/\?[^*]*$/, '').replace(/^\.\//, '');
    const f = path.join(uiDir, clean);
    if (!fs.existsSync(f)) {
      signaler('ui/ CSS absent : ' + m[1]);
    } else {
      const brut = fs.readFileSync(f, 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/"(?:[^"\\]|\\.)*"/g, '""')
        .replace(/'(?:[^'\\]|\\.)*'/g, "''")
        .replace(/data:image\/svg\+xml,[^)]*\)/g, 'url()');
      const ouv = (brut.match(/\{/g) || []).length;
      const fer = (brut.match(/\}/g) || []).length;
      if (ouv !== fer) signaler('ui/' + clean + ' : accolades desequilibrees (' + ouv + '/' + fer + ')');
    }
  }
  for (const miroir of ['api-shim.js', 'keys.js']) {
    const a = path.join(dir, miroir);
    const b = path.join(uiDir, miroir);
    if (fs.existsSync(a) && fs.existsSync(b)) {
      const norm = (p) => fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n');
      if (norm(a) !== norm(b)) {
        signaler('ui/' + miroir + ' diverge de docs/' + miroir + ' (synchroniser pour eviter la derive)');
      }
    }
  }
  for (const [srcRel, uiRel] of [
    ['ux-plus.js', path.join('js', 'ux-plus.js')],
    ['completion-engine.js', path.join('js', 'completion-engine.js')],
    ['sandbox-tools.js', path.join('js', 'sandbox-tools.js')],
  ]) {
    const uxA = path.join(dir, srcRel);
    const uxB = path.join(uiDir, uiRel);
    if (fs.existsSync(uxA) && fs.existsSync(uxB)) {
      const norm = (p) => fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n');
      if (norm(uxA) !== norm(uxB)) {
        signaler('ui/' + uiRel.replace(/\\/g, '/') + ' diverge de docs/' + srcRel + ' (synchroniser pour eviter la derive)');
      }
    }
  }
  console.log('ui/ modulaire verifie');
})();

console.log(bloquants.length ? 'ECHEC : ' + bloquants.length + ' anomalie(s) bloquante(s)' : 'OK : aucune anomalie bloquante');
if (bloquants.length) process.exitCode = 1;
console.log('done');
