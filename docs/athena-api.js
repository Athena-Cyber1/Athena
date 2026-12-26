// @ts-check
/* ============================================================================
 * Athéna — Client Unifié AthenaAPI (docs/athena-api.js)
 * Centralise tous les appels système/outils locaux (routés automatiquement vers
 * Tauri Rust IPC en mode desktop ou /api/* en mode Next/Web) avec timeout
 * uniforme, dossier actif implicite et contrat JSON typé.
 * ============================================================================ */
(function () {
  'use strict';

  /** @returns {string} */
  function dossierCourant() {
    if (typeof window === 'undefined') return '';
    var w = /** @type {any} */ (window);
    if (w.AthenaStore && typeof w.AthenaStore.get === 'function') {
      var f = w.AthenaStore.get('folder');
      if (f) return String(f);
    }
    if (typeof w.athenaDossierActif === 'function') {
      return String(w.athenaDossierActif() || '');
    }
    return '';
  }

  /**
   * @param {string} url
   * @param {RequestInit & { timeoutMs?: number }} [opts]
   * @returns {Promise<any>}
   */
  async function requestJson(url, opts) {
    var options = opts || {};
    var timeoutMs = typeof options.timeoutMs === 'number' ? options.timeoutMs : 25000;
    var ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    var timer = ctrl ? setTimeout(function () { try { ctrl.abort(); } catch (_) {} }, timeoutMs) : null;
    try {
      /** @type {RequestInit} */
      var init = {
        method: options.method || 'GET',
        headers: options.headers,
        body: options.body,
        signal: options.signal || (ctrl ? ctrl.signal : undefined),
      };
      var r = await fetch(url, init);
      var data = await r.json().catch(function () { return null; });
      if (!r.ok) {
        return Object.assign({ ok: false, status: r.status, erreur: 'HTTP ' + r.status }, data || {});
      }
      return data != null ? data : { ok: true };
    } catch (e) {
      return { ok: false, erreur: String(e && /** @type {any} */ (e).message || e) };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /**
   * @param {string} path
   * @param {Record<string, any>} payload
   * @param {number} [timeoutMs]
   */
  function postJson(path, payload, timeoutMs) {
    return requestJson(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload || {}),
      timeoutMs: timeoutMs,
    });
  }

  /**
   * @param {Record<string, string|number|boolean|undefined|null>} params
   * @returns {string}
   */
  function qs(params) {
    var sp = new URLSearchParams();
    Object.keys(params).forEach(function (k) {
      var v = params[k];
      if (v !== undefined && v !== null && v !== '') sp.set(k, String(v));
    });
    var s = sp.toString();
    return s ? ('?' + s) : '';
  }

  var api = {
    /** @param {string} chemin @param {{ debut?: number, fin?: number, cwd?: string }} [opts] */
    read: function (chemin, opts) {
      var o = opts || {};
      return requestJson('/api/read' + qs({
        chemin: chemin,
        debut: o.debut,
        fin: o.fin,
        cwd: o.cwd || dossierCourant(),
      }));
    },

    /** @param {string} chemin @param {{ cwd?: string, max?: number }} [opts] */
    readRaw: function (chemin, opts) {
      var o = opts || {};
      return requestJson('/api/read-raw' + qs({
        chemin: chemin,
        cwd: o.cwd || dossierCourant(),
        max: o.max,
      }));
    },

    /** @param {string} [chemin] @param {{ cwd?: string }} [opts] */
    list: function (chemin, opts) {
      var o = opts || {};
      return requestJson('/api/list' + qs({
        chemin: chemin || '.',
        cwd: o.cwd || dossierCourant(),
      }));
    },

    /** @param {string} query @param {{ cwd?: string, limit?: number }} [opts] */
    searchFiles: function (query, opts) {
      var o = opts || {};
      return requestJson('/api/search-files' + qs({
        q: query || '',
        cwd: o.cwd || dossierCourant(),
        limit: o.limit || 60,
      }));
    },

    /** @param {string} chemin @param {string} contenu @param {{ dossier?: string, confirme?: boolean, ecraser?: boolean }} [opts] */
    write: function (chemin, contenu, opts) {
      var o = opts || {};
      return postJson('/api/write', {
        chemin: chemin,
        contenu: contenu,
        dossier: o.dossier || dossierCourant() || undefined,
        confirme: o.confirme !== false,
        ecraser: o.ecraser !== false,
      });
    },

    /** @param {string} chemin @param {string} recherche @param {string} remplacement @param {{ dossier?: string, tous?: boolean, confirme?: boolean }} [opts] */
    patch: function (chemin, recherche, remplacement, opts) {
      var o = opts || {};
      return postJson('/api/patch', {
        chemin: chemin,
        recherche: recherche,
        remplacement: remplacement,
        tous: Boolean(o.tous),
        confirme: o.confirme !== false,
        dossier: o.dossier || dossierCourant() || undefined,
      });
    },

    /** @param {string} motif @param {{ chemin?: string, cwd?: string, sous?: boolean, max_occurrences?: number }} [opts] */
    grep: function (motif, opts) {
      var o = opts || {};
      return postJson('/api/grep', {
        motif: motif,
        chemin: o.chemin || '.',
        cwd: o.cwd || dossierCourant() || undefined,
        sous: o.sous !== false,
        max_occurrences: o.max_occurrences,
      });
    },

    /** @param {string} commande @param {{ cwd?: string, timeout_ms?: number, confirme?: boolean }} [opts] */
    exec: function (commande, opts) {
      var o = opts || {};
      return postJson('/api/exec', {
        commande: commande,
        cwd: o.cwd || dossierCourant() || undefined,
        timeout_ms: o.timeout_ms,
        confirme: o.confirme !== false,
      }, Math.max(30000, (o.timeout_ms || 30000) + 5000));
    },

    /** @param {string} chemin @param {{ test?: boolean, cwd?: string, timeout_ms?: number }} [opts] */
    run: function (chemin, opts) {
      var o = opts || {};
      return postJson('/api/run', {
        chemin: chemin,
        test: Boolean(o.test),
        cwd: o.cwd || dossierCourant() || undefined,
        timeout_ms: o.timeout_ms,
      }, Math.max(30000, (o.timeout_ms || 30000) + 5000));
    },

    kill: function () {
      return postJson('/api/kill', {}, 5000);
    },

    /** @param {string} [cwd] @param {boolean} [force] */
    repoMap: function (cwd, force) {
      return requestJson('/api/repo-map' + qs({
        cwd: cwd || dossierCourant(),
        force: force ? '1' : undefined,
      }));
    },

    /** @param {string} chemin @param {string} [cwd] */
    revertCheckpoint: function (chemin, cwd) {
      return postJson('/api/checkpoint-revert', {
        chemin: chemin,
        cwd: cwd || dossierCourant() || undefined,
      });
    },

    /** @param {{ cwd?: string, diff?: boolean, fichier?: string }} [opts] */
    git: function (opts) {
      var o = opts || {};
      return requestJson('/api/git' + qs({
        cwd: o.cwd || dossierCourant(),
        diff: o.diff ? '1' : undefined,
        fichier: o.fichier,
      }));
    },

    /** @param {{ cwd?: string, contenu?: string }} [opts] */
    memory: function (opts) {
      var o = opts || {};
      var cwd = o.cwd || dossierCourant();
      if (typeof o.contenu === 'string') {
        return postJson('/api/memory', { cwd: cwd || undefined, contenu: o.contenu });
      }
      return requestJson('/api/memory' + qs({ cwd: cwd }));
    },

    /** @param {string} action @param {string} [arg] @param {{ confirme?: boolean }} [opts] */
    browser: function (action, arg, opts) {
      var o = opts || {};
      return postJson('/api/browser', {
        action: action,
        arg: arg,
        confirme: o.confirme !== false,
      }, 35000);
    },

    /** @param {{ action?: string, dossier?: string }} [opts] */
    pickFolder: function (opts) {
      return postJson('/api/folder-pick', opts || {}, 120000);
    },

    health: function () {
      return requestJson('/api/health', { timeoutMs: 5000 });
    },
  };

  if (typeof window !== 'undefined') {
    /** @type {any} */ (window).AthenaAPI = api;
  }
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})();
