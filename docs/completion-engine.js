/* ============================================================================
 * Athéna — completion-engine.js
 *
 * Moteur de complétion « jusqu'au bout » écrit de zéro :
 *  1. Détecteur de complétude structurelle (`analyserCompletude`) :
 *     - finish_reason === 'length'
 *     - coupure de flux / réseau en cours de frappe
 *     - bloc de code ``` ouvert non fermé
 *     - document HTML (<html / <script / <style) ouvert non fermé
 *     - coupure nette en milieu de phrase / ligne de code
 *     - promesse inachevée ou plan athena-plan avec étapes [ ] restantes
 *  2. Couture sans doublon (`fusionnerSansCouture`) :
 *     - retire les préambules parasites (« Voici la suite : ») et réouvertures
 *       de fence ``` redondantes quand un bloc est déjà ouvert
 *     - détecte et supprime le chevauchement suffixe/préfixe entre segments
 *  3. Boucle unifiée (`executerJusquaFin`) :
 *     - continue automatiquement et silencieusement dans la même bulle
 *       tant que la réponse n'est pas terminée
 *     - streaming temps réel avec tampon d'alignement sur les suites
 *     - arrêt immédiat sur AbortSignal (bouton Stop ■)
 *     - garde-fou anti-stagnation + plafond de sécurité configurable
 *  4. Watchdog d'inactivité (`creerWatchdogInactivite`) :
 *     - réarme le délai à chaque token reçu (ne tue jamais un flux actif)
 *
 * Zéro dépendance externe, compatible Navigateur (window.AthenaCompletion)
 * et Node.js (module.exports) pour les tests unitaires.
 * ========================================================================== */
