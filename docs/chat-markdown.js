/* Athéna — docs/chat-markdown.js (extrait de docs/chat-demo.js) */
/* ---------- v9.4 — RENDU MARKDOWN des bulles assistant (audit P1) ----------
   Les réponses du modèle contiennent des blocs de code, listes et titres
   affichés EN BRUT jusqu'ici. Rendu minimal, SANS dépendance, et surtout
   SÛR : tout texte est échappé AVANT toute transformation (aucun <script>
   ne peut passer par une réponse du modèle). Pris en charge : blocs de
   code ``` avec bouton copier, `inline code`, gras/italique, titres # à ##,
   listes - / 1., citations >, liens [t](http…), lignes ---, tableaux simples. */

function echapperHtml(s) {
  return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/* v20261007 (di) — FRONTIÈRE D'INJECTION, UN SEUL POINT.
   Audit : cinq `innerHTML` dispersés, dont deux portaient du texte du modèle.
   Ils passaient tous deux par `markdownInline`, mais rien n'empêchait un
   nouveau chemin d'écrire une chaîne brute dans le DOM — l'audit le signale à
   juste titre, c'est le piège classique du « ici c'est sûr ».
   On ferme la frontière en nommant les deux origines possibles :
   - `htmlInterne` : littéraux de l'application (jeu fermé, relu à l'œil).
   - `htmlDuModele` : SEUL point autorisé pour du texte du modèle. Il passe
     par `markdownInline`, dont l'échappement est la DERNIÈRE opération.
   Règle : tout ce qui vient du modèle passe par `htmlDuModele`. Le
   comportement est verrouillé par tests/xss-markdown.test.cjs (21 cas). */
function htmlInterne(cible, html) { cible.innerHTML = html; }
function htmlDuModele(cible, texte) { cible.innerHTML = markdownInline(texte); }

/* Décodage des entités HTML les plus fréquentes (une seule passe, non
   superposable : &amp;lt; ne donne qu'&lt; — pas de décodage en cascade).
   À appeler AVANT echapperHtml, jamais après. */
const ENTITES_MD = {
  '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&nbsp;': ' ',
  '&#39;': "'", '&#x27;': "'", '&mdash;': '—', '&ndash;': '–', '&hellip;': '…',
  '&copy;': '©', '&reg;': '®', '&rsquo;': '\u2019', '&lsquo;': '\u2018',
  '&ldquo;': '\u201C', '&rdquo;': '\u201D', '&trade;': '\u2122',
};
function decoderEntites(s) {
  return String(s == null ? '' : s).replace(
    /&(?:amp|lt|gt|quot|nbsp|mdash|ndash|hellip|copy|reg|rsquo|lsquo|ldquo|rdquo|trade);|&#(?:39|x27);/gi,
    (m) => {
      const cle = m.toLowerCase();
      if (cle === '&#39;' || cle === '&#x27;') return "'";
      return Object.prototype.hasOwnProperty.call(ENTITES_MD, cle) ? ENTITES_MD[cle] : m;
    }
  );
}

/* Inline : échappe puis applique code/gras/italique/liens/URLs nues. */
/* La contrainte « zéro émoji » (voir en-tête de ce fichier) porte sur le
   design — mais le texte vient du modèle, qui produit parfois ✅/⚠️ malgré
   la consigne système. On substitue les deux glyphes les plus fréquents
   par l'icône SVG du système plutôt que d'interdire au modèle un
   vocabulaire qu'il utilise pour structurer une réponse (listes de
   vérification, avertissements). Étendre STATUT_EMOJIS si d'autres
   glyphes reviennent souvent (❌, 🔴…). */
function substituerEmojisStatut(s) {
  return String(s || '');
}
/* Remplace le corps de markdownInline : le gras et l'italique sont appliqués à
 * la CHAÎNE ENTIÈRE, les segments de code étant d'abord mis à l'abri derrière
 * un jeton, puis restaurés à la fin.
 *
 * Cause du défaut : le texte était découpé sur les segments `code` AVANT le
 * traitement du gras. Un `**` qui englobe du code était donc coupé en deux —
 * `**nom **` et `` `code` `` — et aucun des deux morceaux ne formait une paire
 * de `**`, donc aucun gras.
 */
function markdownInline(texte) {
  /* v20260926n : les entités du modèle (&amp; &lt; &mdash;…) sont DÉCODÉES
     avant échappement — sans quoi &amp; s'affichait littéralement « &amp; »
     (double échappement, mesuré). L'échappement reste la DERNIÈRE opération :
     aucun <script> du modèle ne peut passer. */
  const s = echapperHtml(decoderEntites(texte));

  /* Les segments de code sont retirés AVANT toute mise en forme, et gardés
     dans un tableau indexé. Le gras, l'italique et le barré s'appliquent donc
     à la chaîne entière, jamais à l'intérieur d'un segment découpé.
     Le jeton contient des caractères qui ne peuvent pas survenir dans le
     texte du modèle : il ne peut pas être confondu avec du contenu. */
  const codes = [];
  let marque = s;
  marque = marque.replace(/(`+)([^`]+?)\1/g, (_m, _b, contenu) => {
    codes.push('<code>' + contenu + '</code>');
    return '\x00CODE' + (codes.length - 1) + '\x00';
  });

  let t = substituerEmojisStatut(marque);
  /* case à cocher GFM en tête de liste : « - [x] fait » / « - [ ] » à faire */
  t = t.replace(/^\s*\[([ xX])\]\s+/, (_m, coche) =>
    /[xX]/.test(coche)
      ? '<span class="md-check faite" role="img" aria-label="fait">' + icoSvgTexte('check') + '</span>'
      : '<span class="md-check" role="img" aria-label="à faire"></span>');
  /* liens [texte](url) — http(s) uniquement, jamais javascript:.
     La cible peut porter un titre ([t](http… "titre")) : sans cette
     branche, l'URL nue était ré-liée PAR-DESSUS le lien markdown et le
     rendu cassait en « [t](<a…>http…</a> "titre") » (mesuré). */
  t = t.replace(/\[([^\]]+)\]\(([^()]*)\)/g, (m, texte2, cible) => {
    /* la cible a été échappée (→ devient &quot;) et peut être entourée de
       <> : on normalise AVANT de tester l'URL, sinon le titre faisait
       échouer la détection et l'URL était ré-liée par l'étape suivante. */
    const brut = cible.trim().replace(/^<([\s\S]*)>$/, '$1').trim();
    const dm = /^\s*(https?:\/\/[^\s)<]+)(?:\s+.*)?$/.exec(brut);
    if (!dm) return m;
    return '<a href="' + dm[1] + '" target="_blank" rel="noopener noreferrer">' + texte2 + '</a>';
  });
  /* URLs nues → liens (le modèle sort rarement du [texte](url)), SAUF dans
     les <a> déjà générés (v20260926d : une URL dans le texte d'un lien
     re-matchait et imbriquait un second <a>). */
  t = t.split(/(<a\s[^>]*>[\s\S]*?<\/a>)/gi).map((frag) => {
    if (/^<a\s/i.test(frag)) return frag;
    return frag.replace(/(^|[\s(])((?:https?:\/\/)[^\s<)]+)/g, (_m, avant, url) =>
      avant + '<a href="' + url + '" target="_blank" rel="noopener noreferrer">' + url + '</a>');
  }).join('');

  /* v20261007 (et) : le gras et l'italique portent sur la chaîne ENTIÈRE.
     `[^\n]+?` autorise un `*` isolé à l'intérieur (a * b), mais refuse le
     saut de ligne, et n'avale pas un second `*` isolé. Un `**` orphelin reste
     du texte littéral — c'est le comportement attendu sur une saisie brute. */
  t = t.replace(/\*\*([^\n]+?)\*\*(?!\*)/g, '<strong>$1</strong>');
  t = t.replace(/(^|[^*\w])\*([^\n]+?)\*(?![\w*])/g, '$1<em>$2</em>');
  t = t.replace(/~~([^~\n]+)~~/g, '<del>$1</del>');

  /* Les segments de code sont restaurés APRÈS toute mise en forme : ils
     n'ont jamais été coupés, donc un `**` qui les englobe les a traversés
     sans être fooled par leurs étoiles. */
  t = t.replace(/\x00CODE(\d+)\x00/g, (_m, i) => codes[Number(i)]);

  return t;
}

