// @ts-check
/* ============================================================================
 * Athéna — Store Réactif Centralisé + Machine à États Unique (docs/store.js)
 * 1. État partagé entre modules (dossier, modèle, effort, thème, sidebar, etc.).
 * 2. Machine à états unique `phase` ('idle' | 'working' | 'reasoning' | 'streaming' | 'tools')
 *    rendant structurellement impossibles les états contradictoires (ex. "working"
 *    pendant "reasoning", ou actions Copier/Régénérer visibles en cours de tour).
 * 3. Garde d'erreurs runtime global (`window.__athenaRuntimeErrors`).
 * ============================================================================ */
(function () {
  'use strict';

  /**
   * @typedef {'idle'|'working'|'reasoning'|'streaming'|'tools'} TurnPhase
   */

  /**
   * @typedef {Object} AthenaState
   * @property {string} folder
   * @property {string} model
   * @property {string} effort
   * @property {'dark'|'light'} theme
   * @property {boolean} busy
   * @property {TurnPhase} phase
   * @property {boolean} sidebarRightOpen
   * @property {string} sidebarRightTab
   * @property {string | null} activeHud
   * @property {number} runId
   * @property {boolean} stagnationBoost
   */

  var VALID_PHASES = { idle: true, working: true, reasoning: true, streaming: true, tools: true };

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
    model: lireLS('chat-modele', ''),
    effort: lireLS('athena_effort', 'medium'),
    theme: lireThemeInitial(),
    busy: false,
    phase: 'idle',
    sidebarRightOpen: false,
    sidebarRightTab: 'menu',
    activeHud: null,
    runId: 0,
    stagnationBoost: false,
  };

  /**
   * Incrémente et retourne un jeton unique de génération (`runId`) pour ignorer
   * toute promesse obsolète (anti-race condition / anti-flicker).
   * @returns {number}
   */
  function nextRunId() {
    var next = (Number(state.runId) || 0) + 1;
    set('runId', next);
    return next;
  }

  /**
   * @param {number} id
   * @returns {boolean}
   */
  function isCurrentRun(id) {
    return Number(id) === Number(state.runId);
  }

  /**
   * Centralise l'état du panneau popover ouvert (`null` = tous fermés).
   * @param {string | null} hudName
   */
  function setActiveHud(hudName) {
    set('activeHud', hudName || null);
  }

  /** @type {Record<string, Array<(val: any, prev: any, key: string) => void>>} */
  var listeners = {};

  /** @type {Array<{ ts: number, type: string, message: string }>} */
  var runtimeErrors = [];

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
   * Applique atomiquement la phase du tour sur le DOM (source de vérité unique).
   * @param {TurnPhase} nextPhase
   * @returns {TurnPhase}
   */
  function setPhase(nextPhase) {
    var p = /** @type {TurnPhase} */ (VALID_PHASES[nextPhase] ? nextPhase : 'idle');
    set('phase', p);
    set('busy', p !== 'idle');
    if (typeof document !== 'undefined' && document.body) {
      document.body.dataset.athenaPhase = p;
      document.body.classList.toggle('athena-gen-en-cours', p !== 'idle');
      document.body.classList.toggle('athena-reflexion-en-cours', p === 'reasoning');
    }
    if (typeof window !== 'undefined') {
      var w = /** @type {any} */ (window);
      if (w.AthenaWorking && typeof w.AthenaWorking.setActive === 'function') {
        w.AthenaWorking.setActive(p !== 'idle' && p !== 'reasoning');
      }
    }
    return p;
  }

  /** @returns {TurnPhase} */
  function getPhase() {
    return state.phase;
  }

  /**
   * @param {Partial<AthenaState>} partial
   */
  function patch(partial) {
    if (!partial || typeof partial !== 'object') return;
    var keys = /** @type {Array<keyof AthenaState>} */ (Object.keys(partial));
    for (var i = 0; i < keys.length; i++) {
      var k = keys[i];
      if (k === 'phase') {
        setPhase(/** @type {TurnPhase} */ (partial.phase));
      } else if (k in state) {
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

  /**
   * Exécute un callback UI de manière défensive sans jamais casser le flux principal.
   * @template T
   * @param {() => T} fn
   * @param {T} [fallback]
   * @returns {T | undefined}
   */
  function safe(fn, fallback) {
    try {
      return fn();
    } catch (e) {
      recordError('safe', String(e && /** @type {any} */ (e).message || e));
      return fallback;
    }
  }

  /**
   * @param {string} type
   * @param {string} message
   */
  function recordError(type, message) {
    runtimeErrors.push({ ts: Date.now(), type: type, message: String(message || '').slice(0, 300) });
    if (runtimeErrors.length > 50) runtimeErrors.shift();
  }

  /** @returns {AthenaState} */
  function snapshot() {
    return Object.assign({}, state);
  }

  var api = {
    get: get,
    set: set,
    setPhase: setPhase,
    getPhase: getPhase,
    setActiveHud: setActiveHud,
    nextRunId: nextRunId,
    isCurrentRun: isCurrentRun,
    patch: patch,
    subscribe: subscribe,
    safe: safe,
    snapshot: snapshot,
    getErrors: function () { return runtimeErrors.slice(); },
    clearErrors: function () { runtimeErrors.length = 0; },
  };

  if (typeof window !== 'undefined') {
    var wAny = /** @type {any} */ (window);
    wAny.AthenaStore = api;
    wAny.__athenaRuntimeErrors = runtimeErrors;
    window.addEventListener('athena:folder-changed', function (ev) {
      var d = ev && /** @type {any} */ (ev).detail != null ? String(/** @type {any} */ (ev).detail) : '';
      set('folder', d);
    });
    window.addEventListener('error', function (ev) {
      if (ev && ev.message) recordError('error', ev.message);
    });
    window.addEventListener('unhandledrejection', function (ev) {
      if (ev && ev.reason) recordError('rejection', String(ev.reason));
    });
  }
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})();
