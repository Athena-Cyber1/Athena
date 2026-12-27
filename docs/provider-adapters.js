// @ts-check
/**
 * Athéna — Adaptateurs de fournisseurs API, Prompt Caching, Lazy Tool Schemas & Retry-After
 * (docs/provider-adapters.js).
 * - Lazy Tool Schemas (`selectToolSchemas`) : réduit de 45–100 % le coût des schémas JSON selon la requête.
 * - Prompt Caching explicite : `prompt_cache_key` (OpenRouter/OpenAI) et blocs `cache_control: { type: 'ephemeral' }`
 *   pour les modèles Anthropic / Claude via OpenRouter, avec préfixe statique strictement invariant.
 * - Normalisation payload : suppression température, `parallel_tool_calls: true` si outils natifs actifs.
 * - Calcul de délai de retry respectant `Retry-After` (secondes ou date HTTP) + backoff exponentiel jitteré.
 */
(function () {
  'use strict';

  const CORE_TOOLS = new Set([
    'exec',
    'read_file',
    'grep',
    'list_dir',
    'write_file',
    'edit_file',
    'run_file',
    'update_plan',
  ]);

  const FS_EXTRA_RE = /\b(supprim|effac|delet|remov|renom|deplac|déplac|move|mv\b|annul|revert|rollback|patch|diff)\b/i;
  const SUBAGENT_RE = /\b(sous[- ]?agent|subagent|délègu|delegat|parall[eè]le|audit|explor|recherch|analys|multi[- ]?fichier|complet|architecture|refactor)\b/i;
  const PLAN_RE = /\b(plan|étapes|etapes|refactor|complet|projet|architecture|migration|impl[ée]mente|construis)\b/i;

  const READONLY_SUBAGENT_TOOLS = new Set(['read_file', 'grep', 'list_dir']);
  const FULL_SUBAGENT_TOOLS = new Set(['exec', 'read_file', 'grep', 'list_dir', 'write_file', 'edit_file', 'patch_file', 'run_file']);

  /**
   * Profil API par famille de modèle (Axe F) :
   * adapte max_tokens, parallel_tool_calls, prompt caching et exposition d'outils.
   * @param {any} entry
   * @param {string} providerKey
   * @returns {{ family: 'openai' | 'anthropic' | 'reasoning_open' | 'gemini' | 'fast_compact', maxTokens: number, parallelTools: boolean, leanTools: boolean, anthropicCache: boolean }}
   */
  function getModelProfile(entry, providerKey) {
    const id = String((entry && (entry.model || entry.id)) || '').toLowerCase();
    const pk = String(providerKey || (entry && entry.providerKey) || '').toLowerCase();
    if (pk === 'anthropic' || id.includes('anthropic/') || id.includes('claude')) {
      return { family: 'anthropic', maxTokens: 16384, parallelTools: true, leanTools: false, anthropicCache: true };
    }
    if (pk === 'openai' || /(?:^|\/)(gpt-4|gpt-5|o1|o3|o4)/.test(id)) {
      return { family: 'openai', maxTokens: 32768, parallelTools: true, leanTools: false, anthropicCache: false };
    }
    if (pk === 'gemini' || id.includes('gemini-')) {
      return { family: 'gemini', maxTokens: 32768, parallelTools: true, leanTools: false, anthropicCache: false };
    }
    if (/(nemotron|deepseek|qwen|kimi|glm-|qwq|thinking|reason|step-5|laguna)/.test(id)) {
      return { family: 'reasoning_open', maxTokens: 24576, parallelTools: true, leanTools: false, anthropicCache: false };
    }
    if (/(mini|flash|8b|7b|4b|3b|2b|nano|small|haiku|lightning)/i.test(id)) {
      return { family: 'fast_compact', maxTokens: 12288, parallelTools: true, leanTools: true, anthropicCache: false };
    }
    return { family: 'openai', maxTokens: 16384, parallelTools: true, leanTools: false, anthropicCache: false };
  }

  /**
   * Sélectionne uniquement les schémas d'outils réellement pertinents pour ce tour (Lazy Tool Schemas).
   * Ne mute jamais le tableau d'origine.
   * @param {Array<any>} allTools
   * @param {Array<{ role?: string, content?: any }>} messages
   * @param {{ toolsNeeded?: boolean, needBrowser?: boolean, fullSchema?: boolean, leanTools?: boolean, subagentToolsMode?: string | null }} [opts]
   * @returns {Array<any>}
   */
  function selectToolSchemas(allTools, messages, opts) {
    if (!Array.isArray(allTools) || !allTools.length) return [];
    const o = opts || {};
    if (o.toolsNeeded === false) return [];
    if (o.subagentToolsMode === 'readonly') {
      return allTools.filter((t) => t && t.function && READONLY_SUBAGENT_TOOLS.has(String(t.function.name || '')));
    }
    if (o.subagentToolsMode === 'full') {
      return allTools.filter((t) => t && t.function && FULL_SUBAGENT_TOOLS.has(String(t.function.name || '')));
    }
    if (o.fullSchema === true) return allTools.slice();

    const msgs = Array.isArray(messages) ? messages : [];
    const recentText = msgs
      .slice(-6)
      .map((m) => (m && typeof m.content === 'string' ? m.content : ''))
      .join('\n');

    const wantBrowser = Boolean(o.needBrowser) || /\bathena-browser\b|\bnavigateur\b|https?:\/\//i.test(recentText);
    const wantSubagent = !o.leanTools && (msgs.length >= 6 || SUBAGENT_RE.test(recentText) || /\bathena-subagent\b|\bspawn_subagent\b|\bcheck_subagent\b/i.test(recentText));
    const wantFsExtra = msgs.length >= 4 || FS_EXTRA_RE.test(recentText);
    const wantPlan = !o.leanTools && (msgs.length >= 4 || PLAN_RE.test(recentText));

    return allTools.filter((t) => {
      const name = t && t.function && t.function.name ? String(t.function.name) : '';
      if (!name) return false;
      if (CORE_TOOLS.has(name)) return true;
      if (name === 'browser') return wantBrowser;
      if (name === 'update_plan') return wantPlan;
      if (name === 'spawn_subagent' || name === 'check_subagent' || name === 'delegate_research') return wantSubagent;
      if (name === 'patch_file' || name === 'revert_file' || name === 'delete_file' || name === 'move_file') return wantFsExtra;
      return !o.leanTools;
    });
  }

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

    if (providerKey === 'openrouter' || providerKey === 'openai') {
      payload.prompt_cache_key = 'athena:' + String((entry && (entry.model || entry.id)) || 'inconnu');
    }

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
    const prof = getModelProfile(entry, providerKey);
    if (typeof payload.max_tokens !== 'number') {
      payload.max_tokens = prof.maxTokens;
    }
    if (Array.isArray(payload.tools) && payload.tools.length > 0 && prof.parallelTools) {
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
    const attente = typeof backoffFn === 'function' ? backoffFn(attempt, isSaturation) : Math.min(1000 * Math.pow(2, attempt), 10000);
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
    const jitter = Math.round(attente * Math.random() * 0.15);
    return Math.min(attente + jitter, 30000);
  }

  const api = {
    getModelProfile,
    selectToolSchemas,
    supportsAnthropicCacheControl,
    applyPromptCaching,
    normalizePayload,
    parseRetryAfterMs,
    computeRetryDelay,
  };

  if (typeof window !== 'undefined') /** @type {any} */ (window).AthenaProviderAdapters = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