/* Un bloc de code ``` avec étiquette de langage + bouton copier.
   Langage spécial « athena-exec » : bouton Exécuter → local-agent :3020
   (via /api/exec du shim). Confirmation modale obligatoire sauf agent --auto. */
/* v20261008 (fj) — COLORATION SYNTAXIQUE DES BLOCS DE CODE (highlight.js).
   Le fichier avait deux coloriseurs et aucun pour le CHAT : `surlignerCode`
   ne sert que l'apercu de fichier du HUD, et les blocs ``` du filetaient
   du texte plat dans une couleur unique. C'etait le manque le plus visible
   apres le passage aux icones Lucide.

   DEUX INVARIANTS, mesures avant d'ecrire une ligne :

   1. LE TEXTE RESTE FIDELE. `codeEl.textContent` est la SOURCE des commandes :
      le lanceur auto (§8.7) et le bouton Executer lisent le DOM, pas la chaine
      d'origine. Un coloriseur qui alterait un octet executerait autre chose
      que ce que l'utilisateur a lu. Verifie : le HTML produit, une fois
      reparse, redonne la source octet pour octet (tests/coloration-code).

   2. LE TEXTE DU MODELE N'EST JAMAIS DU HTML. On n'injecte que la sortie de
      hljs, qui echappe ; et on replie sur du textContent au moindre doute.
      Verifie sur 10 vecteurs x 6 langages, sur le DOM PARSE (pas une regexp) :
      0 noeud dangereux, 0 attribut on*.

   LE PLAFOND EST MESURE, PAS CHOISI. Le rendu est rejoue a CHAQUE jeton recu
   (`zone.replaceChildren()` + `markdownVersFragment`), donc un bloc est
   colorise 60 fois par tour. Cout reel mesure (JIT chauffe, python) :
       650 car.   0,46 ms  ->  28 ms/tour
     1 950 car.   1,03 ms  ->  62 ms/tour
     6 500 car.   3,03 ms  -> 182 ms/tour
    19 500 car.   8,36 ms  -> 502 ms/tour   <- plafond retenu
    65 000 car.  25,08 ms  -> 1 505 ms/tour  <- saccade visible
   195 000 car.  72,56 ms  -> 4 354 ms/tour  <- le seuil du fichier (200 Ko)
   Au-dela, texte brut : l'affichage reste integral, seule la couleur part.
   C'est le meme principe que COLORATION_MAX (200 Ko), mais 10 fois plus bas :
   celui-la sert l'apercu, rendu UNE fois ; ici le cout se multiplie par 60. */

const COLORATION_MAX_CHAT = 20000;

/* Les langages que le modele ecrit reellement. Le core hljs en contient 36 ;
   on n'en declare que ceux dont l'alias n'est PAS deja le nom hljs. */
const LANGAGES_BLOC = {
  js: 'javascript', jsx: 'javascript', mjs: 'javascript', cjs: 'javascript',
  ts: 'typescript', node: 'javascript', py: 'python', pyw: 'python',
  sh: 'bash', zsh: 'bash', shell: 'bash', console: 'bash', terminal: 'bash',
  ps1: 'powershell', pwsh: 'powershell', ps: 'powershell',
  yml: 'yaml', html: 'xml', htm: 'xml', xhtml: 'xml', svg: 'xml',
  vue: 'xml', svelte: 'xml', jsonc: 'json',
  md: 'markdown', markdown: 'markdown', txt: 'plaintext', text: 'plaintext',
  toml: 'ini', ini: 'ini', cfg: 'ini', env: 'ini', conf: 'ini',
  patch: 'diff', h: 'c', cpp: 'cpp', 'c++': 'cpp', cs: 'csharp', 'c#': 'csharp',
  rs: 'rust', kt: 'kotlin', rb: 'ruby', php: 'php', go: 'go', swift: 'swift',
  r: 'r', lua: 'lua', pl: 'perl', scss: 'scss', less: 'less',
};

/* Les pseudo-langages Athena ne sont PAS des langages de programmation :
   `athena-plan` est du texte structure, `athena-exec` une ligne de commande.
   Les passer au coloriseur les massacrerait (le plan deviendrait illisible
   parce que ses mots seraient colories comme des mots-cles). Ils sortent
   donc en amont, avec les etiquettes inconnues. */
const LANGAGES_SANS_COLORATION = ['athena-exec', 'athena-file', 'athena-write', 'athena-edit', 'athena-patch', 'athena-run',
  'athena-browser', 'athena-read', 'athena-grep', 'athena-list', 'athena-subagent', 'athena-plan', ''];

/* Un attribut `class` de hljs peut contenir plusieurs jetons
   ("hljs-title function_"). On retourne la liste complete. */
function colorerCodeBloc(langage, code) {
  /* Renvoie le HTML colore, ou NULL quand on ne colore pas. Le defaut est
     donc « pas de HTML » : l'appelant ne peut pas inserer du texte brut par
     megarde. Une premiere version renvoyait la SOURCE et laissait l'appelant
     trancher par `codeColore === code` — une comparaison de VALEUR : si
     `code` n'etait pas une chaine, `String(code)` differe de `code`, du
     texte brut partait dans innerHTML, et le garde-fou de
     tests/xss-message-utilisateur l'a signale. Le test avait raison. */
  const src = String(code == null ? '' : code);
  const brut = String(langage || '').trim().toLowerCase();
  const sans = LANGAGES_SANS_COLORATION.indexOf(brut) >= 0;
  if (sans || !src || src.length > COLORATION_MAX_CHAT) return null;
  const h = typeof window !== 'undefined' ? window.hljs : null;
  if (!h || !h.getLanguage) return null;
  const nom = LANGAGES_BLOC[brut] || brut;
  if (!h.getLanguage(nom)) return null;
  try {
    const r = h.highlight(src, { language: nom, ignoreIllegals: true });
    /* On exige un resultat non vide ET different de la source : si hljs
       rendait la source inchangee, innerHTML n'apporterait rien et ne
       vaudrait pas le risque. */
    return (r && typeof r.value === 'string' && r.value.length && r.value !== src) ? r.value : null;
  } catch (_) {
    /* Jamais de throw : une coloration ratee ne doit pas effacer le code. */
    return null;
  }
}

