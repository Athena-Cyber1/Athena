// @ts-check
/**
 * Athéna — Adaptateurs de fournisseurs API, Prompt Caching & Retry-After (docs/provider-adapters.js).
 * - Prompt Caching explicite : `prompt_cache_key` (OpenRouter/OpenAI) et blocs `cache_control: { type: 'ephemeral' }`
 *   pour les modèles Anthropic / Claude via OpenRouter, avec séparation stricte préfixe statique / suffixe volatil.
 * - Normalisation payload : suppression température, `parallel_tool_calls: true` quand des outils natifs sont attachés.
 * - Calcul de délai de retry respectant `Retry-After` (secondes ou date HTTP) + backoff exponentiel avec jitter.
 */
(function () {
  'use strict';

  /**
   * Détermine si le modèle supporte les blocs structurés `cache_control: { type: 'ephemeral' }`.
   * @param {any} entry
   * @param {string} providerKey
   * @returns {boolean}
   */
  function supportsAnthropicCacheControl(entry, providerKey) {
    const model = String((entry && (entry.model || entry.id)) || '').toLowerCase();
    if (providerKey === 'anthropic') return true;
    if (providerKey === 'openrouter' && (model.includes('anthropic/') || model.includes('claude'))) {
      return true;
    }
    return false;
  }

  /**
   * Applique le Prompt Caching sur un payload prêt à être sérialisé (sans muter les messages d'origine).
   * @param {any} payload
   * @param {any} entry
   * @param {string} providerKey
   * @param {{ staticPrefix?: string, volatileSuffix?: string } | null} [promptParts]
   * @returns {any}
   */
  function applyPromptCaching(payload, entry, providerKey, promptParts) {
    if (!payload || typeof payload !== 'object') return payload;

    // 1. Clé de cache de prompt stable par modèle (OpenRouter / OpenAI compatible)
    if (providerKey === 'openrouter' || providerKey === 'openai') {
      payload.prompt_cache_key = 'athena:' + String((entry && (entry.model || entry.id)) || 'inconnu');
    }

    // 2. Blocs `cache_control: { type: 'ephemeral' }` sur le préfixe système statique (Anthropic / Claude)
    if (supportsAnthropicCacheControl(entry, providerKey)
        && Array.isArray(payload.messages)
        && payload.messages.length > 0
        && payload.messages[0]
        && payload.messages[0].role === 'system'
        && typeof payload.messages[0].content === 'string') {
      const staticPart = promptParts && promptParts.staticPrefix ? promptParts.staticPrefix : payload.messages[0].content;
      const volatilePart = promptParts && promptParts.volatileSuffix ? promptParts.volatileSuffix : '';
      /** @type {Array<any>} */
      const blocks = [{
        type: 'text',
        text: staticPart,
        cache_control: { type: 'ephemeral' },
      }];
      if (volatilePart) {
        blocks.push({ type: 'text', text: volatilePart });
      }
      payload.messages = [{ role: 'system', content: blocks }].concat(payload.messages.slice(1));
    }

    return payload;
  }

  /**
   * Normalise le payload API : jamais de température, `parallel_tool_calls: true` si outils natifs actifs.
   * @param {any} payload
   * @param {any} entry
   * @param {string} providerKey
   * @returns {any}
   */
  function normalizePayload(payload, entry, providerKey) {
    if (!payload || typeof payload !== 'object') return payload;
    delete payload.temperature;
    if (Array.isArray(payload.tools) && payload.tools.length > 0 && providerKey !== 'pollinations') {
      if (payload.parallel_tool_calls === undefined) {
        payload.parallel_tool_calls = true;
      }
    }
    return payload;
  }

  /**
   * Parse l'en-tête HTTP `Retry-After` (entier en secondes ou HTTP-date RFC 7231) → millisecondes.
   * @param {string | number | null | undefined} retryAfter
   * @returns {number | null}
   */
  function parseRetryAfterMs(retryAfter) {
    if (retryAfter == null || retryAfter === '') return null;
    const raw = String(retryAfter).trim();
    if (/^\d+$/.test(raw)) {
      const sec = parseInt(raw, 10);
      return Number.isFinite(sec) && sec > 0 ? sec * 1000 : null;
    }
    const ts = Date.parse(raw);
    if (Number.isFinite(ts)) {
      const delta = ts - Date.now();
      return delta > 0 ? delta : null;
    }
    return null;
  }

  /**
   * Calcule le délai avant retry (en ms) ou retourne `null` s'il faut cascader immédiatement (fail-fast).
   * @param {any} err
   * @param {number} attempt
   * @param {boolean} isSaturation
   * @param {(n: number, sat: boolean) => number} backoffFn
   * @returns {number | null}
   */
  function computeRetryDelay(err, attempt, isSaturation, backoffFn) {
    let attente = typeof backoffFn === 'function' ? backoffFn(attempt, isSaturation) : Math.min(1000 * Math.pow(2, attempt), 10000);
    if (err && err.resetAt) {
      const reste = Number(err.resetAt) - Date.now();
      if (reste > 0 && reste < 8000) return Math.min(reste + 250, 8000);
      if (reste >= 8000) {
        return isSaturation ? Math.min(reste + 250, 30000) : null;
      }
    } else if (err && err.retryAfter) {
      const raMs = parseRetryAfterMs(err.retryAfter);
      if (raMs !== null) {
        return raMs <= 30000 ? Math.min(raMs + 250, 30000) : null;
      }
    }
    // Léger jitter (+0..15 %) pour éviter les pics synchronisés
    const jitter = Math.round(attente * Math.random() * 0.15);
    return Math.min(attente + jitter, 30000);
  }

  const api = {
    supportsAnthropicCacheControl,
    applyPromptCaching,
    normalizePayload,
    parseRetryAfterMs,
    computeRetryDelay,
  };

  if (typeof window !== 'undefined') /** @type {any} */ (window).AthenaProviderAdapters = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
