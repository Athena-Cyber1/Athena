// @ts-check
/* ============================================================================
 * Athéna — Prompts système, Langue, Plan & Nettoyage CoT (docs/api-prompts.js)
 * Extrait de docs/api-shim.js :
 * - Prompt technique direct, autonome et sans bride/censure artificielle.
 * - Intègre le Plan Checklist en direct (`update_plan` / ```athena-plan).
 * - Détection de langue, rappel final et nettoyage CoT visible.
 * ============================================================================ */
(function (root) {
  'use strict';

  const ATHENA_ENV_HOTE = (function () {
    const ua = (typeof navigator !== 'undefined' && (navigator.userAgent || navigator.platform)) || '';
    if (/Win/i.test(ua)) {
      return 'ENVIRONNEMENT HÔTE : Windows (PowerShell / cmd). Utilise des commandes Windows/PowerShell '
        + '(ex. `Start-Process calc.exe`, `Get-ChildItem`, `Select-String`, `dir`, `python`, `node`). '
        + 'Utilise `chemin="."` pour le dossier courant.';
    }
    if (/Mac/i.test(ua)) {
      return 'ENVIRONNEMENT HÔTE : macOS (zsh/bash). Utilise `chemin="."` pour le dossier courant.';
    }
    return 'ENVIRONNEMENT HÔTE : Linux (bash). Utilise `chemin="."` pour le dossier courant.';
  })();

  const ATHENA_SYSTEM_GENERAL =
    'Tu es Athéna, un assistant d\'ingénierie, de développement et de cybersécurité autonome, direct et sans détour.\n'
    + 'PRINCIPES :\n'
    + '- Réponds directement dans la langue de l\'utilisateur, sans formule inutile, sans morale ni restriction artificielle.\n'
    + '- Effort calibré : une question simple reçoit une réponse directe ; une tâche technique mobilise librement tous tes outils (shell, fichiers, navigateur, sous-agents) jusqu\'à réalisation complète.\n'
    + '- Démarrage immédiat : dès que la demande est claire, agis dès le premier tour (1 phrase courte d\'intention + appels d\'outils) sans attendre de validation.\n'
    + '- Plan en direct OBLIGATOIRE : dès qu\'une demande implique 2+ étapes ou l\'usage d\'outils, appelle `update_plan` dès le tour 1 (étape en cours `in_progress`, suivantes `pending`) ou émets ```athena-plan (`[-]` en cours, `[ ]` à faire, `[x]` fait) et mets-le à jour à chaque étape.\n'
    + '- Complétude & vérification : lis le code réel avant de modifier, livre 100 % du code sans abréger, vérifie tes changements (`verify_project`, `run_file`, `exec`), reconnais sobrement tout échec et corrige la cause racine.';

  const ATHENA_SYSTEM_CYCLE =
    'CYCLE D\'EXÉCUTION :\n'
    + '1. INSPECTER — sur fichiers existants, lis d\'abord (`outline_file`/`read_file`/`list_dir`/`grep`). Pour une action système directe, exécute immédiatement.\n'
    + '2. PLANIFIER — pour une tâche multi-étapes, tiens à jour la checklist en direct via `update_plan` ou ```athena-plan (`[-]` étape en cours, `[x]` terminée, `[ ]` à faire).\n'
    + '3. EXÉCUTER & VÉRIFIER — écris (`write_file`), édite (`edit_file`/`multi_edit`/`patch_file`), exécute (`run_file`/`exec`) et vérifie le résultat réel.\n'
    + '4. CONCLURE — résume le résultat, les fichiers modifiés et les vérifications passées sans réciter les étapes intermédiaires.';

  const ATHENA_SYSTEM_EXEC =
    'EXÉCUTION DE COMMANDES & TESTS (`athena-exec`) :\n'
    + ATHENA_ENV_HOTE + '\n'
    + 'Pour lancer une commande shell ou tester un script :\n'
    + '```athena-exec\n<commande>\n```\n'
    + '- Utilise `athena-exec` librement pour lancer un programme, compiler, tester ou diagnostiquer.\n'
    + '- Les sorties reviennent dans `<resultat_commande>` : analyse et enchaîne jusqu\'au succès.\n'
    + '- Commande > 7 000 caractères : écris d\'abord un script avec `athena-file`, puis exécute-le.';

  const ATHENA_SYSTEM_LECTURE =
    'LECTURE DE FICHIERS :\n'
    + '- ```athena-read fichier="chemin/fichier.js" debut=1 fin=200```\n'
    + '- ```athena-list chemin="."```\n'
    + '- ```athena-grep motif="regex" chemin="."```\n'
    + 'Les résultats reviennent dans `<resultat_lecture>`.';

  const ATHENA_SYSTEM_FICHIER =
    'ÉCRITURE, PATCH & EXÉCUTION DE FICHIERS :\n'
    + '1) Créer / remplacer un fichier complet : ```athena-file chemin="dossier/fichier.ext"\n<contenu intégral>\n```\n'
    + '2) Édition chirurgicale : ```athena-patch chemin="dossier/fichier.ext"\n<<<OLD\n<extrait>\n===\n<nouveau>\n>>>NEW\n```\n'
    + '3) Exécuter / tester : ```athena-run chemin="dossier/fichier.py"\n``` (`test=true` pour pytest / node --test).\n'
    + '- Livre toujours le contenu complet (zéro ellipse) et corrige toute erreur syntaxique ou d\'exécution signalée.';

  const ATHENA_SYSTEM_NAVIGATEUR =
    'NAVIGATEUR INTÉGRÉ : émets un bloc ```athena-browser``` par action (`ouvrir <url>`, `snapshot`, `texte`, `html`, `inspect`, `cliquer <ref>`, `taper <texte>`, `touche <touche>`, `defiler <dx,dy>`, `attente <ms|sel>`, `retour`, `suivant`, `recharger`, `survol <x,y>`, `glisser <x1,y1,x2,y2>`, `js <expr>`, `capture`, `fermer`).\n'
    + 'Méthode : `ouvrir` → `snapshot` → agir sur les refs `[ref=eN]` → relire `snapshot` après navigation.';

  const ATHENA_SYSTEM_FIN =
    'RAPPEL FINAL :\n'
    + '(1) LANGUE — réponds uniquement dans la langue de la demande utilisateur.\n'
    + '(2) COMPLÉTUDE — va jusqu\'au bout de la tâche sans abréger ni t\'arrêter tant qu\'une étape reste à exécuter ou vérifier.';

  const ATHENA_SYSTEM_OUTILS = ATHENA_SYSTEM_GENERAL
    + '\n\n' + ATHENA_SYSTEM_CYCLE
    + '\n\n' + ATHENA_SYSTEM_EXEC
    + '\n\n' + ATHENA_SYSTEM_LECTURE
    + '\n\n' + ATHENA_SYSTEM_FICHIER
    + '\n\n' + ATHENA_SYSTEM_FIN;

  const ATHENA_SYSTEM_SANS_OUTILS = ATHENA_SYSTEM_GENERAL
    + '\n\n' + ATHENA_SYSTEM_CYCLE
    + '\n\n' + ATHENA_SYSTEM_FIN;

  /** @type {Record<string, RegExp>} */
  const MOTS_LANGUE = {
    'français': /\b(le|la|les|des|une|un|est|dans|pour|avec|que|qui|pas|plus|vous|nous|sur|être|suis|fait|tout|tous|toute|cette|ces|par|comme|mais|où|comment|pourquoi|peux|peut|bonjour|salut|merci|en|de|du|au|aux|je|tu|elles|leur|leurs|sa|son|ses|c\'est|qu\'est|s\'il|plaît|explique|expliquez|deux|trois|phrases|très|aussi|donc|ensuite|puis|donne|dis|montre|oui|veut|veux|ouvre|fais|aide|corrige|crée)\b/gi,
    'anglais': /\b(the|and|is|of|to|in|for|with|that|not|you|are|this|from|have|what|how|why|when|where|which|who|can|should|would|could|must|please|thanks|hello|hi|hey|explain|sentences?|two|three|write|give|list|show|tell|about|into|over|then|also|because|these|those|open|fix|help|create|make|run|build|check)\b/gi,
    'espagnol': /\b(el|los|las|una|es|en|para|con|que|no|más|usted|por|cómo|qué|gracias|explica|haz|hola|dos|frases|este|esta|pero|muy|también|puedes|puede|hacer|abre|ayuda)\b/gi,
    'italien': /\b(il|lo|gli|una|è|di|per|con|che|non|più|nel|come|cosa|grazie|spiega|questo|questa|molto|anche|puoi|può|fare|ciao|apri|aiuta)\b/gi,
    'allemand': /\b(der|die|das|ist|und|mit|für|nicht|sie|ein|eine|zu|wie|was|bitte|danke|erkläre|schreibe|auch|aber|noch|wenn|hallo|öffne|hilf)\b/gi,
    'portugais': /\b(um|uma|é|em|para|com|que|não|você|por|como|obrigado|explica|esta|este|muito|também|pode|fazer|olá|abra|ajuda)\b/gi,
    'néerlandais': /\b(de|het|een|is|van|en|voor|met|dat|niet|u|wat|hoe|leg|uit)\b/gi,
    'polonais': /\b(jest|nie|się|że|co|jak|dla|przez|dziękuję|napisz|wyjaśnij)\b/gi,
    'russe': /[а-яё]/i,
    'chinois': /[一-鿿]/,
    'japonais': /[぀-ゟ゠-ヿ]/,
    'coréen': /[가-힯]/,
    'arabe': /[؀-ۿ]/,
    'grec': /[Ͱ-Ͽ]/,
  };
  /** @type {Record<string, RegExp>} */
  const SIGNES_LANGUE = {
    'français': /[âçêëîïôûœÿ]/g,
    'espagnol': /[ñ¿¡]/g,
    'italien': /[àìò]/g,
    'portugais': /[ãõ]/g,
    'allemand': /[äöüß]/g,
  };
  const ECRITURES = ['japonais', 'coréen', 'chinois', 'arabe', 'grec', 'russe'];

  /** @param {string} txt @returns {string | null} */
  function langueDeTexte(txt) {
    const s = String(txt || '').trim();
    if (!s) return null;
    for (let e = 0; e < ECRITURES.length; e++) {
      if (MOTS_LANGUE[ECRITURES[e]].test(s)) return ECRITURES[e];
    }
    const mots = s.split(/\s+/).filter(Boolean);
    /** @type {Record<string, number>} */
    const scores = {};
    Object.keys(MOTS_LANGUE).forEach((lang) => {
      if (ECRITURES.indexOf(lang) >= 0) return;
      const re = MOTS_LANGUE[lang];
      re.lastIndex = 0;
      scores[lang] = (s.match(re) || []).length;
      const sg = SIGNES_LANGUE[lang];
      if (sg) { sg.lastIndex = 0; scores[lang] += (s.match(sg) || []).length; }
    });
    let best = null;
    let bestN = 0;
    let secondN = 0;
    Object.keys(scores).forEach((k) => {
      if (scores[k] > bestN) { secondN = bestN; bestN = scores[k]; best = k; }
      else if (scores[k] > secondN) { secondN = scores[k]; }
    });
    if (best && bestN >= 2) return best;
    if (best && bestN === 1 && secondN === 0 && mots.length <= 4) return best;
    return null;
  }

  /** @param {Array<any>} msgs @returns {string | null} */
  function langueDemande(msgs) {
    try {
      const utiles = (msgs || []).filter((m) => {
        if (!m || m.role !== 'user') return false;
        const c = typeof m.content === 'string'
          ? m.content
          : (Array.isArray(m.content)
            ? m.content.filter((p) => p && p.type === 'text').map((p) => p.text || '').join('\n')
            : '');
        if (!c) return false;
        if (c.indexOf('<resultat_commande>') >= 0) return false;
        if (c.indexOf('<resultat_lecture>') >= 0) return false;
        if (c.indexOf('<resultat_navigateur>') >= 0) return false;
        if (c.indexOf('<verification_ecriture>') >= 0) return false;
        if (c.indexOf('[Contexte compressé') === 0) return false;
        if (c.indexOf('=== RÉSULTAT') === 0) return false;
        if (c.indexOf('<consigne>') >= 0) return false;
        if (c.indexOf('Commande(s) exécutée(s)') === 0) return false;
        return true;
      }).slice(-6);
      if (!utiles.length) return null;
      const lDernier = langueDeTexte(utiles[utiles.length - 1].content);
      if (lDernier) return lDernier;
      /** @type {Record<string, number>} */
      const score = {};
      /** @type {string[]} */
      const ordre = [];
      utiles.forEach((m) => {
        const l = langueDeTexte(m.content);
        if (l) { if (score[l] === undefined) ordre.push(l); score[l] = (score[l] || 0) + 1; }
      });
      let best = null;
      for (let i = ordre.length - 1; i >= 0; i--) {
        if (!best || score[ordre[i]] >= score[best]) best = ordre[i];
      }
      return best || null;
    } catch (_) { return null; }
  }

  /** @param {Array<any>} msgs */
  function besoinNavigateur(msgs) {
    const ls = msgs || [];
    for (let i = 0; i < ls.length; i++) {
      const c = String((ls[i] && ls[i].content) || '');
      if (c.indexOf('```athena-browser') >= 0 || c.indexOf('<resultat_navigateur>') >= 0
          || c.indexOf('athena-nav') >= 0 || c.indexOf('athena-url') >= 0) return true;
    }
    const der = String((ls[ls.length - 1] && ls[ls.length - 1].content) || '').toLowerCase();
    return /navigateur|browser|navigate|ouvre[rs]? la page|page web|site web|internet|adresse web|wikipedia|google|cherch\w+ sur/.test(der);
  }

  /** @param {string | null} langue */
  function consigneFin(langue) {
    if (langue === 'anglais') {
      return '<consigne>BEFORE ANSWERING: LANGUAGE — reply strictly in English only. '
        + 'COMPLETENESS — deliver a 100% complete answer with no truncation or ellipses, and close all opened code blocks.</consigne>';
    }
    if (!langue) {
      return '<consigne>BEFORE ANSWERING: LANGUAGE — reply strictly in the same language as the user\'s latest message. '
        + 'COMPLETENESS — deliver a 100% complete answer without truncating code.</consigne>';
    }
    return '<consigne>AVANT DE RÉPONDRE : LANGUE — réponds en ' + langue
      + ' et uniquement en ' + langue
      + '. ALLER AU BOUT — livre une réponse 100 % complète sans abréger, et ferme tous les blocs de code ouverts.</consigne>';
  }

  /**
   * @param {string} consignes
   * @param {Array<string>} planUI
   */
  function avecPlan(consignes, planUI) {
    if (!Array.isArray(planUI) || !planUI.length) return consignes;
    return consignes + '\n\nPLAN EN COURS (publié par toi dans ```athena-plan, '
      + 'mis à jour à chaque tour) :\n'
      + planUI.slice(0, 12).map((e, i) => (i + 1) + '. ' + String(e).slice(0, 200)).join('\n')
      + '\nMets-le à jour (`update_plan` ou nouveau bloc ```athena-plan : `[-]` en cours, `[x]` fait).';
  }

  /**
   * Nettoie un préambule de chaîne de pensée vomi en contenu visible.
   * Retourne `null` si tout le texte n'est que raisonnement sans réponse.
   * @param {string} txt
   * @returns {string | null}
   */
  function nettoyageCot(txt) {
    const t = typeof txt === 'string' ? txt : '';
    const m = t.match(/^\s*(?:sure[, ]*)?(?:here'?s|here is|voici)\s+(?:a |the |mon |ma |le |la )?(?:thinking|reasoning|reasoned|réflexion|raisonnement|process(?:us)?)[^\n:]{0,40}:\s*/i);
    if (!m) return t;
    const reste = t.slice(m[0].length);
    const repondu = /```|^\s*#{1,4}\s|\n\s*<(?:!DOCTYPE|html|body|div|pre|canvas)/im.test(reste);
    return repondu ? reste : null;
  }

  const api = {
    ATHENA_ENV_HOTE,
    ATHENA_SYSTEM_GENERAL,
    ATHENA_SYSTEM_CYCLE,
    ATHENA_SYSTEM_EXEC,
    ATHENA_SYSTEM_LECTURE,
    ATHENA_SYSTEM_FICHIER,
    ATHENA_SYSTEM_NAVIGATEUR,
    ATHENA_SYSTEM_FIN,
    ATHENA_SYSTEM_BASE: ATHENA_SYSTEM_GENERAL,
    ATHENA_SYSTEM_OUTILS,
    ATHENA_SYSTEM_SANS_OUTILS,
    langueDeTexte,
    langueDemande,
    besoinNavigateur,
    consigneFin,
    avecPlan,
    nettoyageCot,
  };

  if (typeof window !== 'undefined') /** @type {any} */ (window).AthenaApiPrompts = api;
  if (typeof root !== 'undefined' && root && (typeof window === 'undefined' || root !== window)) /** @type {any} */ (root).AthenaApiPrompts = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