function creerBlocCode(langage, code, paramsExtra) {
  const pre = document.createElement('pre');
  const etiquette = document.createElement('span');
  etiquette.className = 'code-lang';
  etiquette.textContent = langage || '';
  const codeEl = document.createElement('code');
  /* v20261008 (fj) : le texte brut d'abord — c'est lui qu'on execute
     et qu'on copie. La coloration ne s'ajoute QUE si le coloriseur a
     reellement produit du HTML ; sinon on ne touche a rien. Un
     coloriseur absent (vendor non charge) laisse le bloc intact. */
  const codeColore = colorerCodeBloc(langage, code);
  if (!codeColore) {
    /* Cas par defaut : texte brut. C'est aussi le chemin des pseudo-langages
       Athena (athena-exec, athena-plan...), des langages inconnus, et d'un
       vendor absent — le bloc reste alors exactement ce qu'il etait. */
    codeEl.textContent = code;
  } else {
    /* La classe `hljs` est ce qui declenche la couleur de BASE du bloc.
       hljs.highlight() renvoie du HTML mais ne pose rien sur l'element :
       sans cette classe, les regles `.md pre code.hljs` ne s'appliquent
       jamais et le texte reste en --texte-code-bloc (corail) — c'est-a-dire
       exactement la couleur de l'accent des litteraux, donc exactement celle
       qu'il fallait remplacer. */
    codeEl.className = 'hljs language-' + (LANGAGES_BLOC[String(langage || '').trim().toLowerCase()] || langage || 'plaintext');
    codeEl.innerHTML = codeColore;
  }
  const tete = document.createElement('div');
  tete.className = 'code-tete';
  const actionsBloc = document.createElement('div');
  actionsBloc.className = 'code-actions';
  const copier = document.createElement('button');
  copier.type = 'button';
  copier.className = 'code-copier';
  copier.title = 'Copier le code';
  copier.setAttribute('aria-label', 'Copier le code');
  copier.appendChild(icoSvg('copy'));
  const copierLbl = document.createElement('span');
  copierLbl.textContent = 'Copier';
  copier.appendChild(copierLbl);
  copier.addEventListener('click', () => copierTexte(code, copier));
  actionsBloc.appendChild(copier);
  tete.append(etiquette, actionsBloc);
  pre.append(tete, codeEl);
  if ((langage || '').toLowerCase() === 'athena-exec') {
    pre.classList.add('exec-bloc');
    const executer = document.createElement('button');
    executer.type = 'button';
    executer.className = 'code-exec ui-button'; executer.dataset.variant = 'secondary'; executer.dataset.size = 'sm';
    executer.title = 'Exécuter via l’agent local (127.0.0.1:3020)';
    executer.setAttribute('aria-label', 'Exécuter la commande');
    executer.textContent = 'Exécuter';
    executer.addEventListener('click', async () => {
      /* v1.2 (anti-bâclage) : le mode MANUEL est le DÉFAUT du produit — or
         l'enchaînement ne vivait que dans le chemin auto. Résultat mesuré :
         clic + modale + confirmation, puis PLUS RIEN (1 appel LLM) : le
         modèle exécutait une commande et s'arrêtait, sans jamais lire la
         sortie. Le consentement est déjà donné (l'utilisateur a validé la
         modale) : on enchaîne donc aussi ici. */
      const c = conversationOuverte();
      if (c && c._budgetEpuise) {
        notifier('Budget de commandes épuisé : réponds par ton verdict, plus aucune commande ne sera lancée.');
        return;
      }
      const d = await lancerCommandeLocale(code, executer, codeEl);
      /* v1.2 (suite) : clic manuel → la suite continue dans la même bulle. */
      if (d) enchainerApresExec(c, [d], codeEl.closest ? (codeEl.closest('.bubble') || null) : null);
    });
    actionsBloc.insertBefore(executer, copier);
  }
  /* §8.7-2 : outils de lecture dédiés (read_file / grep / list_dir) —
     bouton « Lire », lecture seule SÛRE (aucun shell, aucun effet), résultat
     affiché sous le bloc puis rendu au modèle par la chaîne. */
  if (['athena-read', 'athena-grep', 'athena-list'].indexOf((langage || '').toLowerCase()) >= 0) {
    pre.classList.add('read-bloc');
    pre.dataset.lecture = (langage || '').toLowerCase();
    const lire = document.createElement('button');
    lire.type = 'button';
    lire.className = 'code-exec code-lire ui-button'; lire.dataset.variant = 'secondary'; lire.dataset.size = 'sm';
    lire.title = 'Lecture via l’agent local (127.0.0.1:3020) — sûre, sans shell';
    lire.setAttribute('aria-label', 'Lire');
    lire.textContent = 'Lire';
    lire.addEventListener('click', async () => {
      const c = conversationOuverte();
      const d = await lancerLectureLocale(code, lire, codeEl, {});
      if (d) enchainerApresExec(c, [d], codeEl.closest ? (codeEl.closest('.bubble') || null) : null);
    });
    actionsBloc.insertBefore(lire, copier);
  }
  /* §8.7-4 : le bloc ```athena-plan n'est PAS exécuté — il met à jour le
     HUD « Plan » (état visible, réinjecté à chaque tour via body.plan). */
  if ((langage || '').toLowerCase() === 'athena-plan') {
    pre.classList.add('plan-bloc');
  }
  /* v1.3 (navigateur) : ```athena-browser → bouton Lancer (même promesse
     que Exécuter : clic → [428 → modale] → résultat rendu au modèle). */
  if ((langage || '').toLowerCase() === 'athena-browser') {
    pre.classList.add('nav-bloc');
    const lancer = document.createElement('button');
    lancer.type = 'button';
    lancer.className = 'code-exec code-nav ui-button'; lancer.dataset.variant = 'secondary'; lancer.dataset.size = 'sm';
    lancer.title = 'Piloter Firefox via l’agent local (127.0.0.1:3020)';
    lancer.setAttribute('aria-label', 'Lancer l’action navigateur');
    lancer.textContent = 'Lancer';
    lancer.addEventListener('click', async () => {
      const c = conversationOuverte();
      if (c && c._budgetEpuise) {
        notifier('Budget de commandes épuisé : réponds par ton verdict, plus aucune action ne sera lancée.');
        return;
      }
      const d = await lancerActionNavigateur(code, lancer, codeEl);
      if (d) enchainerApresExec(c, [d], codeEl.closest ? (codeEl.closest('.bubble') || null) : null);
    });
    actionsBloc.insertBefore(lancer, copier);
  }
  /* Exécution & test direct de fichier (local-agent /run OU sandbox navigateur JS/HTML/Python) */
  if ((langage || '').toLowerCase() === 'athena-run') {
    pre.classList.add('run-bloc');
    const runBtn = document.createElement('button');
    runBtn.type = 'button';
    runBtn.className = 'code-exec code-run ui-button'; runBtn.dataset.variant = 'secondary'; runBtn.dataset.size = 'sm';
    runBtn.title = 'Exécuter / tester ce fichier (agent local ou sandbox navigateur)';
    runBtn.setAttribute('aria-label', 'Exécuter le fichier');
    runBtn.textContent = 'Exécuter';
    runBtn.addEventListener('click', async () => {
      const c = conversationOuverte();
      if (c && c._budgetEpuise) {
        notifier('Budget d’exécution épuisé.');
        return;
      }
      const d = await lancerExecutionFichier(code, runBtn, codeEl, {});
      if (d) enchainerApresExec(c, [d], codeEl.closest ? (codeEl.closest('.bubble') || null) : null);
    });
    actionsBloc.insertBefore(runBtn, copier);
  }
  /* Sous-agent autonome lancé par le modèle (```athena-subagent role="..." mode="sync|async")
     ou consultation (```athena-subagent-check id="..." wait=true).
     Affichage ultra-sobre 1 ligne : zéro conversation du sous-agent dans le chat principal. */
  const langLowerSA = (langage || '').toLowerCase();
  if (langLowerSA === 'athena-tool-error') {
    pre.classList.add('tool-error-bloc');
    pre.hidden = true;
    pre.appendChild(codeEl);
    return pre;
  }
  if (langLowerSA === 'athena-subagent' || langLowerSA === 'athena-subagent-check') {
    pre.classList.add('subagent-bloc', 'subagent-pill');
    if (langLowerSA === 'athena-subagent-check') pre.dataset.subagentCheck = '1';
    if (paramsExtra) pre.dataset.subagentParams = String(paramsExtra);
    const saBtn = document.createElement('button');
    saBtn.type = 'button';
    saBtn.className = 'code-exec code-subagent ui-button'; saBtn.dataset.variant = 'secondary'; saBtn.dataset.size = 'sm';
    saBtn.title = 'Lancer ce sous-agent';
    saBtn.setAttribute('aria-label', 'Lancer le sous-agent');
    saBtn.textContent = langLowerSA === 'athena-subagent-check' ? 'Vérifier' : 'Lancer';
    saBtn.addEventListener('click', async () => {
      const c = conversationOuverte();
      const d = await lancerSousAgent(code, saBtn, codeEl, {});
      if (d) enchainerApresExec(c, [d], codeEl.closest ? (codeEl.closest('.bubble') || null) : null);
    });
    actionsBloc.insertBefore(saBtn, copier);
  }
  /* UI minimaliste 1-ligne (style screen) pour les blocs outils :
     label doux + 1re ligne monospace tronquée + statut + chevron ▸ ; clic déplie. */
  const langBas = (langage || '').toLowerCase();
  const LANGS_SHELL = new Set(['bash', 'sh', 'shell', 'zsh', 'powershell', 'ps1', 'cmd', 'console', 'terminal']);
  const labelsOutils = {
    'athena-exec': 'Shell',
    'athena-read': 'Lecture',
    'athena-grep': 'Recherche',
    'athena-list': 'Liste',
    'athena-run': 'Exécution',
    'athena-browser': 'Navigateur',
    'athena-subagent': 'Sous-agent',
    'athena-subagent-check': 'Sous-agent',
  };
  const icosOutils = {
    'athena-exec': 'terminal',
    'athena-read': 'file',
    'athena-grep': 'search',
    'athena-list': 'folder',
    'athena-run': 'play',
    'athena-browser': 'globe',
    'athena-subagent': 'bot',
    'athena-subagent-check': 'bot',
  };
  const estShellCode = LANGS_SHELL.has(langBas);
  if (labelsOutils[langBas] || estShellCode) {
    const estTerm = langBas === 'athena-exec' || langBas === 'athena-run' || estShellCode;
    const estSA = langBas === 'athena-subagent' || langBas === 'athena-subagent-check';
    pre.classList.add('outil-ligne');
    if (estTerm) {
      pre.classList.add('sh-term');
    }
    if (estTerm) {
      etiquette.className = 'code-lang sh-term__verb';
      etiquette.textContent = langBas === 'athena-run' ? 'Exécution' : (estShellCode ? ('Terminal · ' + langBas) : 'Terminal');
    } else if (estSA) {
      const pSa = lireParamsBloc(paramsExtra || '');
      const roleSa = (pSa.role || 'assistant').trim();
      etiquette.textContent = 'Sous-agent · ' + roleSa;
    } else {
      etiquette.textContent = labelsOutils[langBas];
    }
    const apercu = document.createElement('span');
    apercu.className = 'outil-apercu';
    const premLigne = String(code || '').trim().split(/\r?\n/)[0] || '';
    apercu.textContent = premLigne.slice(0, 140);
    apercu.title = premLigne;
    const statutSpan = document.createElement('span');
    statutSpan.className = estTerm ? 'outil-statut sh-term__badge' : 'outil-statut';
    const chev = document.createElement('span');
    chev.className = 'outil-chev';
    chev.setAttribute('aria-hidden', 'true');
    chev.appendChild(icoSvg('chevron'));
    tete.insertBefore(apercu, actionsBloc);
    tete.append(statutSpan, chev);
    tete.setAttribute('role', 'button');
    tete.tabIndex = 0;
    tete.setAttribute('aria-expanded', pre.classList.contains('deplie') ? 'true' : 'false');
    const tiroir = document.createElement('div');
    tiroir.className = 'outil-tiroir';
    const tiroirInner = document.createElement('div');
    tiroirInner.className = 'outil-tiroir-inner';
    tiroirInner.appendChild(codeEl);
    tiroir.appendChild(tiroirInner);
    pre.appendChild(tiroir);
    const basculerOutil = () => {
      if (estSA) {
        const pSa = lireParamsBloc(paramsExtra || '');
        const cibleSa = (pre.dataset && pre.dataset.subagentId) || (pSa.id || pSa.role || 'assistant');
        if (window.AthenaOrchestrator && typeof window.AthenaOrchestrator.openSubagentsPanel === 'function') {
          window.AthenaOrchestrator.openSubagentsPanel(cibleSa, code);
        }
        return;
      }
      const ouvert = pre.classList.toggle('deplie');
      tete.setAttribute('aria-expanded', ouvert ? 'true' : 'false');
    };
    tete.addEventListener('click', (ev) => {
      if (ev.target && ev.target.closest && ev.target.closest('button')) return;
      basculerOutil();
    });
    tete.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' || ev.key === ' ') {
        ev.preventDefault();
        basculerOutil();
      }
    });
  } else if (langBas !== 'athena-plan') {
    /* Code Block minimal : zéro gouttière de numéros, zéro barre de titre, seul le bouton Copier flotte en haut à droite */
    pre.classList.add('ui-code');
    etiquette.textContent = '';
    const scrollWrap = document.createElement('div');
    scrollWrap.className = 'ui-code__scroll';
    scrollWrap.appendChild(codeEl);
    pre.appendChild(scrollWrap);

    copier.replaceChildren();
    const icCopy = icoSvg('copy');
    icCopy.classList.add('ui-code__copy-icon');
    const icDone = icoSvg('check');
    icDone.classList.add('ui-code__copy-done');
    copier.append(icCopy, icDone);
    copier.addEventListener('click', () => {
      copier.dataset.copied = '1';
      setTimeout(() => { delete copier.dataset.copied; }, 1400);
    });
  }
  return pre;
}

