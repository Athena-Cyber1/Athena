// @ts-check
/* ============================================================================
 * Athéna — Moteur Harnais Avancé (docs/harness-pruner.js)
 * 1. Élagage sélectif du contexte (déduplication lectures + décroissance snapshots
 *    navigateur + troncature tête/queue des anciens retours d'outils).
 * 2. Protocole natif tool_calls + role:"tool" de bout en bout (avec repli FC=false).
 * 3. Working Memory structurée persistante par conversation (survit aux compressions).
 * 4. Détecteur de stagnation sémantique + escalade temporaire d'effort.
 * 5. Cache automatique de la Repo Map Rust (/api/repo-map) & sous-agent recherche.
 * ============================================================================ */
(function () {
  'use strict';

  /**
   * @typedef {Object} ToolCallItem
   * @property {string} id
   * @property {'function'} [type]
   * @property {{ name: string, arguments: string }} function
   */

  /**
   * @typedef {Object} ChatMessage
   * @property {string} role
   * @property {string|Array<any>} content
   * @property {ToolCallItem[]} [tool_calls]
   * @property {string} [tool_call_id]
   * @property {string} [name]
   */

  /**
   * @typedef {Object} WorkingMemoryEntry
   * @property {string} objectif
   * @property {string[]} fichiers_modifies
   * @property {string[]} fichiers_lus
   * @property {{ passes: string[], echoues: string[] }} tests
   * @property {string[]} hypotheses_ecartees
   * @property {number} maj
   */

  /**
   * @typedef {Object} StagnationState
   * @property {string} derniereSignature
   * @property {number} consecutifs
   * @property {boolean} effortBoost
   * @property {string} derniereAlerte
   */

  var CLE_WM = 'athena_working_memory';
  var MAX_WM_CONVOS = 20;
  var repoMapCache = { cwd: '', carte: '', ts: 0 };

  /** @type {Record<string, WorkingMemoryEntry>} */
  var memoireTravail = {};
  /** @type {Record<string, StagnationState>} */
  var stagnationParConvo = {};
  /** @type {Record<string, Record<string, { hash: string, tour: number }>>} */
  var cacheLecturesParConvo = {};

  /**
   * Hash rapide déterministe (djb2) pour détecter les lectures de fichiers inchangés.
   * @param {string} s
   * @returns {string}
   */
  function hashRapide(s) {
    var str = String(s || '');
    var h = 5381;
    for (var i = 0; i < str.length; i++) {
      h = ((h << 5) + h) ^ str.charCodeAt(i);
    }
    return (h >>> 0).toString(36) + ':' + str.length;
  }

  /**
   * Vérifie si la même plage de fichier a déjà été lue récemment avec un contenu identique.
   * Évite de ré-injecter 400 lignes déjà présentes en contexte (-80 à -98 % tokens).
   * @param {string} convoId
   * @param {string} chemin
   * @param {string|number} debut
   * @param {string|number} fin
   * @param {string} contenu
   * @param {number} tourActuel
   * @returns {{ hit: boolean, tourPrecedent: number, message: string }}
   */
  function verifierCacheLecture(convoId, chemin, debut, fin, contenu, tourActuel) {
    var id = String(convoId || 'default');
    var key = String(chemin || '').replace(/\\/g, '/').toLowerCase() + ':' + String(debut || '') + ':' + String(fin || '');
    if (!cacheLecturesParConvo[id]) cacheLecturesParConvo[id] = {};
    var prev = cacheLecturesParConvo[id][key];
    var h = hashRapide(contenu);
    var tNow = Number(tourActuel) || 0;
    if (prev && prev.hash === h && (tNow - prev.tour) <= 8 && String(contenu || '').length > 240) {
      return {
        hit: true,
        tourPrecedent: prev.tour,
        message: '[Inchangé depuis le tour #' + prev.tour + ' (' + String(contenu).length + ' car.) — utilise le contenu déjà présent en contexte.]',
      };
    }
    cacheLecturesParConvo[id][key] = { hash: h, tour: tNow };
    return { hit: false, tourPrecedent: -1, message: '' };
  }

  /**
   * Invalide le cache de lecture d'un fichier dès qu'une écriture ou édition le modifie.
   * @param {string} convoId
   * @param {string} chemin
   */
  function invaliderCacheLecture(convoId, chemin) {
    var id = String(convoId || 'default');
    var bucket = cacheLecturesParConvo[id];
    if (!bucket) return;
    var norm = String(chemin || '').replace(/\\/g, '/').toLowerCase();
    var keys = Object.keys(bucket);
    for (var i = 0; i < keys.length; i++) {
      if (keys[i].indexOf(norm) === 0 || norm.indexOf(keys[i].split(':')[0]) >= 0) {
        delete bucket[keys[i]];
      }
    }
  }

  /**
   * Filtre une Repo Map complète pour ne conserver que les fichiers racine essentiels +
   * le Top-K des fichiers les plus pertinents pour la requête et les fichiers actifs.
   * @param {string} carte
   * @param {string} requete
   * @param {string[]} [fichiersActifs]
   * @param {number} [maxLignes]
   * @returns {string}
   */
  function filtrerRepoMap(carte, requete, fichiersActifs, maxLignes) {
    var raw = String(carte || '').trim();
    if (!raw) return '';
    var lines = raw.split(/\r?\n/);
    var limit = Math.max(8, Number(maxLignes) || 18);
    if (lines.length <= limit + 2) return raw;
    var header = lines[0];
    var body = lines.slice(1).filter(function (l) { return l.trim().indexOf('- ') === 0; });
    var mots = String(requete || '')
      .toLowerCase()
      .replace(/[^a-z0-9_.\-/À-ÿ\s]/gi, ' ')
      .split(/\s+/)
      .filter(function (w) { return w.length >= 3; })
      .slice(0, 12);
    var actifs = Array.isArray(fichiersActifs)
      ? fichiersActifs.map(function (f) { return String(f || '').replace(/\\/g, '/').toLowerCase(); })
      : [];

    var scored = body.map(function (line, idx) {
      var low = line.toLowerCase();
      var score = 0;
      if (line.indexOf('/') < 0) score += 2; // fichier racine (package.json, README, etc.)
      for (var a = 0; a < actifs.length; a++) {
        if (actifs[a] && low.indexOf(actifs[a]) >= 0) score += 12;
      }
      for (var m = 0; m < mots.length; m++) {
        if (low.indexOf(mots[m]) >= 0) score += 5;
      }
      if (low.indexOf('[') >= 0) score += 1; // contient des symboles extraits
      return { line: line, score: score, idx: idx };
    });

    scored.sort(function (a, b) { return (b.score - a.score) || (a.idx - b.idx); });
    var top = scored.slice(0, limit).sort(function (a, b) { return a.idx - b.idx; }).map(function (x) { return x.line; });
    var omitted = Math.max(0, body.length - top.length);
    return header + '\n' + top.join('\n') + (omitted > 0 ? ('\n… (+' + omitted + ' autres fichiers, utilise `list_dir`/`grep`)') : '');
  }

  /**
   * Condense un ancien bloc résultat d'outil (> 2 tours) en 1 seule ligne factuelle.
   * @param {string} bloc
   * @param {number} [idx]
   * @returns {string}
   */
  function condenserAncienResultatOutil(bloc, idx) {
    var s = String(bloc || '').trim();
    if (!s || s.length <= 220) return s;
    var cmdM = s.match(/^(?:commande|action|arguments)\s*:\s*(.+)$/m)
      || s.match(/^---\s*\[\d+\]\s*(?:OK|ÉCHEC|ECHEC)\s*[—-]\s*(.+?)\s*(?:---)?$/m);
    var okM = s.match(/^succes\s*:\s*(oui|non)/mi);
    var codeM = s.match(/^code\s*:\s*([^\s]+)/m);
    var cmd = cmdM ? cmdM[1].trim().slice(0, 90) : s.split('\n')[0].slice(0, 90);
    var etat = okM ? (okM[1].toLowerCase() === 'oui' ? 'OK' : 'ÉCHEC') : (/ÉCHEC|ECHEC/i.test(cmd) ? 'ÉCHEC' : 'OK');
    var code = codeM ? (' code=' + codeM[1]) : '';
    var num = (typeof idx === 'number' && !isNaN(idx)) ? (idx + 1) : 1;
    return '[T' + num + '] ' + cmd + ' -> ' + etat + code + ' (' + s.length + ' car. condensés)';
  }

  function chargerMemoireTravail() {
    if (typeof localStorage === 'undefined') return;
    try {
      var brut = localStorage.getItem(CLE_WM);
      if (brut) {
        var parsed = JSON.parse(brut);
        if (parsed && typeof parsed === 'object') memoireTravail = parsed;
      }
    } catch (_) {
      memoireTravail = {};
    }
  }

  function sauverMemoireTravail() {
    if (typeof localStorage === 'undefined') return;
    try {
      var ids = Object.keys(memoireTravail);
      if (ids.length > MAX_WM_CONVOS) {
        ids.sort(function (a, b) {
          return (memoireTravail[a].maj || 0) - (memoireTravail[b].maj || 0);
        });
        for (var i = 0; i < ids.length - MAX_WM_CONVOS; i++) {
          delete memoireTravail[ids[i]];
        }
      }
      localStorage.setItem(CLE_WM, JSON.stringify(memoireTravail));
    } catch (_) {}
  }

  chargerMemoireTravail();

  /**
   * @param {string} convoId
   * @returns {WorkingMemoryEntry}
   */
  function obtenirMemoire(convoId) {
    var id = String(convoId || 'default');
    if (!memoireTravail[id]) {
      memoireTravail[id] = {
        objectif: '',
        fichiers_modifies: [],
        fichiers_lus: [],
        tests: { passes: [], echoues: [] },
        hypotheses_ecartees: [],
        maj: Date.now(),
      };
    }
    return memoireTravail[id];
  }

  /**
   * @param {string[]} arr
   * @param {string} val
   * @param {number} max
   */
  function ajouterUnique(arr, val, max) {
    var v = String(val || '').trim();
    if (!v) return;
    var idx = arr.indexOf(v);
    if (idx >= 0) arr.splice(idx, 1);
    arr.push(v);
    while (arr.length > max) arr.shift();
  }

  /**
   * @param {string} convoId
   * @param {string} texte
   */
  function definirObjectif(convoId, texte) {
    var s = String(texte || '').replace(/\s+/g, ' ').trim();
    if (!s || s.indexOf('<resultat_') >= 0 || s.indexOf('=== RÉSULTAT') === 0) return;
    var wm = obtenirMemoire(convoId);
    wm.objectif = s.slice(0, 240);
    wm.maj = Date.now();
    sauverMemoireTravail();
  }

  /**
   * @param {string} convoId
   */
  function resetMemoireTravail(convoId) {
    var id = String(convoId || 'default');
    delete memoireTravail[id];
    delete stagnationParConvo[id];
    delete cacheLecturesParConvo[id];
    sauverMemoireTravail();
  }

  /**
   * Normalise un message d'erreur pour détecter deux échecs sémantiquement identiques.
   * @param {string} stderr
   * @param {string} commande
   * @returns {string}
   */
  function signatureErreur(stderr, commande) {
    var raw = String(stderr || '').trim();
    if (!raw) return '';
    var norm = raw
      .toLowerCase()
      .replace(/[a-z]:\\[^\s:'"]+/gi, '<path>')
      .replace(/\/[^\s:'"]+/g, '<path>')
      .replace(/\bline\s+\d+\b|\bligne\s+\d+\b|:\d+(?::\d+)?/g, ':<n>')
      .replace(/\b\d+\s*(?:ms|s|o|ko|mo)\b/g, '<t>')
      .replace(/\b0x[0-9a-f]+\b/g, '<hex>')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 140);
    var cmdHead = String(commande || '').trim().toLowerCase().split(/\s+/).slice(0, 2).join(' ');
    return cmdHead + '::' + norm;
  }

  /**
   * Met à jour la Working Memory et évalue la stagnation sémantique sur un tour d'outils.
   * @param {string} convoId
   * @param {Array<{ commande?: string, ok?: boolean, stdout?: string, stderr?: string, type?: string }>} resultats
   * @returns {{ stagnation: boolean, effortBoost: boolean, alerte: string, memoire: WorkingMemoryEntry }}
   */
  function enregistrerResultatsTour(convoId, resultats) {
    var id = String(convoId || 'default');
    var wm = obtenirMemoire(id);
    if (!stagnationParConvo[id]) {
      stagnationParConvo[id] = { derniereSignature: '', consecutifs: 0, effortBoost: false, derniereAlerte: '' };
    }
    var stag = stagnationParConvo[id];
    var erreursTour = [];
    var succesEditOuTest = false;

    var liste = Array.isArray(resultats) ? resultats : [];
    for (var i = 0; i < liste.length; i++) {
      var r = liste[i] || {};
      var cmd = String(r.commande || '').trim();
      var ok = r.ok !== false;
      var stderr = String(r.stderr || '').trim();

      var mEdit = cmd.match(/^(?:enregistrer|patch|edit)\s+(.+)$/i);
      if (mEdit) {
        if (ok) {
          ajouterUnique(wm.fichiers_modifies, mEdit[1], 16);
          invaliderCacheLecture(id, mEdit[1]);
          succesEditOuTest = true;
        } else {
          ajouterUnique(wm.hypotheses_ecartees, (cmd + ' → ' + stderr).slice(0, 140), 10);
        }
      } else if (/^athena-read\b/i.test(cmd)) {
        var mf = cmd.match(/(?:fichier|chemin|path)=["']?([^"'\s]+)/i);
        if (mf) ajouterUnique(wm.fichiers_lus, mf[1], 12);
      } else if (/^(?:run|athena-run|exec|athena-exec)\b/i.test(cmd) || /\b(test|pytest|jest|vitest|cargo|tsc|node)\b/i.test(cmd)) {
        var labelTest = cmd.slice(0, 72);
        if (ok) {
          ajouterUnique(wm.tests.passes, labelTest, 10);
          var idxE = wm.tests.echoues.indexOf(labelTest);
          if (idxE >= 0) wm.tests.echoues.splice(idxE, 1);
          succesEditOuTest = true;
        } else {
          ajouterUnique(wm.tests.echoues, labelTest, 10);
          ajouterUnique(wm.hypotheses_ecartees, (labelTest + ' → ' + stderr).slice(0, 140), 10);
        }
      } else if (!ok && stderr) {
        ajouterUnique(wm.hypotheses_ecartees, (cmd.slice(0, 50) + ' → ' + stderr).slice(0, 140), 10);
      }

      if (!ok && stderr) {
        var sig = signatureErreur(stderr, cmd);
        if (sig) erreursTour.push({ sig: sig, cmd: cmd, stderr: stderr });
      }
    }

    var alerte = '';
    if (erreursTour.length > 0) {
      var sigPrincipale = erreursTour[0].sig;
      if (sigPrincipale && sigPrincipale === stag.derniereSignature) {
        stag.consecutifs += 1;
      } else {
        stag.derniereSignature = sigPrincipale;
        stag.consecutifs = 1;
      }
      if (stag.consecutifs >= 2) {
        stag.effortBoost = true;
        alerte = '<alerte_stagnation>STAGNATION DÉTECTÉE (×' + stag.consecutifs
          + ' erreurs identiques consécutives sur « ' + erreursTour[0].cmd.slice(0, 80) + ' »). '
          + 'STOP : ne répète plus la même approche. Change immédiatement de stratégie : '
          + '(1) relis le contexte réel du fichier avec `athena-read`, '
          + '(2) vérifie les hypothèses écartées dans `<memoire_travail>`, '
          + '(3) envisage `athena-revert` si une édition a introduit une régression, puis applique une correction structurelle.</alerte_stagnation>';
        stag.derniereAlerte = alerte;
      }
    } else if (succesEditOuTest) {
      stag.derniereSignature = '';
      stag.consecutifs = 0;
      stag.effortBoost = false;
      stag.derniereAlerte = '';
    }

    wm.maj = Date.now();
    sauverMemoireTravail();

    return {
      stagnation: stag.consecutifs >= 2,
      effortBoost: stag.effortBoost,
      alerte: alerte,
      memoire: wm,
    };
  }

  /**
   * @param {string} convoId
   * @returns {boolean}
   */
  function escaladeEffortActive(convoId) {
    var id = String(convoId || 'default');
    return Boolean(stagnationParConvo[id] && stagnationParConvo[id].effortBoost);
  }

  /**
   * Escalade temporairement un niveau d'effort (low→medium, medium→high).
   * @param {string} effortActuel
   * @param {string[]} [admis]
   * @returns {string}
   */
  function escaladerEffort(effortActuel, admis) {
    var echelle = ['low', 'medium', 'high', 'xhigh', 'max'];
    var cur = echelle.indexOf(String(effortActuel || 'medium'));
    if (cur < 0) cur = 1;
    // Escalade d'un cran jusqu'à 'high' maximum (pour éviter le timeout en xhigh/max)
    var cibleIdx = Math.min(cur + 1, 2);
    var liste = Array.isArray(admis) && admis.length ? admis : echelle;
    for (var i = cibleIdx; i < echelle.length; i++) {
      if (liste.indexOf(echelle[i]) >= 0) return echelle[i];
    }
    return effortActuel || 'medium';
  }

  /**
   * Formate la Working Memory en bloc compact injecté dans le prompt système.
   * @param {string} convoId
   * @returns {string}
   */
  function formaterMemoireTravail(convoId) {
    var id = String(convoId || 'default');
    var wm = memoireTravail[id];
    if (!wm) return '';
    var hasData = Boolean(
      wm.objectif
      || wm.fichiers_modifies.length
      || wm.tests.passes.length
      || wm.tests.echoues.length
      || wm.hypotheses_ecartees.length
    );
    if (!hasData) return '';
    var lignes = ['<memoire_travail>'];
    if (wm.objectif) lignes.push('Objectif : ' + wm.objectif);
    if (wm.fichiers_modifies.length) lignes.push('Fichiers modifiés : ' + wm.fichiers_modifies.join(', '));
    if (wm.fichiers_lus.length) lignes.push('Fichiers lus : ' + wm.fichiers_lus.slice(-8).join(', '));
    if (wm.tests.passes.length) lignes.push('Tests/vérifications réussis : ' + wm.tests.passes.slice(-6).join(' ; '));
    if (wm.tests.echoues.length) lignes.push('Tests/vérifications en échec : ' + wm.tests.echoues.slice(-6).join(' ; '));
    if (wm.hypotheses_ecartees.length) lignes.push('Pistes échouées (ne pas répéter) :\n- ' + wm.hypotheses_ecartees.slice(-5).join('\n- '));
    lignes.push('</memoire_travail>');
    return lignes.join('\n');
  }

  /**
   * @param {string} texte
   * @returns {string|null}
   */
  function extraireCheminLecture(texte) {
    var m = String(texte || '').match(/athena-read\s+[^\n]*?(?:fichier|chemin|path)=["']?([^"'\s\n]+)/i);
    if (m) return m[1].trim().toLowerCase();
    var m2 = String(texte || '').match(/^\[([^\]]+)\]\s+\d+\s+entrees/m);
    if (m2) return 'list:' + m2[1].trim().toLowerCase();
    return null;
  }

  /**
   * @param {ChatMessage} m
   * @returns {boolean}
   */
  function estRetourOutil(m) {
    if (!m || (m.role !== 'user' && m.role !== 'tool') || typeof m.content !== 'string') return false;
    if (m.role === 'tool') return true;
    var c = m.content;
    return c.indexOf('<resultat_lecture>') >= 0
      || c.indexOf('<resultat_commande>') >= 0
      || c.indexOf('<resultat_navigateur>') >= 0
      || c.indexOf('<verification_ecriture>') >= 0;
  }

  /**
   * @param {string} str
   * @param {number} maxLen
   * @returns {string}
   */
  function tronquerTeteQueue(str, maxLen) {
    var s = String(str || '');
    if (s.length <= maxLen) return s;
    var head = Math.floor(maxLen * 0.58);
    var tail = maxLen - head - 48;
    return s.slice(0, head)
      + '\n\n[… ' + (s.length - head - tail) + ' caractères anciens élagués …]\n\n'
      + s.slice(-Math.max(0, tail));
  }

  /**
   * Élagage sélectif sans perte d'information utile.
   * @param {ChatMessage[]} messages
   * @returns {ChatMessage[]}
   */
  function elaguerHistoriqueOutils(messages) {
    if (!Array.isArray(messages) || messages.length < 4) return messages;
    var out = messages.slice();
    /** @type {Record<string, number>} */
    var derniereLectureParFichier = {};
    var dernierSnapNav = -1;

    for (var i = 0; i < out.length; i++) {
      var m = out[i];
      if (!estRetourOutil(m) || typeof m.content !== 'string') continue;
      if (m.content.indexOf('<resultat_lecture>') >= 0) {
        var f = extraireCheminLecture(m.content);
        if (f) derniereLectureParFichier[f] = i;
      }
      if (m.content.indexOf('<resultat_navigateur>') >= 0) {
        dernierSnapNav = i;
      }
    }

    var seuilRecent = Math.max(0, out.length - 3);
    for (var j = 0; j < seuilRecent; j++) {
      var msg = out[j];
      if (!estRetourOutil(msg) || typeof msg.content !== 'string') continue;
      var c = msg.content;

      if (c.indexOf('<resultat_lecture>') >= 0) {
        var fKey = extraireCheminLecture(c);
        if (fKey && derniereLectureParFichier[fKey] > j) {
          out[j] = Object.assign({}, msg, {
            content: '<resultat_lecture>[Ancienne lecture de ' + fKey + ' remplacée par une version plus récente dans l\'historique]</resultat_lecture>',
          });
          continue;
        }
      }

      if (c.indexOf('<resultat_navigateur>') >= 0 && dernierSnapNav > j && c.length > 600) {
        var uMatch = c.match(/URL:\s*(\S+)/i);
        var tMatch = c.match(/Titre:\s*([^\n]+)/i);
        out[j] = Object.assign({}, msg, {
          content: '<resultat_navigateur>[Ancien snapshot navigateur condensé — '
            + (uMatch ? ('URL: ' + uMatch[1] + ' ') : '')
            + (tMatch ? ('Titre: ' + tMatch[1].trim()) : '')
            + ']</resultat_navigateur>',
        });
        continue;
      }

      if (c.length > 6500) {
        out[j] = Object.assign({}, msg, {
          content: tronquerTeteQueue(c, 6000),
        });
      }
    }
    return out;
  }

  /**
   * Protocole natif tool_calls + role:"tool" de bout en bout.
   * - Si supporteFC=true : préserve `{ role:"assistant", tool_calls }` et `{ role:"tool", tool_call_id, name, content }`
   *   en vérifiant l'intégrité stricte (chaque tool_call_id d'un assistant doit être suivi d'un role:"tool" correspondant,
   *   sinon on aplatit proprement pour éviter un 400 OpenAI/NVIDIA).
   * - Si supporteFC=false : aplatit les messages `role:"tool"` en `role:"user"` et retire `tool_calls`.
   * @param {ChatMessage[]} messages
   * @param {boolean} supporteFC
   * @returns {ChatMessage[]}
   */
  function normaliserMessagesNatifs(messages, supporteFC) {
    if (!Array.isArray(messages)) return [];
    if (!supporteFC) {
      return messages.map(function (m) {
        if (!m) return m;
        if (m.role === 'tool') {
          var prefix = m.name ? ('[Résultat outil ' + m.name + ']\n') : '';
          return { role: 'user', content: prefix + String(m.content || '') };
        }
        if (m.role === 'assistant' && Array.isArray(m.tool_calls)) {
          return { role: 'assistant', content: typeof m.content === 'string' ? m.content : '' };
        }
        return m;
      });
    }

    /** @type {ChatMessage[]} */
    var out = [];
    for (var i = 0; i < messages.length; i++) {
      var cur = messages[i];
      if (!cur) continue;
      if (cur.role === 'assistant' && Array.isArray(cur.tool_calls) && cur.tool_calls.length > 0) {
        var ids = cur.tool_calls.map(function (tc) { return tc && tc.id ? String(tc.id) : ''; }).filter(Boolean);
        var toolMsgs = [];
        var k = i + 1;
        while (k < messages.length && messages[k] && messages[k].role === 'tool') {
          toolMsgs.push(messages[k]);
          k++;
        }
        // Vérifier que tous les tool_call_id attendus sont présents juste après
        var idsPresents = {};
        for (var t = 0; t < toolMsgs.length; t++) {
          if (toolMsgs[t].tool_call_id) idsPresents[String(toolMsgs[t].tool_call_id)] = true;
        }
        var complet = ids.length > 0 && ids.every(function (id) { return Boolean(idsPresents[id]); });
        if (complet) {
          out.push({
            role: 'assistant',
            content: typeof cur.content === 'string' ? cur.content : '',
            tool_calls: cur.tool_calls,
          });
          for (var t2 = 0; t2 < toolMsgs.length; t2++) {
            out.push({
              role: 'tool',
              tool_call_id: String(toolMsgs[t2].tool_call_id || ''),
              name: String(toolMsgs[t2].name || 'tool'),
              content: String(toolMsgs[t2].content || ''),
            });
          }
          i = k - 1;
        } else {
          // Paire incomplète : repli sûr en texte standard pour éviter HTTP 400
          out.push({ role: 'assistant', content: typeof cur.content === 'string' ? cur.content : '' });
        }
      } else if (cur.role === 'tool') {
        // Message tool orphelin : repli sûr en user
        out.push({ role: 'user', content: String(cur.content || '') });
      } else {
        out.push(cur);
      }
    }
    return out;
  }

  /**
   * Construit des messages natifs `role:"tool"` à partir des tool_calls d'un assistant et des résultats d'exécution.
   * @param {ToolCallItem[]} toolCalls
   * @param {Array<{ commande?: string, ok?: boolean, stdout?: string, stderr?: string }>} resultats
   * @returns {ChatMessage[]}
   */
  function construireMessagesOutils(toolCalls, resultats) {
    if (!Array.isArray(toolCalls) || !toolCalls.length) return [];
    var res = Array.isArray(resultats) ? resultats : [];
    var resIdx = 0;
    return toolCalls.map(function (tc, idx) {
      var nomOutil = String((tc.function && tc.function.name) || 'tool');
      if (nomOutil === 'update_plan') {
        return {
          role: 'tool',
          tool_call_id: String(tc.id || ('call_' + idx)),
          name: 'update_plan',
          content: '[OK] Plan mis à jour.',
        };
      }
      var r = res[resIdx++] || res[res.length - 1] || { ok: true, stdout: '(exécuté)' };
      var body = (r.ok === false ? '[ÉCHEC] ' : '[OK] ')
        + String(r.stdout || '')
        + (r.stderr ? ('\nSTDERR:\n' + String(r.stderr)) : '');
      return {
        role: 'tool',
        tool_call_id: String(tc.id || ('call_' + idx)),
        name: nomOutil,
        content: body.trim() || '(aucune sortie)',
      };
    });
  }

  /**
   * Précharge et met en cache la Repo Map Rust du projet actif (< 30 ms).
   * @param {string} cwd
   * @param {boolean} [force]
   * @returns {Promise<string>}
   */
  async function rafraichirRepoMap(cwd, force) {
    var dir = String(cwd || '').trim();
    if (!dir) {
      repoMapCache = { cwd: '', carte: '', ts: 0 };
      if (typeof window !== 'undefined') /** @type {any} */ (window).__athenaRepoMap = '';
      return '';
    }
    if (!force && repoMapCache.cwd === dir && repoMapCache.carte && (Date.now() - repoMapCache.ts) < 20000) {
      return repoMapCache.carte;
    }
    try {
      var r = await fetch('/api/repo-map?cwd=' + encodeURIComponent(dir) + (force ? '&force=1' : ''));
      if (!r.ok) return repoMapCache.cwd === dir ? repoMapCache.carte : '';
      var d = await r.json();
      if (d && d.ok && typeof d.carte === 'string') {
        repoMapCache = { cwd: dir, carte: d.carte, ts: Date.now() };
        if (typeof window !== 'undefined') {
          /** @type {any} */ (window).__athenaRepoMap = d.carte;
          if (/** @type {any} */ (window).AthenaStore && typeof /** @type {any} */ (window).AthenaStore.set === 'function') {
            /** @type {any} */ (window).AthenaStore.set('repoMap', d.carte);
          }
        }
        return d.carte;
      }
    } catch (_) {}
    return '';
  }

  /**
   * Sous-agent recherche isolé en lecture seule (delegate_research).
   * @param {string} question
   * @param {string} [chemin]
   * @param {string} [cwd]
   * @returns {Promise<{ ok: boolean, stdout?: string, erreur?: string }>}
   */
  async function deleguerRecherche(question, chemin, cwd) {
    var q = String(question || '').trim();
    if (!q) return { ok: false, erreur: 'question requise pour delegate_research' };
    var wAny = typeof window !== 'undefined' ? /** @type {any} */ (window) : null;
    var dir = String(cwd || (wAny && typeof wAny.athenaDossierActif === 'function' ? wAny.athenaDossierActif() : '') || '').trim();
    var cwdQ = dir ? ('&cwd=' + encodeURIComponent(dir)) : '';
    var mots = q.toLowerCase().replace(/[^a-z0-9_.\-/À-ÿ\s]/gi, ' ').split(/\s+/)
      .filter(function (w) { return w.length >= 3 && !/^(les|des|une|pour|dans|avec|comment|quels?|tout|tous|est|que|qui|sur|par|pas|plus|the|and|for|how|what)$/.test(w); })
      .slice(0, 4);

    var lignes = ['=== RAPPORT SOUS-AGENT RECHERCHE (lecture seule) ===', 'Question : ' + q];
    try {
      var qFich = mots[0] || '';
      var rSearch = await fetch('/api/search-files?q=' + encodeURIComponent(qFich) + cwdQ + '&limit=12');
      var dSearch = rSearch.ok ? await rSearch.json().catch(function () { return null; }) : null;
      var fichiers = (dSearch && Array.isArray(dSearch.entrees)) ? dSearch.entrees : [];
      if (fichiers.length) {
        lignes.push('\nFichiers candidats (' + fichiers.length + ') :');
        fichiers.slice(0, 10).forEach(function (f) {
          lignes.push('  - ' + (f.chemin_rel || f.nom) + (f.taille ? (' (' + f.taille + ' o)') : ''));
        });
      }

      for (var mi = 0; mi < Math.min(2, mots.length); mi++) {
        var rGrep = await fetch('/api/grep', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            motif: mots[mi],
            chemin: chemin || '.',
            cwd: dir || undefined,
            max_occurrences: 15,
          }),
        });
        var dGrep = rGrep.ok ? await rGrep.json().catch(function () { return null; }) : null;
        if (dGrep && Array.isArray(dGrep.occurrences) && dGrep.occurrences.length) {
          lignes.push('\nOccurrences « ' + mots[mi] + ' » (' + dGrep.occurrences.length + ') :');
          dGrep.occurrences.slice(0, 12).forEach(function (o) {
            lignes.push('  ' + o.fichier + ':' + o.n + ': ' + String(o.ligne || '').slice(0, 140));
          });
        }
      }

      for (var fi = 0; fi < Math.min(2, fichiers.length); fi++) {
        var cible = fichiers[fi].chemin_rel || fichiers[fi].nom;
        var rRead = await fetch('/api/read?chemin=' + encodeURIComponent(cible) + '&debut=1&fin=60' + cwdQ);
        var dRead = rRead.ok ? await rRead.json().catch(function () { return null; }) : null;
        if (dRead && dRead.ok !== false) {
          var txt = String(dRead.texte != null ? dRead.texte : (dRead.contenu || '')).slice(0, 1800);
          if (txt) {
            lignes.push('\nExtrait ' + cible + ' (L1–L60) :\n' + txt);
          }
        }
      }
    } catch (e) {
      lignes.push('Note : erreur partielle recherche (' + String(e && /** @type {any} */ (e).message || e) + ')');
    }
    return { ok: true, stdout: lignes.join('\n') };
  }

  var api = {
    elaguerHistoriqueOutils: elaguerHistoriqueOutils,
    normaliserMessagesNatifs: normaliserMessagesNatifs,
    construireMessagesOutils: construireMessagesOutils,
    rafraichirRepoMap: rafraichirRepoMap,
    deleguerRecherche: deleguerRecherche,
    repoMapActuelle: function () { return repoMapCache.carte || ''; },
    definirObjectif: definirObjectif,
    enregistrerResultatsTour: enregistrerResultatsTour,
    formaterMemoireTravail: formaterMemoireTravail,
    lireMemoireTravail: obtenirMemoire,
    resetMemoireTravail: resetMemoireTravail,
    escaladeEffortActive: escaladeEffortActive,
    escaladerEffort: escaladerEffort,
    signatureErreur: signatureErreur,
    hashRapide: hashRapide,
    verifierCacheLecture: verifierCacheLecture,
    invaliderCacheLecture: invaliderCacheLecture,
    filtrerRepoMap: filtrerRepoMap,
    condenserAncienResultatOutil: condenserAncienResultatOutil,
  };

  if (typeof window !== 'undefined') {
    /** @type {any} */ (window).AthenaHarness = api;
    window.addEventListener('athena:folder-changed', function (ev) {
      var d = ev && /** @type {any} */ (ev).detail ? String(/** @type {any} */ (ev).detail) : '';
      rafraichirRepoMap(d, true);
    });
    setTimeout(function () {
      var wAny = /** @type {any} */ (window);
      if (typeof wAny.athenaDossierActif === 'function') {
        var d0 = wAny.athenaDossierActif();
        if (d0) rafraichirRepoMap(d0, false);
      }
    }, 600);
  }
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})();
