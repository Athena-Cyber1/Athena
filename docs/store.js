// @ts-check
/* ============================================================================
 * Athéna — Store Réactif Centralisé (docs/store.js)
 * Unifie l'état global partagé entre les modules (dossier actif, modèle,
 * effort, thème, onglet sidebar droite, état occupé, escalade stagnation).
 * ============================================================================ */
(function () {
  'use strict';

  /**
   * @typedef {Object} AthenaState
   * @property {string} folder
   * @property {string} model
   * @property {string} effort
   * @property {'dark'|'light'} theme
   * @property {boolean} busy
   * @property {boolean} sidebarRightOpen
   * @property {string} sidebarRightTab
   * @property {boolean} stagnationBoost
   */

  /** @param {string} key @param {string} fallback @returns {string} */
  function lireLS(key, fallback) {
    if (typeof localStorage === 'undefined') return fallback;
    try {
      var v = localStorage.getItem(key);
      return v != null ? v : fallback;
    } catch (_) {
      return fallback;
    }
  }

  /** @returns {'dark'|'light'} */
  function lireThemeInitial() {
    if (typeof document !== 'undefined' && document.documentElement && document.documentElement.dataset.theme === 'light') {
      return 'light';
    }
    return 'dark';
  }

  /** @type {AthenaState} */
  var state = {
    folder: lireLS('athena_dossier_travail', ''),
    model: lireLS('chat-modele', 'auto'),
    effort: lireLS('athena_effort', 'medium'),
    theme: lireThemeInitial(),
    busy: false,
    sidebarRightOpen: false,
    sidebarRightTab: 'menu',
    stagnationBoost: false,
  };

  /** @type {Record<string, Array<(val: any, prev: any, key: string) => void>>} */
  var listeners = {};

  /**
   * @template {keyof AthenaState} K
   * @param {K} key
   * @returns {AthenaState[K]}
   */
  function get(key) {
    return state[key];
  }

  /**
   * @template {keyof AthenaState} K
   * @param {K} key
   * @param {AthenaState[K]} val
   */
  function set(key, val) {
    var prev = state[key];
    if (prev === val) return;
    state[key] = val;
    var list = (listeners[key] || []).concat(listeners['*'] || []);
    for (var i = 0; i < list.length; i++) {
      try { list[i](val, prev, key); } catch (_) {}
    }
    if (typeof window !== 'undefined' && typeof CustomEvent === 'function') {
      try {
        window.dispatchEvent(new CustomEvent('athena:store-changed', {
          detail: { key: key, value: val, prev: prev },
        }));
      } catch (_) {}
    }
  }

  /**
   * @param {Partial<AthenaState>} partial
   */
  function patch(partial) {
    if (!partial || typeof partial !== 'object') return;
    var keys = /** @type {Array<keyof AthenaState>} */ (Object.keys(partial));
    for (var i = 0; i < keys.length; i++) {
      var k = keys[i];
      if (k in state) {
        set(k, /** @type {any} */ (partial[k]));
      }
    }
  }

  /**
   * @param {keyof AthenaState | '*'} key
   * @param {(val: any, prev: any, key: string) => void} fn
   * @returns {() => void}
   */
  function subscribe(key, fn) {
    if (typeof fn !== 'function') return function () {};
    if (!listeners[key]) listeners[key] = [];
    listeners[key].push(fn);
    return function unsubscribe() {
      var arr = listeners[key];
      if (!arr) return;
      var idx = arr.indexOf(fn);
      if (idx >= 0) arr.splice(idx, 1);
    };
  }

  /** @returns {AthenaState} */
  function snapshot() {
    return Object.assign({}, state);
  }

  var api = {
    get: get,
    set: set,
    patch: patch,
    subscribe: subscribe,
    snapshot: snapshot,
  };

  if (typeof window !== 'undefined') {
    /** @type {any} */ (window).AthenaStore = api;
    window.addEventListener('athena:folder-changed', function (ev) {
      var d = ev && /** @type {any} */ (ev).detail != null ? String(/** @type {any} */ (ev).detail) : '';
      set('folder', d);
    });
  }
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})();