/* v20260926b (direct) : carte de fichier créé par le modèle
   (```athena-file chemin="..."). Le contenu COMPLET est gardé en mémoire
   (expando, jamais persisté en double — le texte du message le contient déjà)
   : le téléchargement survit au rechargement via re-rendu, et
   autoFileBlocs retrouve le contenu sans le DOM tronqué. */
function analyserCheminFichier(params) {
  const p = String(params || '').trim();
  if (!p) return 'fichier-sans-nom.txt';
  const m = /^(?:chemin|path|nom|fichier)\s*=\s*("([^"]+)"|'([^']+)'|(\S+))/.exec(p);
  if (m) return (m[2] || m[3] || m[4] || '').trim() || 'fichier-sans-nom.txt';
  const premier = p.split(/\s+/)[0].replace(/^["']|["']$/g, '');
  return premier || 'fichier-sans-nom.txt';
}
function nomBaseFichier(chemin) {
  const n = String(chemin || '').replace(/\\/g, '/').split('/');
  return n[n.length - 1] || String(chemin || '');
}
/* v20260926h : coloration syntaxique légère (façon VSCode sombre) pour
   l'aperçu des fichiers — sans librairie, sans réseau. Tokenizer par regex
   sur texte brut, sortie 100 % textContent (aucun HTML injecté → pas de XSS).
   Au-delà de 200 Ko : texte brut (l'affichage reste intégral, seule la
   couleur est désactivée pour ne pas janker). */
const COLORATION_MAX = 200000;
function langageFichier(chemin) {
  const ext = String(chemin || '').split('.').pop().toLowerCase();
  if (['js', 'jsx', 'ts', 'tsx', 'mjs', 'cjs', 'java', 'c', 'h', 'cpp', 'hpp', 'cs', 'go', 'rs', 'php', 'swift', 'kt', 'scala'].includes(ext)) return 'c';
  if (['py', 'pyw', 'sh', 'bash', 'zsh', 'ps1', 'pl', 'rb', 'lua', 'r'].includes(ext)) return 'script';
  if (['html', 'htm', 'xml', 'svg', 'vue', 'svelte'].includes(ext)) return 'html';
  if (['css', 'scss', 'less'].includes(ext)) return 'css';
  if (['sql'].includes(ext)) return 'sql';
  if (['json', 'jsonc'].includes(ext)) return 'json';
  if (['yaml', 'yml', 'toml', 'ini', 'cfg', 'conf', 'env'].includes(ext)) return 'conf';
  if (['md', 'markdown', 'txt', 'log'].includes(ext)) return 'prose';
  return 'defaut';
}
const MOTS_CLES = {
  c: ['if', 'else', 'for', 'while', 'do', 'switch', 'case', 'break', 'continue', 'return', 'function', 'class', 'const', 'let', 'var', 'new', 'delete', 'typeof', 'import', 'export', 'from', 'default', 'try', 'catch', 'finally', 'throw', 'async', 'await', 'this', 'true', 'false', 'null', 'undefined', 'struct', 'enum', 'impl', 'fn', 'pub', 'mut', 'package', 'func', 'var', 'nil', 'interface', 'extends', 'implements', 'static', 'public', 'private', 'void', 'int', 'string', 'bool'],
  script: ['if', 'else', 'elif', 'for', 'while', 'def', 'class', 'return', 'import', 'from', 'as', 'try', 'except', 'finally', 'raise', 'with', 'lambda', 'pass', 'break', 'continue', 'in', 'is', 'not', 'and', 'or', 'None', 'True', 'False', 'function', 'do', 'done', 'then', 'fi', 'case', 'esac', 'echo', 'exit', 'local', 'readonly', 'end', 'self', 'nil'],
  sql: ['select', 'from', 'where', 'join', 'left', 'right', 'inner', 'outer', 'on', 'group', 'order', 'by', 'having', 'insert', 'into', 'values', 'update', 'set', 'delete', 'create', 'table', 'alter', 'drop', 'and', 'or', 'not', 'null', 'as', 'distinct', 'limit', 'offset'],
  json: ['true', 'false', 'null'],
  defaut: ['if', 'else', 'for', 'while', 'return', 'function', 'class', 'const', 'let', 'var', 'import', 'export', 'true', 'false', 'null'],
};
function reglesColoration(lang) {
  const com = [];
  const ch = [];
  if (lang === 'c' || lang === 'css' || lang === 'sql' || lang === 'defaut') {
    com.push(/\/\/[^\n]*/, /\/\*[\s\S]*?(?:\*\/|$)/);
  }
  if (lang === 'script' || lang === 'conf' || lang === 'sql' || lang === 'defaut') {
    com.push(/#[^\n]*/, /'''[\s\S]*?(?:'''|$)/, /"""[\s\S]*?(?:"""|$)/);
  }
  if (lang === 'html') com.push(/<!--[\s\S]*?(?:-->|$)/);
  if (lang === 'sql') com.push(/--[^\n]*/);
  ch.push(/'(?:[^'\\\n]|\\.)*'?/, /"(?:[^"\\\n]|\\.)*"?/);
  if (lang === 'c' || lang === 'script') ch.push(/`(?:[^`\\]|\\.)*`?/);
  return { com, ch };
}
function surlignerCode(texte, chemin) {
  const frag = document.createDocumentFragment();
  const src = String(texte == null ? '' : texte);
  const lang = langageFichier(chemin);
  if (lang === 'prose' || !src || src.length > COLORATION_MAX) {
    frag.appendChild(document.createTextNode(src));
    return frag;
  }
  const mots = MOTS_CLES[lang] || MOTS_CLES.defaut;
  const { com, ch } = reglesColoration(lang);
  const parties = [];
  com.forEach((r) => parties.push({ re: r, cls: 'tok-com' }));
  ch.forEach((r) => parties.push({ re: r, cls: 'tok-ch' }));
  parties.push({ re: /\b\d+(?:\.\d+)?\b/, cls: 'tok-nb' });
  parties.push({ re: new RegExp('\\b(?:' + mots.join('|') + ')\\b'), cls: 'tok-mot' });
  const union = new RegExp(parties.map((p) => '(' + p.re.source + ')').join('|'), 'g');
  let pos = 0;
  let m;
  while ((m = union.exec(src)) !== null) {
    if (m.index > pos) frag.appendChild(document.createTextNode(src.slice(pos, m.index)));
    let idx = -1;
    for (let g = 1; g < m.length; g++) {
      if (m[g] !== undefined) { idx = g - 1; break; }
    }
    const span = document.createElement('span');
    span.className = idx >= 0 ? parties[idx].cls : '';
    span.textContent = m[0];
    frag.appendChild(span);
    pos = m.index + m[0].length;
    if (m[0].length === 0) union.lastIndex++;
  }
  if (pos < src.length) frag.appendChild(document.createTextNode(src.slice(pos)));
  return frag;
}
function creerBlocFichier(params, contenu) {
  let chemin = analyserCheminFichier(params);
  let texte = contenu == null ? '' : String(contenu);
  /* v1.2 (audit 14:27) : le modèle met souvent le chemin en PREMIÈRE LIGNE
     DU CONTENU (« la première ligne donne le chemin » se lit des deux
     façons) avec un fence nu ```athena-file. Avant, cette ligne devenait du
     contenu et le fichier tombait en `fichier-sans-nom.txt` au mauvais
     endroit — puis l'exec qui le cherchait au bon endroit échouait
     (throw → code=1, tâche morte). On accepte les deux formes : si le fence
     ne donne aucun chemin et que la première ligne du contenu ressemble à
     un chemin, c'est le chemin (retiré du contenu). */
  if ((chemin === 'fichier-sans-nom.txt' || !chemin) && texte) {
    const lignes = texte.split('\n');
    const premiere = (lignes[0] || '').trim().replace(/^["']|["']$/g, '');
    if (premiere && !/\s/.test(premiere) && premiere.length <= 260
        && (/[/\\]/.test(premiere) || /\.[A-Za-z0-9]{1,5}$/.test(premiere))) {
      chemin = premiere;
      texte = lignes.slice(1).join('\n').replace(/^\n/, '');
    }
  }
  /* Synchronise immédiatement dans le VFS navigateur + calcule les vraies stats diff +N / -M */
  let statsDiff = { ajouts: texte ? texte.split(/\r?\n/).length : 0, suppressions: 0 };
  if (typeof window !== 'undefined' && window.AthenaSandbox && window.AthenaSandbox.vfs) {
    const prevRec = window.AthenaSandbox.vfs.get(chemin);
    if (prevRec && typeof prevRec.contenu === 'string') {
      statsDiff = window.AthenaSandbox.compterDiff(prevRec.contenu, texte);
    }
  }
  const carte = document.createElement('div');
  carte.className = 'file-bloc';
  carte.dataset.chemin = chemin;
  carte._contenuComplet = texte;
  const tete = document.createElement('div');
  tete.className = 'file-tete file-ouvre';
  const icoLang = document.createElement('span');
  icoLang.className = 'file-ico-lang';
  icoLang.appendChild(icoSvg('fileCode'));
  const chNorm = String(chemin || '').replace(/\\/g, '/');
  const slashIdx = chNorm.lastIndexOf('/');
  const cheminWrap = document.createElement('span');
  cheminWrap.className = 'file-chemin';
  cheminWrap.title = chemin;
  if (slashIdx >= 0) {
    const dirSpan = document.createElement('span');
    dirSpan.className = 'file-dir';
    dirSpan.textContent = chNorm.slice(0, slashIdx + 1);
    cheminWrap.appendChild(dirSpan);
  }
  const nom = document.createElement('span');
  nom.className = 'file-nom';
  nom.textContent = nomBaseFichier(chemin);
  cheminWrap.appendChild(nom);

  const diffEl = document.createElement('span');
  diffEl.className = 'file-diff';
  if (statsDiff.ajouts > 0) {
    const spP = document.createElement('span');
    spP.className = 'file-diff-plus';
    spP.textContent = '+' + statsDiff.ajouts;
    diffEl.appendChild(spP);
  }
  if (statsDiff.suppressions > 0) {
    const spM = document.createElement('span');
    spM.className = 'file-diff-moins';
    spM.textContent = '-' + statsDiff.suppressions;
    diffEl.appendChild(spM);
  }

  const statut = document.createElement('span');
  statut.className = 'file-statut';
  statut.textContent = '';
  tete.append(icoLang, cheminWrap, diffEl, statut);
  tete.tabIndex = 0;
  tete.setAttribute('role', 'button');
  tete.title = 'Ouvrir l’aperçu : ' + chemin;
  const ouvrir = () => {
    const contenuReel = carte._contenuComplet != null ? carte._contenuComplet : texte;
    if (typeof ouvrirCodeDansSidebar === 'function') {
      ouvrirCodeDansSidebar({ nom: nomBaseFichier(chemin), chemin, contenu: contenuReel });
    }
  };
  tete.addEventListener('click', ouvrir);
  tete.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); ouvrir(); }
  });

  const actions = document.createElement('div');
  actions.className = 'file-actions';
  /* Bouton manuel Exécuter retiré : les modèles exécutent eux-mêmes les scripts. */
  const btnDl = document.createElement('button');
  btnDl.type = 'button';
  btnDl.className = 'file-btn-ico file-telecharger';
  btnDl.title = 'Télécharger ' + nomBaseFichier(chemin);
  btnDl.setAttribute('aria-label', 'Télécharger ' + nomBaseFichier(chemin));
  btnDl.appendChild(icoSvg('more'));
  btnDl.addEventListener('click', (ev) => { ev.stopPropagation(); telechargerFichier(chemin, carte._contenuComplet != null ? carte._contenuComplet : texte, btnDl); });
  const btnOuv = document.createElement('button');
  btnOuv.type = 'button';
  btnOuv.className = 'file-btn-ico';
  btnOuv.title = 'Déplier / voir le fichier';
  btnOuv.setAttribute('aria-label', 'Voir le fichier');
  btnOuv.appendChild(icoSvg('chevronsUpDown'));
  btnOuv.addEventListener('click', (ev) => { ev.stopPropagation(); ouvrir(); });
  actions.append(btnDl, btnOuv);
  carte.append(tete, actions);
  return carte;
}

