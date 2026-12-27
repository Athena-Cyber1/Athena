// @ts-check
/* ============================================================================
 * Athéna — Compaction & Budget Contexte (docs/api-compaction.js)
 * Extrait de docs/api-shim.js : estimation des jetons, limites par modèle,
 * troncature tête+queue, sélection du petit modèle de résumé et compaction LLM.
 * ============================================================================ */
(function (root) {
  'use strict';

  const MATIERE_RESUME = 120000;
  const TAILLE_MAX_MESSAGE = 96000;

  /**
   * @param {any} entry
   * @param {any} reg
   * @returns {number}
   */
  function limiteModele(entry, reg) {
    const defaut = (reg && reg.LIMITE_DEFAUT) || 262144;
    if (!entry) return defaut;
    if (typeof entry.ctx === 'number' && entry.ctx > 0) return entry.ctx;
    const id = (entry.providerKey || '') + ':' + (entry.model || '');
    if (reg && reg.LIMITES_CONTEXTE && reg.LIMITES_CONTEXTE[id] !== undefined) return reg.LIMITES_CONTEXTE[id];
    if (entry.providerKey === 'openrouter' && reg && reg.LIMITES_OR && reg.LIMITES_OR[entry.model] !== undefined) {
      return reg.LIMITES_OR[entry.model];
    }
    if (entry.providerKey === 'openrouter') return defaut;
    if (entry.providerKey === 'nvidia') return 131072;
    return defaut;
  }

  /** @param {Array<any>} msgs */
  function jetonsEstimes(msgs) {
    let n = 0;
    const list = msgs || [];
    for (let i = 0; i < list.length; i++) {
      const m = list[i];
      n += Math.ceil(String((m && m.content) || '').length / 3.0) + 4;
    }
    return n;
  }

  /** @param {Array<any>} messages */
  function tronquerGros(messages) {
    let touche = 0;
    const tete = Math.floor(TAILLE_MAX_MESSAGE * 0.6);
    const queue = Math.floor(TAILLE_MAX_MESSAGE * 0.3);
    for (let i = 0; i < messages.length; i++) {
      const m = messages[i];
      if (!m || typeof m.content !== 'string' || m.content.length <= TAILLE_MAX_MESSAGE) continue;
      messages[i] = {
        role: m.role,
        content: m.content.slice(0, tete)
          + '\n\n[…message trop long pour la fenêtre du modèle : milieu coupé…]\n\n'
          + m.content.slice(-queue),
      };
      touche += 1;
    }
    return touche;
  }

  /**
   * Sélectionne un petit modèle léger disponible pour les résumés de compaction.
   * @param {Array<any>} cat
   * @param {(pk: string) => boolean} providerSain
   */
  function petitPourResume(cat, providerSain) {
    const ordre = [
      'cohere/north-mini-code:free',
      'inclusionai/ling-3.0-flash-sante:free',
      'inclusionai/ling-3.0-flash-fin:free',
      'poolside/laguna-s-2.1:free',
      'poolside/laguna-xs-2.1:free',
    ];
    for (let p = 0; p < ordre.length; p++) {
      for (let q = 0; q < (cat || []).length; q++) {
        const e = cat[q];
        if (e && e.model === ordre[p] && e.up && e.chat !== false && providerSain(e.providerKey)) {
          return e;
        }
      }
    }
    return null;
  }

  /**
   * @param {Array<any>} msgs
   * @param {any} entry
   * @param {AbortSignal | null | undefined} signal
   * @param {{ reg: any, catalogue: () => Array<any>, providerSain: (pk: string) => boolean, appelBorne: Function, callModel: Function }} deps
   */
  async function compresserSiPlein(msgs, entry, signal, deps) {
    const limite = limiteModele(entry, deps.reg);
    const travail = (msgs || []).slice();
    let tronques = 0;
    let utilises = jetonsEstimes(travail);
    if (utilises > limite * 0.95) tronques = tronquerGros(travail);
    utilises = jetonsEstimes(travail);
    const noteTronque = tronques
      ? ('troncature : ' + tronques + ' message(s) géant(s) coupés tête+queue pour tenir la fenêtre')
      : null;
    if (utilises <= limite * 0.95) {
      return { messages: travail, note: noteTronque, utilises, limite };
    }
    const systeme = travail.filter((m) => m && m.role === 'system');
    const tous = travail.filter((m) => !m || m.role !== 'system');
    /** @type {Array<any>} */
    const garder = [];
    let tenu = 0;
    let k = tous.length;
    while (k > 0) {
      const ct = jetonsEstimes([tous[k - 1]]);
      if (garder.length >= 4 && tenu + ct > limite * 0.85) break;
      garder.unshift(tous[k - 1]);
      tenu += ct;
      k -= 1;
    }
    const recents = garder;
    const anciens = tous.slice(0, k);
    if (!anciens.length) {
      return { messages: travail, note: noteTronque, utilises, limite };
    }
    let resume = null;
    try {
      const cat = deps.catalogue();
      let eRes = petitPourResume(cat, deps.providerSain);
      if (!eRes && entry && entry.up && deps.providerSain(entry.providerKey)) eRes = entry;
      for (let i = 0; !eRes && i < cat.length; i++) {
        if (cat[i].up && cat[i].chat !== false && deps.providerSain(cat[i].providerKey)) {
          eRes = cat[i];
          break;
        }
      }
      if (eRes) {
        let matiere = anciens.map((m) => (m.role || '?') + ' : ' + String(m.content || '')).join('\n');
        if (matiere.length > MATIERE_RESUME) {
          const teteR = Math.floor(MATIERE_RESUME * 0.3);
          matiere = matiere.slice(0, teteR) + '\n[…]\n' + matiere.slice(-(MATIERE_RESUME - teteR));
        }
        const txt = await deps.appelBorne(deps.callModel(eRes, [
          {
            role: 'system',
            content: 'Résume fidèlement et COMPLÈTEMENT les faits établis, fichiers lus/modifiés, bugs trouvés, décisions prises, commandes exécutées et reste à faire. Réponds UNIQUEMENT avec le résumé.',
          },
          { role: 'user', content: matiere },
        ], signal), 120000);
        if (txt && String(txt).trim()) resume = String(txt).trim().slice(0, 24000);
      }
    } catch (e) {
      if (e && e.name === 'AbortError') throw e;
      resume = null;
    }
    let compresse;
    let note;
    if (resume) {
      compresse = systeme.concat([{
        role: 'user',
        content: '[Contexte compressé automatiquement : ' + anciens.length + ' anciens messages résumés]\n' + resume,
      }], recents);
      note = 'contexte compressé (' + anciens.length + ' messages résumés)';
    } else {
      compresse = systeme.concat(recents);
      note = 'contexte tronqué (' + anciens.length + ' anciens messages retirés, résumé impossible)';
    }
    if (noteTronque) note = note + ' ; ' + noteTronque;
    return { messages: compresse, note, utilises, limite };
  }

  /**
   * Résumé structuré réel via le modèle actif ou un modèle léger.
   * @param {Array<any>} anciens
   * @param {any} entryPref
   * @param {any} wmObj
   * @param {AbortSignal | null | undefined} signal
   * @param {{ catalogue: () => Array<any>, providerSain: (pk: string) => boolean, nouvelEtat: () => any, appelBorne: Function, callModel: Function }} deps
   */
  async function resumerHistoriqueReel(anciens, entryPref, wmObj, signal, deps) {
    if (!Array.isArray(anciens) || !anciens.length) return null;
    const cat = deps.catalogue();
    let eRes = (entryPref && entryPref.up && deps.providerSain(entryPref.providerKey))
      ? entryPref
      : petitPourResume(cat, deps.providerSain);
    if (!eRes) {
      for (let i = 0; i < cat.length; i++) {
        if (cat[i].up && cat[i].chat !== false && deps.providerSain(cat[i].providerKey)) {
          eRes = cat[i];
          break;
        }
      }
    }
    /** @type {string[]} */
    const wmLines = [];
    if (wmObj && typeof wmObj === 'object') {
      if (wmObj.objectif) wmLines.push('Objectif : ' + wmObj.objectif);
      if (Array.isArray(wmObj.fichiers_modifies) && wmObj.fichiers_modifies.length) {
        wmLines.push('Fichiers modifiés : ' + wmObj.fichiers_modifies.join(', '));
      }
      if (wmObj.tests && Array.isArray(wmObj.tests.passes) && wmObj.tests.passes.length) {
        wmLines.push('Tests réussis : ' + wmObj.tests.passes.slice(-5).join(' ; '));
      }
      if (wmObj.tests && Array.isArray(wmObj.tests.echoues) && wmObj.tests.echoues.length) {
        wmLines.push('Tests échoués : ' + wmObj.tests.echoues.slice(-5).join(' ; '));
      }
    }
    let matiere = anciens.map((m) => (m && m.role ? m.role : '?') + ' : ' + String((m && m.content) || '').slice(0, 6000)).join('\n');
    if (matiere.length > MATIERE_RESUME) {
      const tete = Math.floor(MATIERE_RESUME * 0.3);
      matiere = matiere.slice(0, tete) + '\n[…]\n' + matiere.slice(-(MATIERE_RESUME - tete));
    }
    let resumeTxt = '';
    if (eRes) {
      try {
        const etComp = deps.nouvelEtat();
        etComp.effort = 'low';
        const raw = await deps.appelBorne(deps.callModel(eRes, [
          {
            role: 'system',
            content: 'Tu es le compresseur de mémoire d\'Athéna. Produis un résumé structuré, factuel et dense en Markdown (Objectif, Fichiers & modifications, Décisions & faits établis, Vérifications/tests, Reste à faire). Ne perds aucun chemin ni identifiant technique. Réponds UNIQUEMENT par le résumé.',
          },
          {
            role: 'user',
            content: (wmLines.length ? ('Mémoire de travail :\n' + wmLines.join('\n') + '\n\n') : '')
              + 'Messages à compacter (' + anciens.length + ') :\n' + matiere,
          },
        ], signal, null, etComp), 60000);
        if (typeof raw === 'string' && raw.trim()) resumeTxt = raw.trim().slice(0, 16000);
      } catch (eR) {
        if (eR && eR.name === 'AbortError') throw eR;
      }
    }
    if (!resumeTxt) {
      const userPrompts = anciens
        .filter((m) => m && m.role === 'user' && typeof m.content === 'string' && m.content.indexOf('<resultat_') < 0)
        .map((m) => '- ' + m.content.replace(/\s+/g, ' ').trim().slice(0, 180))
        .slice(-8);
      resumeTxt = '### Résumé compacté (' + anciens.length + ' messages)\n'
        + (wmLines.length ? (wmLines.join('\n') + '\n\n') : '')
        + (userPrompts.length ? ('Demandes précédentes :\n' + userPrompts.join('\n')) : 'Historique antérieur condensé.');
    }
    return {
      summary: '<checkpoint_compaction>\n' + resumeTxt + '\n</checkpoint_compaction>',
      model: eRes ? (eRes.name || eRes.id) : 'extractif',
      llm: Boolean(eRes && resumeTxt.indexOf('### Résumé compacté') !== 0),
    };
  }

  const api = {
    MATIERE_RESUME,
    TAILLE_MAX_MESSAGE,
    limiteModele,
    jetonsEstimes,
    tronquerGros,
    petitPourResume,
    compresserSiPlein,
    resumerHistoriqueReel,
  };

  if (typeof window !== 'undefined') /** @type {any} */ (window).AthenaApiCompaction = api;
  if (typeof root !== 'undefined' && root && (typeof window === 'undefined' || root !== window)) /** @type {any} */ (root).AthenaApiCompaction = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
