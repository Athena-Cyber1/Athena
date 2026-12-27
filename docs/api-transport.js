// @ts-check
/* ============================================================================
 * Athéna — Transport HTTP, Backoff, Signaux & Erreurs (docs/api-transport.js)
 * Extrait de docs/api-shim.js : garde-fous de timeout, AbortController par
 * tentative, backoff exponentiel, détection de blocage amont / saturation et
 * classification d'erreurs HTTP (404 eviction, Retry-After, X-RateLimit-Reset).
 * ============================================================================ */
(function (root) {
  'use strict';

  /**
   * Backoff exponentiel 2 s × 2^n + jitter 25 % (cap 30 s) ; palier court en saturation.
   * @param {number} n
   * @param {boolean} [sat]
   */
  function delaiBackoff(n, sat) {
    const base = sat
      ? [500, 1500, 3000, 6000, 10000][Math.min(Math.max(n, 0), 4)]
      : Math.min(2000 * Math.pow(2, Math.max(n, 0)), 30000);
    return Math.round(base + base * 0.25 * Math.random());
  }

  /**
   * Promesse bornée avec réarmement sur activité (streaming).
   * @template T
   * @param {Promise<T>} promise
   * @param {number} ms
   * @param {(() => void) | null} [onTimeout]
   * @param {{ touch?: ((d?: number) => void) | null } | null} [etatActivite]
   * @returns {Promise<T>}
   */
  function appelBorne(promise, ms, onTimeout, etatActivite) {
    return new Promise((resolve, reject) => {
      let fini = false;
      /** @type {any} */
      let t = null;
      /** @param {number} [delai] */
      function rearm(delai) {
        if (fini) return;
        if (t) clearTimeout(t);
        t = setTimeout(() => {
          if (fini) return;
          fini = true;
          if (onTimeout) { try { onTimeout(); } catch (_) {} }
          reject(new Error('timeout ' + (delai || ms) + ' ms'));
        }, delai || ms);
      }
      if (etatActivite && typeof etatActivite === 'object') {
        etatActivite.touch = (d) => rearm(d || ms);
      }
      rearm(ms);
      promise.then((v) => {
        if (fini) return;
        fini = true;
        if (t) clearTimeout(t);
        resolve(v);
      }, (e) => {
        if (fini) return;
        fini = true;
        if (t) clearTimeout(t);
        reject(e);
      });
    });
  }

  /**
   * AbortController par tentative chaîné au signal client.
   * @param {AbortSignal | null | undefined} prioritaire
   */
  function signalEssai(prioritaire) {
    if (typeof AbortController === 'undefined') return { signal: prioritaire || undefined, ctrl: null };
    const ctrl = new AbortController();
    if (prioritaire) {
      if (prioritaire.aborted) { try { ctrl.abort(); } catch (_) {} }
      else {
        try {
          prioritaire.addEventListener('abort', () => { try { ctrl.abort(); } catch (_) {} }, { once: true });
        } catch (_) {}
      }
    }
    return { signal: ctrl.signal, ctrl };
  }

  /** @param {{ ctrl?: AbortController | null } | null | undefined} essai */
  function abandonner(essai) {
    return essai && essai.ctrl ? () => { try { essai.ctrl && essai.ctrl.abort(); } catch (_) {} } : null;
  }

  /** @param {any} err */
  function bloquageAmont(err) {
    const st = err && err.status;
    if (st === 402 || st === 403 || st === 429) return true;
    const m = String((err && err.message) || '');
    return /Turnstile|Missing token|insufficient_credit|Payment Required|forbidden|free-models-per-min/i.test(m);
  }

  /** @param {any} err */
  function saturation(err) {
    if (!err) return false;
    if (err.quotidien) return false;
    const ls = String(err.limitSource || '');
    if (ls.indexOf('daily') >= 0) return false;
    if (ls.indexOf('per_minute') >= 0 || ls.indexOf('free-models-per-min') >= 0) return false;
    const msg = String(err.message || err.erreur || '');
    if (/free-models-per-min/i.test(msg)) return false;
    return /ResourceExhausted|Worker local|free_tier|free-models-per-min|no available|Provider returned an empty response|empty response/i.test(ls + ' ' + msg);
  }

  /**
   * Construit et classifie une erreur HTTP provider, évince les 404 et pose la pause appropriée.
   * @param {any} entry
   * @param {{ status: number }} r
   * @param {string} t
   * @param {{ marquerPause: (pk: string, ms?: number) => void, marquerPauseSouple: (pk: string, ms?: number) => void }} pauseApi
   */
  function construireErreurHttp(entry, r, t, pauseApi) {
    /** @type {any} */
    let d = null;
    try { d = JSON.parse(t); } catch (_) { d = null; }
    const m = (d && d.error && d.error.message) || String(t || '').slice(0, 180) || ('HTTP ' + r.status);
    /** @type {any} */
    const err = new Error(entry.provider + ' ' + r.status + ' : ' + m);
    err.status = r.status;
    if (r.status === 404 && entry && entry.providerKey && entry.model
        && typeof window !== 'undefined' && /** @type {any} */ (window).AthenaDiscovery
        && typeof /** @type {any} */ (window).AthenaDiscovery.marquerModeleIndisponible === 'function') {
      try { /** @type {any} */ (window).AthenaDiscovery.marquerModeleIndisponible(entry.providerKey, entry.model); } catch (_) {}
    }
    if (/context|token|tokens|too long|exceeds|maximum.*length|reduce/i.test(String(m))) {
      err.contexteTropLong = true;
    }
    const md = d && d.error && d.error.metadata ? d.error.metadata : null;
    if (md) {
      err.retryAfter = md.retry_after_seconds || (md.headers && md.headers['Retry-After']) || null;
      err.limitSource = md.limit_source || null;
      if (md.headers && md.headers['X-RateLimit-Reset']) {
        let rst = parseInt(md.headers['X-RateLimit-Reset'], 10) || null;
        if (rst && rst < 1e11) rst *= 1000;
        err.resetAt = rst || null;
      }
    }
    const msgErr = String(m);
    if ((md && String(md.limit_source || '').indexOf('daily') >= 0) || /per[- ]day|per day/i.test(msgErr)) {
      err.quotidien = true;
    }
    if (bloquageAmont(err)) {
      err.bloquageAmont = true;
      let pauseMs = 180000;
      if (err.quotidien && err.resetAt && err.resetAt > Date.now()) {
        pauseMs = Math.min(err.resetAt - Date.now() + 60000, 6 * 3600000);
      }
      const pool = err.limitSource === 'upstream_provider_shared_pool';
      const parMinute = err.limitSource === 'openrouter_free_tier_per_minute' || /per[-_ ]?min/i.test(msgErr);
      if (pool || parMinute) pauseMs = 30000;
      const souple = pool || parMinute;
      if (souple) {
        pauseApi.marquerPauseSouple(entry.providerKey || entry.provider, pauseMs);
        pauseApi.marquerPauseSouple(entry.id, pauseMs);
      } else {
        pauseApi.marquerPause(entry.providerKey || entry.provider, pauseMs);
        pauseApi.marquerPause(entry.id, pauseMs);
      }
    } else if (r.status >= 500) {
      pauseApi.marquerPauseSouple(entry.id, 180000);
    }
    return err;
  }

  const api = {
    delaiBackoff,
    appelBorne,
    signalEssai,
    abandonner,
    bloquageAmont,
    saturation,
    construireErreurHttp,
  };

  if (typeof window !== 'undefined') /** @type {any} */ (window).AthenaApiTransport = api;
  if (typeof root !== 'undefined' && root && (typeof window === 'undefined' || root !== window)) /** @type {any} */ (root).AthenaApiTransport = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
