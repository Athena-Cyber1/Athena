// @ts-check
/* ============================================================================
 * Athéna — Module de persistance et recherche des conversations (conversation-store.js)
 * Centralise le chargement/normalisation, l'écriture atomique localStorage +
 * miroir natif Rust (Tauri), l'élagage en cas de QuotaExceeded, les dossiers
 * récents et la recherche plein texte multi-conversations.
 * ============================================================================ */
(function (root) {
  'use strict';

  /**
   * @param {string} nom
   * @param {any} defaut
   */
  function chargerStockage(nom, defaut) {
    try {
      if (typeof localStorage === 'undefined') return defaut;
      const v = JSON.parse(localStorage.getItem(nom) || 'null');
      return v ?? defaut;
    } catch (_) {
      return defaut;
    }
  }

  function creerConversation() {
    return {
      id: 'c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      titre: 'Nouvelle discussion',
      messages: [],
      maj: Date.now(),
    };
  }

  /**
   * Normalisation défensive des conversations chargées depuis le stockage.
   * @param {any} raw
   * @returns {Array<any>}
   */
  function normaliserConversations(raw) {
    const arr = Array.isArray(raw) ? raw : [];
    const propre = arr
      .filter((c) => c && typeof c === 'object' && typeof c.id === 'string' && c.id)
      .map((c) => ({
        ...c,
        titre: typeof c.titre === 'string' && c.titre ? c.titre : 'Nouvelle discussion',
        messages: Array.isArray(c.messages)
          ? c.messages.filter((m) => m && typeof m === 'object' && typeof m.content === 'string')
          : [],
        maj: typeof c.maj === 'number' && Number.isFinite(c.maj) ? c.maj : Date.now(),
      }));
    return propre.length ? propre : [creerConversation()];
  }

  /**
   * Écriture atomique localStorage + miroir natif Rust (Tauri) + élagage quota.
   * @param {{
   *   cleCourante: string,
   *   cleConvos: string,
   *   idConversation: string,
   *   convosTries: Array<any>,
   *   maxConvos?: number,
   *   storage?: Storage,
   *   tauriStorage?: { saveConversations?: (s: string) => Promise<any> } | null
   * }} opts
   * @returns {{ ok: boolean, victimes: string[], quotaEpuise: boolean }}
   */
  function persisterConversations(opts) {
    const store = opts.storage || (typeof localStorage !== 'undefined' ? localStorage : null);
    const maxConvos = Math.max(1, Number(opts.maxConvos || 50));
    const garde = (Array.isArray(opts.convosTries) ? opts.convosTries : []).slice(0, maxConvos);
    const tauriStore = opts.tauriStorage !== undefined
      ? opts.tauriStorage
      : (typeof window !== 'undefined' && /** @type {any} */ (window).AthenaTauri && /** @type {any} */ (window).AthenaTauri.enabled
          ? /** @type {any} */ (window).AthenaTauri.storage
          : null);

    const ecrire = (liste) => {
      const serialized = JSON.stringify(liste);
      if (store) {
        store.setItem(opts.cleCourante, JSON.stringify(opts.idConversation));
        store.setItem(opts.cleConvos, serialized);
      }
      if (tauriStore && typeof tauriStore.saveConversations === 'function') {
        try { tauriStore.saveConversations(serialized).catch(() => {}); } catch (_) {}
      }
    };

    try {
      ecrire(garde);
      return { ok: true, victimes: [], quotaEpuise: false };
    } catch (_) {
      const victimes = [];
      let ecritOk = false;
      while (garde.length > 1) {
        const victime = garde
          .map((c, i) => ({ c, i }))
          .filter((x) => !x.c.epingle && x.c.id !== opts.idConversation)
          .sort((a, b) => (a.c.maj || 0) - (b.c.maj || 0))[0];
        if (!victime) break;
        victimes.push(victime.c.id);
        garde.splice(victime.i, 1);
        try {
          ecrire(garde);
          ecritOk = true;
          break;
        } catch (_) {
          // continue pruning
        }
      }
      return { ok: ecritOk, victimes, quotaEpuise: !ecritOk };
    }
  }

  /**
   * Recherche plein texte locale dans les conversations (fallback JS pur, même
   * schéma de retour que la commande Rust `storage_search_conversations`).
   * @param {Array<any>} convos
   * @param {string} query
   * @param {number} [limit]
   */
  function rechercherConversationsLocal(convos, query, limit) {
    const terms = String(query || '')
      .toLowerCase()
      .split(/\s+/)
      .map((t) => t.trim())
      .filter((t) => t.length >= 2);
    if (!terms.length || !Array.isArray(convos)) return [];
    const max = Math.min(50, Math.max(1, Number(limit || 15)));
    /** @type {Array<{id: string, titre: string, extrait: string, score: number, maj: number}>} */
    const hits = [];
    for (const c of convos) {
      if (!c || !c.id) continue;
      const titre = String(c.titre || 'Sans titre');
      const titreLow = titre.toLowerCase();
      let score = 0;
      let extrait = '';
      for (const term of terms) {
        if (titreLow.includes(term)) score += 5;
      }
      if (Array.isArray(c.messages)) {
        for (const m of c.messages) {
          if (!m || typeof m.content !== 'string') continue;
          const low = m.content.toLowerCase();
          let mHits = 0;
          for (const term of terms) {
            if (low.includes(term)) mHits++;
          }
          if (mHits > 0) {
            score += mHits;
            if (!extrait) {
              const ft = terms.find((t) => low.includes(t)) || terms[0];
              const idx = low.indexOf(ft);
              const start = Math.max(0, idx - 45);
              const end = Math.min(m.content.length, idx + ft.length + 95);
              extrait = m.content.slice(start, end).replace(/\s+/g, ' ').trim();
            }
          }
        }
      }
      if (score > 0) {
        hits.push({
          id: String(c.id),
          titre,
          extrait: extrait || titre,
          score,
          maj: Number(c.maj || 0),
        });
      }
    }
    hits.sort((a, b) => (b.score - a.score) || (b.maj - a.maj));
    return hits.slice(0, max);
  }

  /**
   * Recherche unifiée : préfère la commande Rust native si disponible.
   * @param {Array<any>} convos
   * @param {string} query
   * @param {number} [limit]
   */
  async function rechercherConversations(convos, query, limit) {
    const q = String(query || '').trim();
    if (q.length < 2) return [];
    const tauri = typeof window !== 'undefined' ? /** @type {any} */ (window).AthenaTauri : null;
    if (tauri && tauri.enabled && tauri.storage && typeof tauri.storage.searchConversations === 'function') {
      try {
        const res = await tauri.storage.searchConversations(q, limit || 15);
        if (Array.isArray(res)) return res;
      } catch (_) {
        // fallback JS ci-dessous
      }
    }
    return rechercherConversationsLocal(convos, q, limit || 15);
  }

  /**
   * @param {string} cle
   * @returns {string[]}
   */
  function lireDossiersRecents(cle) {
    try {
      if (typeof localStorage === 'undefined') return [];
      const arr = JSON.parse(localStorage.getItem(cle) || '[]');
      return Array.isArray(arr) ? arr.filter((x) => typeof x === 'string' && x.trim()) : [];
    } catch (_) {
      return [];
    }
  }

  /**
   * @param {string} cle
   * @param {string} chemin
   * @param {number} [max]
   */
  function memoriserDossierRecent(cle, chemin, max) {
    const c = String(chemin || '').trim();
    if (!c) return [];
    const liste = [c, ...lireDossiersRecents(cle).filter((x) => x.toLowerCase() !== c.toLowerCase())].slice(0, max || 8);
    try {
      if (typeof localStorage !== 'undefined') localStorage.setItem(cle, JSON.stringify(liste));
    } catch (_) {}
    return liste;
  }

  const api = {
    chargerStockage,
    creerConversation,
    normaliserConversations,
    persisterConversations,
    rechercherConversationsLocal,
    rechercherConversations,
    lireDossiersRecents,
    memoriserDossierRecent,
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.AthenaConvoStore = api;
})(typeof window !== 'undefined' ? window : globalThis);