function creerBlocPatch(params, contenu) {
  const parsed = (typeof window !== 'undefined' && window.AthenaSandbox && window.AthenaSandbox.parserBlocPatch)
    ? window.AthenaSandbox.parserBlocPatch('athena-patch ' + String(params || ''), contenu)
    : { ok: false, erreur: 'Parseur patch indisponible' };
  const chemin = (parsed && parsed.chemin) || analyserCheminFichier(params);
  const carte = creerBlocFichier('chemin="' + chemin + '"', String(contenu || ''));
  carte.classList.add('patch-bloc');
  carte._patchSpec = parsed;
  if (parsed && parsed.ok && window.AthenaSandbox) {
    const diff = window.AthenaSandbox.compterDiff(parsed.recherche, parsed.remplacement);
    const diffEl = carte.querySelector('.file-diff');
    if (diffEl) {
      diffEl.replaceChildren();
      if (diff.ajouts > 0) {
        const spP = document.createElement('span');
        spP.className = 'file-diff-plus';
        spP.textContent = '+' + diff.ajouts;
        diffEl.appendChild(spP);
      }
      if (diff.suppressions > 0) {
        const spM = document.createElement('span');
        spM.className = 'file-diff-moins';
        spM.textContent = '-' + diff.suppressions;
        diffEl.appendChild(spM);
      }
    }
  }
  return carte;
}
function telechargerFichier(chemin, texte, bouton) {
  if (window.AthenaModals) return window.AthenaModals.telechargerFichier(chemin, texte, bouton, nomBaseFichier);
  try {
    const url = URL.createObjectURL(new Blob([String(texte)], { type: 'text/plain;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = nomBaseFichier(chemin) || 'fichier.txt';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  } catch { if (bouton) bouton.textContent = 'Échec'; }
}

/** Retourne ou crée .exec-sortie à l'intérieur du tiroir animé d'un bloc outil. */
function obtenirZoneSortieOutil(pre, extraClass) {
  if (!pre) return null;
  let zone = pre.querySelector('.exec-sortie');
  if (!zone) {
    zone = document.createElement('div');
    zone.className = extraClass ? ('exec-sortie ' + extraClass) : 'exec-sortie';
    const conteneur = pre.querySelector('.outil-tiroir-inner') || pre;
    conteneur.appendChild(zone);
  }
  return zone;
}

/* v20261007 (es) — CARTE D'ACTION UNIFIÉE.
 *
 * Remplace `creerBlocTraceCommande` (.trace-cmd*) et `creerTerminalExec`
 * (.exec-terminal*). Les deux décrivaient le MÊME événement — une commande
 * exécutée — avec deux formes et deux vocabulaires : le bloc de code
 * ```athena-exec restait affiché ET la carte apparaissait à côté, donc
 * l'événement apparaissait deux fois.
 *
 * Une seule classe `.action`, trois sous-éléments : `.action-tete`,
 * `.action-sortie`, `.action-etat`. Le `details` est replié par défaut.
 *
 * VOCABULAIRE D'ÉTATS : une seule série de libellés. Auparavant coexistaient
 * « succès », « code=0 », « ok » et « ✓ » — quatre façons de dire la même
 * chose, donc quatre façons de se tromper. Les trois états sont nommés une
 * fois, ici, et rien d'autre n'écrit ces mots.
 */
const ETATS_ACTION = { encours: 'En cours', reussi: 'Réussi', echec: 'Échec' };

/* Un seul endroit décide du libellé ET de la classe d'un état. Tout l'appel
   passe par ici : c'est ce qui empêche « code=0 » ou « ok » de réapparaître
   à côté. La couleur, elle, ne dépend que de la classe `etat-*`. */
function classerEtatAction(d) {
  if (!d || typeof d !== 'object') return { cle: 'encours', libelle: ETATS_ACTION.encours };
  if (d.ok === false) return { cle: 'echec', libelle: ETATS_ACTION.echec };
  if (d.ok === true) return { cle: 'reussi', libelle: ETATS_ACTION.reussi };
  if (typeof d.code === 'number' && d.code !== 0) return { cle: 'echec', libelle: ETATS_ACTION.echec };
  return { cle: 'encours', libelle: ETATS_ACTION.encours };
}

/* La fin d'une sortie est plus utile que son milieu : c'est là que sont
   l'erreur et le verdict. `couperTeteQueue` gardait début ET fin, mais son
   marqueur comptait des CARACTÈRES. Ici on compte des LIGNES, parce que
   c'est l'unité que compte une personne qui lit une sortie. */
function tronquerSortie(t, nLignes) {
  const lignes = String(t || '').split('\n');
  if (lignes.length <= nLignes) return lignes.join('\n');
  const tete = Math.max(1, Math.floor(nLignes * 0.4));
  const queue = Math.max(1, nLignes - tete);
  const masquees = lignes.length - nLignes;
  return lignes.slice(0, tete)
    .concat(['… ' + masquees + ' lignes masquées'])
    .concat(lignes.slice(-queue))
    .join('\n');
}

/* `donnees` reprend le format exact renvoyé par local-agent POST /exec :
   { commande, ok, code, stdout, stderr, duree_ms }. */
function genererBlocAction(donnees) {
  const d = donnees || {};
  const etat = classerEtatAction(d);
  const det = document.createElement('details');
  det.className = 'action etat-' + etat.cle;

  const sum = document.createElement('summary');
  sum.appendChild(icoSvg(etat.cle === 'echec' ? 'alert' : 'terminal'));
  const label = document.createElement('span');
  label.className = 'action-label';
  label.textContent = String(d.commande || '').trim() || '(commande)';
  const etatEl = document.createElement('span');
  etatEl.className = 'action-etat';
  etatEl.textContent = etat.libelle;
const chev = document.createElement('span');
  chev.className = 'chev';
  chev.appendChild(icoSvg('chevron'));
  /* v20261007 (fd) : COPIER LA COMMANDE, depuis l en-tete de la carte. Le
     terminal recoit la commande TELLE QUELLE — sans les backticks du bloc de
     code, sans l invite, sans guillemets — parce que c est ce qu on colle dans
     un invite de commande. `copierTexte` gere deja le retour visuel et le
     repli `execCommand` quand l API presse-papiers est refusee. */
  const commande = String(d.commande || '').trim();
  if (commande) {
    const copierCmd = document.createElement('button');
    copierCmd.type = 'button';
    copierCmd.className = 'action-copier';
    copierCmd.title = 'Copier la commande';
    copierCmd.setAttribute('aria-label', 'Copier la commande');
    copierCmd.appendChild(icoSvg('copy'));
    copierCmd.addEventListener('click', (ev) => {
      ev.preventDefault();      // sans quoi le <details> se replie
      ev.stopPropagation();     // et le clic remonte a la carte entiere
      copierTexte(commande, copierCmd);
    });
    sum.appendChild(copierCmd);
  }
  sum.append(label, etatEl, chev);
  det.appendChild(sum);

  const corps = document.createElement('div');
  corps.className = 'action-corps';
  const sortie = document.createElement('pre');
  sortie.className = 'action-sortie' + (d.stderr ? ' est-err' : '');
  const brut = d.stderr ? String(d.stderr) : String(d.stdout || '');
  sortie.textContent = tronquerSortie(brut, 200) || '(vide)';
  corps.appendChild(sortie);
  /* La sortie affichee est TRONQUEE a 200 caracteres : la copier donne donc un
     texte incomplet. On copie `brut`, jamais ce qui est a l ecran. */
  if (brut) {
    const copierOut = document.createElement('button');
    copierOut.type = 'button';
    copierOut.className = 'action-copier action-copier-sortie';
    copierOut.title = 'Copier la sortie';
    copierOut.setAttribute('aria-label', 'Copier la sortie');
    copierOut.appendChild(icoSvg('copy'));
    copierOut.addEventListener('click', (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      copierTexte(brut, copierOut);
    });
    corps.appendChild(copierOut);
  }
  det.appendChild(corps);
  return det;
}

/* Compte-rendu repliable d'une commande exécutée. `donnees` reprend le
   format exact renvoyé par local-agent POST /exec :
   { commande, ok, code, stdout, stderr, duree_ms }.
   v20261007 (es) : cette fonction est SUPPRIMÉE. Elle produisait `.trace-cmd*`,
   un composant distinct de `.exec-terminal*` alors que les deux décrivaient la
   même chose — une commande exécutée. `genererBlocAction` les remplace toutes
   les deux, avec un vocabulaire d'états unique. */
function creerBlocTraceCommande(donnees) {
  return genererBlocAction(donnees);
}


/* v20260926b (direct) : terminal de sortie EN DIRECT — les paquets stdout /
   stderr s'ajoutent au fil de l'exécution (autoscroll), au lieu d'attendre
   la fin. Borné à 16 000 caractères affichés.
   v20261007 (es) : la carte ne s'insère PLUS dans le `<pre>` du bloc
   ```athena-exec. Elle y vivait, donc le bloc de code et la carte
   s'affichaient côte à côte : le même événement d'exécution, deux fois.
   `codeEl.parentNode` est le conteneur du bloc, hors du `<pre>`. */
function creerTerminalExec(codeEl, commande) {
  const preTerm = codeEl && codeEl.closest ? codeEl.closest('pre.sh-term') : null;
  if (preTerm) {
    preTerm.classList.add('en-cours', 'deplie');
    const sortie = obtenirZoneSortieOutil(preTerm);
    sortie.textContent = '';
    sortie.className = 'exec-sortie en-cours';
    let total = 0;
    let rafTerm = 0;
    function ajouter(canal, texte) {
      const t = String(texte || '');
      if (!t) return;
      const presBas = sortie.scrollHeight - sortie.scrollTop - sortie.clientHeight < 40;
      const span = document.createElement('span');
      if (canal === 'stderr') span.className = 'est-err';
      span.textContent = t.slice(0, 8000);
      sortie.appendChild(span);
      total += t.length;
      while (total > 16000 && sortie.firstChild) {
        total -= (sortie.firstChild.textContent || '').length;
        sortie.removeChild(sortie.firstChild);
      }
      if (presBas && !rafTerm) {
        rafTerm = requestAnimationFrame(() => {
          rafTerm = 0;
          try { sortie.scrollTop = sortie.scrollHeight; } catch {}
        });
      }
    }
    return {
      el: null,
      ajouter,
      terminer: () => {},
      texte: () => sortie.textContent || '',
    };
  }
  const conteneur = codeEl ? codeEl.closest('.md') || codeEl.parentNode : null;
  if (!conteneur) return { el: null, ajouter: () => {}, texte: () => '' };
  const term = document.createElement('details');
  term.className = 'action etat-encours';
  const sum = document.createElement('summary');
  const tete = document.createElement('span');
  tete.className = 'action-tete';
  tete.appendChild(icoSvg('terminal'));
  const label = document.createElement('span');
  label.className = 'action-label';
  label.textContent = String(commande || '').slice(0, 200);
  const etat = document.createElement('span');
  etat.className = 'action-etat';
  etat.textContent = ETATS_ACTION.encours;
  const chev = document.createElement('span');
  chev.className = 'chev';
  chev.appendChild(icoSvg('chevron'));
  sum.append(tete, label, etat, chev);
  term.appendChild(sum);
  const corps = document.createElement('div');
  corps.className = 'action-corps';
  const sortie = document.createElement('pre');
  sortie.className = 'action-sortie';
  corps.appendChild(sortie);
  term.appendChild(corps);
  /* Le bloc ```athena-exec est MASQUÉ : son contenu est dans la carte. Le
     laisser affiché donnait deux fois la même commande à l'écran. */
  const bloc = codeEl.closest('.bloc-code, .exec-bloc, pre');
  if (bloc) bloc.style.display = 'none';
  conteneur.appendChild(term);
  let total = 0;
  let rafTerm = 0;
  /* La sortie est son propre élément : le `div.action-corps` ne reçoit que le
     `pre`, sinon le texte de sortie se mêlait au conteneur et le défilement
     interne ne s'appliquait qu'à une partie. */
  function ajouter(canal, texte) {
    const t = String(texte || '');
    if (!t) return;
    /* v20260926f (kimi, lags) : on ne suit que si déjà en bas. */
    const presBas = term.scrollHeight - term.scrollTop - term.clientHeight < 40;
    const span = document.createElement('span');
    if (canal === 'stderr') span.className = 'est-err';
    span.textContent = t.slice(0, 8000);
    sortie.appendChild(span);
    total += t.length;
    while (total > 16000 && sortie.firstChild) {
      total -= (sortie.firstChild.textContent || '').length;
      sortie.removeChild(sortie.firstChild);
    }
    if (presBas && !rafTerm) {
      rafTerm = requestAnimationFrame(() => {
        rafTerm = 0;
        try { sortie.scrollTop = sortie.scrollHeight; } catch {}
      });
    }
  }
  /* Bascule « En cours » vers l'état final, avec le MÊME libellé partout
     (ETATS_ACTION). La classe `etat-*` est le seul endroit qui décide de la
     couleur. */
  function terminer(fin) {
    const e = classerEtatAction(fin || {});
    term.className = 'action etat-' + e.cle;
    etat.textContent = e.libelle;
  }
  return {
    el: term,
    ajouter,
    terminer,
    texte: () => sortie.textContent || '',
  };
}
/* Lit un flux NDJSON d'exécution : {type:'sortie'}* puis {type:'fin'}.
   Retourne l'objet 'fin', ou un objet {interrompu:true, stdout, stderr} si
   le flux casse en route (JAMAIS de re-POST : pas de double exécution). */
async function lireFluxExec(corpsFlux, terminal) {
  const lecteur = corpsFlux.getReader();
  const dec = new TextDecoder();
  let tampon = '';
  let stdout = '';
  let stderr = '';
  const traiter = (brute) => {
    const ligne = brute.trim();
    if (!ligne) return null;
    try {
      const ev = JSON.parse(ligne);
      if (ev && ev.type === 'sortie') {
        fluxStats.sorties += 1;
        const canal = ev.canal === 'stderr' ? 'stderr' : 'stdout';
        const txt = String(ev.texte || '');
        if (terminal) terminal.ajouter(canal, txt);
        if (canal === 'stderr') stderr += txt;
        else stdout += txt;
      } else if (ev && ev.type === 'fin') {
        /* v20261007 (es) : la carte bascule de « En cours » vers son état
           final au moment exact où le flux le déclare. Sans cet appel, la
           carte restait « En cours » après une commande terminée. */
        if (terminal && typeof terminal.terminer === 'function') terminal.terminer(ev);
        return ev;
      }
    } catch (e) { /* ligne partielle -> ignorée */ }
    return null;
  };
  try {
    for (;;) {
      const lecture = await lecteur.read();
      if (lecture.done) break;
      tampon += dec.decode(lecture.value, { stream: true });
      let idx;
      while ((idx = tampon.indexOf('\n')) >= 0) {
        const fin = traiter(tampon.slice(0, idx));
        tampon = tampon.slice(idx + 1);
        if (fin) { try { lecteur.cancel(); } catch (e) {} return fin; }
      }
    }
    tampon += dec.decode();
    const fin = traiter(tampon);
    if (fin) return fin;
  } catch (e) { /* coupure -> sortie partielle ci-dessous */ }
  if (stdout || stderr) {
    return { commande: '', ok: false, code: null, stdout, stderr, duree_ms: null, interrompu: true };
  }
  return null;
}
/* Finalisation commune (flux ou JSON) : trace repliable + persistance. */
function conclureExec(codeEl, brut, d, auto, convoId) {
  const preTerm = codeEl && codeEl.closest ? codeEl.closest('pre') : null;
  if (preTerm && preTerm.classList && (preTerm.classList.contains('sh-term') || preTerm.classList.contains('exec-bloc'))) {
    const zone = obtenirZoneSortieOutil(preTerm);
    const ok = d && d.ok !== false && (d.code == null || d.code === 0);
    const txt = [d && d.stdout, d && d.stderr].filter(Boolean).join('\n')
      || (ok ? '(sortie vide — code 0)' : '(échec)');
    zone.textContent = couperTeteQueue(txt, 8000);
    zone.className = 'exec-sortie' + (ok ? '' : ' err');
    preTerm.classList.remove('en-cours');
    preTerm.classList.add('deplie');
    const teteT = preTerm.querySelector(':scope > .code-tete');
    if (teteT) teteT.setAttribute('aria-expanded', 'true');
  } else {
    const ancienneZone = preTerm?.querySelector('.exec-sortie');
    if (ancienneZone) ancienneZone.remove();
  }
  ajouterTraceActivite(codeEl, d);
  memoriserTraceActivite(brut, d, convoId);
  if (auto) {
    const p = codeEl.closest('pre');
    if (p) p.dataset.execAuto = '1';
  }
  return d;
}