(function (root) {
  'use strict';

  var MAX_SEGMENTS_DEFAUT = 12;
  var MIN_GAIN_DEFAUT = 8;
  var MAX_STAGNATIONS = 2;
  var FENETRE_CHEVAUCHEMENT = 240;
  var TAILLE_CONTEXTE_QUEUE = 12000;

  /* ---- 1. Analyse de complétude structurelle ----------------------------- */

  function compterFencesOuverts(texte) {
    var lignes = String(texte || '').split(/\r?\n/);
    var ouvert = false;
    var langage = '';
    for (var i = 0; i < lignes.length; i++) {
      var l = lignes[i].trim();
      var m = /^(`{3,}|~{3,})(.*)$/.exec(l);
      if (!m) continue;
      if (!ouvert) {
        ouvert = true;
        langage = (m[2] || '').trim().split(/\s+/)[0] || '';
      } else {
        /* Une ligne de fermeture de fence ne porte pas d'info-string */
        if (!(m[2] || '').trim()) {
          ouvert = false;
          langage = '';
        }
      }
    }
    return { ouvert: ouvert, langage: langage };
  }

  function detecterHtmlInacheve(texte) {
    var s = String(texte || '');
    var lower = s.toLowerCase();
    var aHtml = /<!doctype\s+html|<html[\s>]/i.test(s);
    if (aHtml && lower.lastIndexOf('</html>') < lower.lastIndexOf('<html')) {
      return true;
    }
    var dernierScriptOuv = lower.lastIndexOf('<script');
    var dernierScriptFer = lower.lastIndexOf('</script>');
    if (dernierScriptOuv >= 0 && dernierScriptFer < dernierScriptOuv) {
      return true;
    }
    var dernierStyleOuv = lower.lastIndexOf('<style');
    var dernierStyleFer = lower.lastIndexOf('</style>');
    if (dernierStyleOuv >= 0 && dernierStyleFer < dernierStyleOuv) {
      return true;
    }
    return false;
  }

  function contientBlocOutil(texte) {
    return /```athena-(?:exec|read|grep|list|browser|file)\b/i.test(String(texte || ''));
  }

  function aPlanInacheveSansQuestion(texte) {
    var s = String(texte || '');
    if (contientBlocOutil(s)) return false;
    var m = /```athena-plan\b[\s\S]*?```/gi;
    var dernierBloc = null;
    var match;
    while ((match = m.exec(s)) !== null) dernierBloc = match[0];
    if (!dernierBloc) return false;
    if (!/\[\s\]/.test(dernierBloc)) return false;
    /* Si le modèle pose une question bloquante à l'utilisateur, on attend. */
    var queue = s.slice(-300).trim();
    if (/\?\s*$/.test(queue)) return false;
    return true;
  }

  var RE_STUB_CODE = /(?:\/\/|#|\/\*|<!--)\s*(?:\.{3}|…)\s*(?:reste|le reste|code inchang|inchang|à compléter|a completer|suite omise|existing code|rest of|unchanged|omitted|more code|etc\.?)/i;

  function detecterCodeAbrege(texte) {
    var s = String(texte || '');
    var re = /```[^\n]*\n([\s\S]*?)```/g;
    var m;
    while ((m = re.exec(s)) !== null) {
      if (RE_STUB_CODE.test(m[1])) return true;
    }
    return false;
  }

  var RE_PROMESSE_FIN = /(?:je vais maintenant|je poursuis avec|dans la suite|la suite ci-dessous|laisse-moi maintenant|passons maintenant à|voici la suite\s*:|continuons avec|il reste à faire|tu peux maintenant lancer)[^.!?\n]{0,120}:?\s*$/i;

  function detecterCoupureNette(texte, fin) {
    var trim = String(texte || '').replace(/\s+$/, '');
    if (!trim) return false;
    /* Un marqueur d'arrêt explicite sur une réponse courte est normal */
    if (fin === 'stop' && trim.length < 320) return false;
    var dernierCar = trim.charAt(trim.length - 1);
    /* Fin normale : ponctuation, guillemet, parenthèse fermante, balise, backtick */
    if (/[.!?…»"')\]}`>:;]/.test(dernierCar)) {
      /* Cas particulier : deux-points en fin d'une longue réponse suivi de rien */
      if (dernierCar === ':' && trim.length >= 200 && RE_PROMESSE_FIN.test(trim.slice(-180))) {
        return true;
      }
      return false;
    }
    /* Ligne de titre ou liste courte normale en fin de stop */
    if (fin === 'stop') {
      var derniereLigne = trim.split(/\r?\n/).pop() || '';
      if (/^\s*(?:#{1,6}\s|[-*+]\s|\d+\.\s|\|.*\|)/.test(derniereLigne)) return false;
      /* En stop explicite, ne considérer coupé que sur une réponse substantielle
         finissant par un opérateur / virgule / ouverture ou au beau milieu d'un mot */
      if (/[,(\[{\/\\=+\-&|]$/.test(trim)) return true;
      return false;
    }
    /* Sans finish_reason='stop', une absence de ponctuation finale est suspecte */
    return trim.length >= 120;
  }

  /**
   * Analyse si une réponse est incomplète et mérite une poursuite automatique.
   * @param {string} texte
   * @param {string|null|undefined} fin finish_reason du provider ('stop', 'length', etc.)
   * @param {{ coupureFlux?: boolean }} [opts]
   * @returns {{ incomplete: boolean, raison: string | null, fence: { ouvert: boolean, langage: string } }}
   */
  function analyserCompletude(texte, fin, opts) {
    var s = String(texte || '');
    var options = opts || {};
    var fence = compterFencesOuverts(s);

    if (options.coupureFlux) {
      return { incomplete: true, raison: 'coupure_flux', fence: fence };
    }
    if (fin === 'length' || fin === 'max_tokens') {
      return { incomplete: true, raison: 'length', fence: fence };
    }
    if (fence.ouvert) {
      return { incomplete: true, raison: 'bloc_code_ouvert', fence: fence };
    }
    if (detecterHtmlInacheve(s)) {
      return { incomplete: true, raison: 'html_inacheve', fence: fence };
    }
    if (detecterCodeAbrege(s)) {
      return { incomplete: true, raison: 'code_abrege', fence: fence };
    }
    if (s.trim().length > 0 && aPlanInacheveSansQuestion(s)) {
      return { incomplete: true, raison: 'plan_inacheve', fence: fence };
    }
    if (detecterCoupureNette(s, fin)) {
      return { incomplete: true, raison: 'phrase_coupee', fence: fence };
    }
    var trim = s.replace(/\s+$/, '');
    if (trim.length >= 80 && !contientBlocOutil(trim) && RE_PROMESSE_FIN.test(trim.slice(-220))) {
      return { incomplete: true, raison: 'promesse_inachevee', fence: fence };
    }
    return { incomplete: false, raison: null, fence: fence };
  }

  /* ---- 2. Nettoyage & couture sans doublon (overlap stitching) ----------- */

  var RE_PREAMBULE_SUITE = /^(?:\s*(?:voici la suite(?:\s+exacte)?|je continue(?:\s+exactement)?|suite(?:\s+du code|\s+de la réponse)?|bien sûr[^:\n]{0,40})\s*:?\s*\r?\n+)/i;

  function nettoyerDebutSuite(accumule, suite) {
    var s = String(suite || '');
    if (!s) return '';
    /* Retire un éventuel préambule bavard en début de continuation */
    s = s.replace(RE_PREAMBULE_SUITE, '');

    /* Si un bloc de code est déjà ouvert dans `accumule` et que le modèle
       ré-ouvre un fence ```lang au début de la suite, on retire cette ouverture
       redondante pour ne pas casser le bloc Markdown. */
    var fence = compterFencesOuverts(accumule);
    if (fence.ouvert) {
      s = s.replace(/^\s*```[a-zA-Z0-9_+-]*\r?\n/, '');
    }
    return s;
  }

  /**
   * Fusionne `accumule` + `suite` en éliminant tout chevauchement suffixe/préfixe.
   * @param {string} accumule
   * @param {string} suite
   * @returns {{ texte: string, ajout: string, chevauchement: number }}
   */
  function fusionnerSansCouture(accumule, suite) {
    var base = String(accumule || '');
    var propre = nettoyerDebutSuite(base, suite);
    if (!base) return { texte: propre, ajout: propre, chevauchement: 0 };
    if (!propre) return { texte: base, ajout: '', chevauchement: 0 };

    /* 1) Chevauchement exact suffixe(base) === préfixe(propre) */
    var maxLen = Math.min(FENETRE_CHEVAUCHEMENT, base.length, propre.length);
    var chev = 0;
    for (var n = maxLen; n >= 6; n--) {
      if (base.slice(-n) === propre.slice(0, n)) {
        chev = n;
        break;
      }
    }

    /* 2) Cas fréquent : le modèle ajoute un saut de ligne avant de répéter
       la dernière ligne complète de `base` */
    if (chev === 0) {
      var sansNl = propre.replace(/^\r?\n+/, '');
      if (sansNl.length !== propre.length) {
        var maxLen2 = Math.min(FENETRE_CHEVAUCHEMENT, base.length, sansNl.length);
        for (var k = maxLen2; k >= 8; k--) {
          if (base.slice(-k) === sansNl.slice(0, k)) {
            propre = sansNl;
            chev = k;
            break;
          }
        }
      }
    }

    /* 3) Ligne finale courte exacte répétée (ex. « # fin » ou « </body> ») */
    if (chev === 0) {
      var derniereLigne = base.slice(base.lastIndexOf('\n') + 1);
      if (derniereLigne.length >= 3 && propre.indexOf(derniereLigne + '\n') === 0) {
        chev = derniereLigne.length;
      }
    }

    var ajout = propre.slice(chev);

    /* Séparation propre si base finit par un fence fermé et ajout commence par du texte collé */
    if (ajout && chev === 0 && /```\s*$/.test(base) && !/^\s/.test(ajout)) {
      ajout = '\n\n' + ajout;
    }

    return { texte: base + ajout, ajout: ajout, chevauchement: chev };
  }

  /* ---- 3. Construction du contexte de reprise invisible ------------------ */

  function construireMessagesSuite(messagesInitiaux, accumule, raison) {
    var base = Array.isArray(messagesInitiaux) ? messagesInitiaux.slice() : [];
    var deja = String(accumule || '');
    /* Garde la fin du texte déjà généré si très long pour préserver la fenêtre */
    var apercuAssistant = deja.length > TAILLE_CONTEXTE_QUEUE
      ? '[…début déjà rédigé…]\n' + deja.slice(-TAILLE_CONTEXTE_QUEUE)
      : deja;

    var derniereQueue = deja.slice(-140).replace(/\r?\n/g, '\\n');
    var consigne;
    if (raison === 'code_abrege') {
      consigne = 'Tu as laissé des raccourcis/ellipses (« // ... reste du code », « etc. », « à compléter ») dans ton code. '
        + 'INTERDIT : écris immédiatement le code 100 % complet et fonctionnel pour les parties omises, sans aucune ellipse ni placeholder.';
    } else if (raison === 'plan_inacheve' || raison === 'promesse_inachevee') {
      consigne = 'Ne t\'arrête pas : exécute et livre immédiatement la suite complète de toutes les étapes restantes jusqu\'au résultat final complet. '
        + 'N\'écris aucun préambule, ne répète rien de ce qui est déjà écrit, n\'abrège rien (aucun « ... », aucun « reste inchangé »).';
    } else {
      var fence = compterFencesOuverts(deja);
      consigne = 'Ta réponse précédente a été coupée avant d\'être terminée (dernier extrait : « ' + derniereQueue + ' »). '
        + 'Reprends EXACTEMENT au caractère suivant, sans répéter un seul mot ni ligne déjà écrite, sans préambule (« Voici la suite » interdit)'
        + (fence.ouvert ? ', et SANS réouvrir de bloc ``` (le bloc de code est déjà ouvert — continue le code puis ferme-le avec ``` à la fin)' : '')
        + '. Termine intégralement ta réponse sans rien abréger.';
    }

    base.push({ role: 'assistant', content: apercuAssistant });
    base.push({ role: 'user', content: consigne });
    return base;
  }

  /* ---- 4. Watchdog d'inactivité (reset à chaque token reçu) -------------- */

  function creerWatchdogInactivite(idleMs, parentSignal) {
    var ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    var timer = null;
    var expire = false;
    var clos = false;

    function nettoyer() {
      clos = true;
      if (timer) { clearTimeout(timer); timer = null; }
      if (parentSignal && onParentAbort) {
        try { parentSignal.removeEventListener('abort', onParentAbort); } catch (_) {}
      }
    }

    function onParentAbort() {
      nettoyer();
      if (ctrl && !ctrl.signal.aborted) {
        try { ctrl.abort(parentSignal.reason || new Error('Abandon')); } catch (_) {}
      }
    }

    if (parentSignal) {
      if (parentSignal.aborted) {
        onParentAbort();
      } else {
        parentSignal.addEventListener('abort', onParentAbort, { once: true });
      }
    }

    function touch(nouveauDelaiMs) {
      if (clos) return;
      if (timer) clearTimeout(timer);
      var d = typeof nouveauDelaiMs === 'number' && nouveauDelaiMs > 0 ? nouveauDelaiMs : idleMs;
      if (!d || d <= 0) return;
      timer = setTimeout(function () {
        expire = true;
        if (ctrl && !ctrl.signal.aborted) {
          try { ctrl.abort(new Error('inactivite ' + d + ' ms')); } catch (_) {}
        }
      }, d);
    }

    touch(idleMs);

    return {
      signal: ctrl ? ctrl.signal : parentSignal,
      touch: touch,
      stop: nettoyer,
      estExpire: function () { return expire; },
    };
  }

  /* ---- 5. Boucle unifiée « jusqu'au bout » ------------------------------- */

  /**
   * Exécute la génération en boucle transparente jusqu'à complétude réelle.
   *
   * @param {{
   *   messages: Array<{role: string, content: string}>,
   *   appelerSegment: function(messagesSeg, ctx): Promise<{texte: string, fin?: string|null, coupureFlux?: boolean, usage?: any, model?: string, provider?: string}>,
   *   onJeton?: function(delta: string): void,
   *   onStatut?: function(etape: string, message: string): void,
   *   signal?: AbortSignal,
   *   maxSegments?: number,
   *   minGainChars?: number,
   *   verifierBudget?: function(): boolean,
   * }} opts
   */
  async function executerJusquaFin(opts) {
    var messagesInit = Array.isArray(opts.messages) ? opts.messages : [];
    var appelerSegment = opts.appelerSegment;
    var onJeton = typeof opts.onJeton === 'function' ? opts.onJeton : null;
    var onStatut = typeof opts.onStatut === 'function' ? opts.onStatut : null;
    var signal = opts.signal || null;
    var maxSegments = typeof opts.maxSegments === 'number' && opts.maxSegments >= 1
      ? Math.floor(opts.maxSegments) : MAX_SEGMENTS_DEFAUT;
    var minGain = typeof opts.minGainChars === 'number' ? opts.minGainChars : MIN_GAIN_DEFAUT;
    var verifierBudget = typeof opts.verifierBudget === 'function' ? opts.verifierBudget : null;

    var accumule = '';
    var finCourante = null;
    var dernierModel = null;
    var dernierProvider = null;
    var dernierUsage = null;
    var raisons = [];
    var stagnations = 0;
    var segments = 0;
    var incompleteFinal = false;
    var departSeg = 0;

    if (opts.segmentInitial && typeof opts.segmentInitial.texte === 'string') {
      accumule = opts.segmentInitial.texte;
      finCourante = typeof opts.segmentInitial.fin === 'string' ? opts.segmentInitial.fin : null;
      dernierModel = opts.segmentInitial.model || null;
      dernierProvider = opts.segmentInitial.provider || null;
      dernierUsage = opts.segmentInitial.usage || null;
      segments = 1;
      var diagInit = analyserCompletude(accumule, finCourante, {
        coupureFlux: Boolean(opts.segmentInitial.coupureFlux),
      });
      if (!diagInit.incomplete) {
        return {
          texte: accumule,
          fin: finCourante,
          tronquee: false,
          segments: 1,
          raisons: [],
          model: dernierModel,
          provider: dernierProvider,
          usage: dernierUsage,
        };
      }
      raisons.push(diagInit.raison);
      incompleteFinal = true;
      departSeg = 1;
    }

    for (var seg = departSeg; seg < maxSegments; seg++) {
      if (signal && signal.aborted) {
        var eAb = new Error('Abandon');
        eAb.name = 'AbortError';
        throw eAb;
      }
      if (seg > 0 && verifierBudget && !verifierBudget()) {
        incompleteFinal = true;
        break;
      }

      var msgsSeg = seg === 0
        ? messagesInit
        : construireMessagesSuite(messagesInit, accumule, raisons[raisons.length - 1] || 'length');

      if (seg > 0 && onStatut) {
        onStatut('continuation', 'Poursuite automatique (partie ' + (seg + 1) + ')…');
      }

      /* Streaming sans doublon :
         - segment 0 : passe-plat direct vers onJeton ;
         - segment >= 1 : on accumule les ~160 premiers caractères pour résoudre
           la couture (préambule / fence redondant / overlap) avant d'émettre,
           puis on stream en direct le reste du segment. */
      var segBrut = '';
      var dejaEmisSeg = 0;
      var coutureResolue = seg === 0;
      var prefixeCoupe = 0;

      var onDeltaSeg = function (chunk) {
        if (!chunk) return;
        segBrut += chunk;
        if (!onJeton) return;
        if (seg === 0) {
          onJeton(chunk);
          dejaEmisSeg = segBrut.length;
          return;
        }
        if (!coutureResolue && segBrut.length >= 160) {
          var f = fusionnerSansCouture(accumule, segBrut);
          coutureResolue = true;
          prefixeCoupe = segBrut.length - f.ajout.length;
          if (f.ajout) onJeton(f.ajout);
          dejaEmisSeg = segBrut.length;
          return;
        }
        if (coutureResolue) {
          var nouveau = segBrut.slice(dejaEmisSeg);
          if (nouveau) onJeton(nouveau);
          dejaEmisSeg = segBrut.length;
        }
      };

      var res;
      try {
        res = await appelerSegment(msgsSeg, {
          segment: seg,
          accumule: accumule,
          onDelta: onDeltaSeg,
          signal: signal,
        });
      } catch (err) {
        if (err && err.name === 'AbortError') throw err;
        /* Si une coupure réseau survient en cours de route mais qu'on a déjà
           reçu du texte partiel, on conserve le texte reçu et on retente la
           suite au segment suivant au lieu d'échouer ! */
        var partiel = (err && typeof err.contenuPartiel === 'string' && err.contenuPartiel)
          ? err.contenuPartiel : segBrut;
        if (partiel && partiel.trim()) {
          res = { texte: partiel, fin: null, coupureFlux: true };
        } else if (seg > 0 && accumule.trim()) {
          /* Un segment de suite échoue sans rien produire : on ne perd jamais
             le travail déjà généré, on marque juste tronquee pour secours. */
          incompleteFinal = true;
          break;
        } else {
          throw err;
        }
      }

      segments += 1;
      var texteSeg = (res && typeof res.texte === 'string') ? res.texte : segBrut;
      finCourante = (res && typeof res.fin === 'string') ? res.fin : null;
      if (res && res.model) dernierModel = res.model;
      if (res && res.provider) dernierProvider = res.provider;
      if (res && res.usage) dernierUsage = res.usage;

      if (seg === 0) {
        if (onJeton && texteSeg.length > dejaEmisSeg) {
          onJeton(texteSeg.slice(dejaEmisSeg));
        }
        accumule = texteSeg;
      } else {
        var ajoutEffectif;
        if (!coutureResolue) {
          var fusion = fusionnerSansCouture(accumule, texteSeg);
          ajoutEffectif = fusion.ajout;
          accumule = fusion.texte;
          if (onJeton && ajoutEffectif) onJeton(ajoutEffectif);
        } else {
          /* La couture a déjà été résolue pendant le streaming : on flush
             l'éventuel reliquat de texteSeg non encore émis. */
          var reliquat = texteSeg.length > dejaEmisSeg ? texteSeg.slice(dejaEmisSeg) : '';
          if (onJeton && reliquat) onJeton(reliquat);
          var fusionFinale = fusionnerSansCouture(accumule, texteSeg);
          ajoutEffectif = fusionFinale.ajout;
          accumule = fusionFinale.texte;
        }

        if (ajoutEffectif.trim().length < minGain) {
          stagnations += 1;
          if (stagnations >= MAX_STAGNATIONS) {
            incompleteFinal = analyserCompletude(accumule, finCourante, { coupureFlux: Boolean(res && res.coupureFlux) }).incomplete;
            break;
          }
        } else {
          stagnations = 0;
        }
      }

      var diag = analyserCompletude(accumule, finCourante, {
        coupureFlux: Boolean(res && res.coupureFlux),
      });
      if (!diag.incomplete) {
        incompleteFinal = false;
        break;
      }
      raisons.push(diag.raison);
      incompleteFinal = true;
    }

    return {
      texte: accumule,
      fin: finCourante,
      tronquee: incompleteFinal,
      segments: segments,
      raisons: raisons,
      model: dernierModel,
      provider: dernierProvider,
      usage: dernierUsage,
    };
  }

  var api = {
    analyserCompletude: analyserCompletude,
    compterFencesOuverts: compterFencesOuverts,
    fusionnerSansCouture: fusionnerSansCouture,
    construireMessagesSuite: construireMessagesSuite,
    creerWatchdogInactivite: creerWatchdogInactivite,
    executerJusquaFin: executerJusquaFin,
    MAX_SEGMENTS_DEFAUT: MAX_SEGMENTS_DEFAUT,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  if (root && typeof root === 'object') {
    root.AthenaCompletion = api;
  }
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this));
