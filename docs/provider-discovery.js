// @ts-check
/* ============================================================================
 * Athéna — Découverte dynamique des modèles, contextes & efforts par clé API
 * (docs/provider-discovery.js)
 * Interroge en direct l'endpoint `/models` de chaque fournisseur disposant
 * d'une clé API (OpenRouter, OpenAI, Groq, DeepSeek, Mistral, Together,
 * Gemini, Z.AI, Cerebras, Nebius, xAI, NVIDIA) — zéro catalogue codé en dur.
 * ============================================================================ */
(function (root) {
  'use strict';

  const CACHE_KEY = 'athena_dyn_catalog_v1';
  const CACHE_TTL_MS = 15 * 60 * 1000;
  const MAX_MODELS_PER_PROVIDER = 160;

  const RE_NON_CHAT = /(?:^|[\/:_-])(embed|embedding|whisper|tts|speech|audio|transcribe|dall-e|imagen|flux|sdxl|stable-diffusion|midjourney|sora|veo|video|moderation|rerank|bge-|e5-|nemotron-parse|content-safety|llama-guard|shieldgemma|omni-moderation|realtime|computer-use|vision-preview-only|aqa|text-bison|chat-bison|code-gecko)/i;

  /**
   * @param {string} id
   * @param {any} raw
   * @returns {boolean}
   */
  function estModeleChat(id, raw) {
    const s = String(id || '').trim();
    if (!s || s.length > 140) return false;
    if (RE_NON_CHAT.test(s)) return false;
    if (raw && raw.architecture && typeof raw.architecture.modality === 'string') {
      const mod = raw.architecture.modality.toLowerCase();
      if (mod.indexOf('->text') < 0 && mod.indexOf('text') < 0) return false;
    }
    if (raw && Array.isArray(raw.supportedGenerationMethods)) {
      if (raw.supportedGenerationMethods.indexOf('generateContent') < 0) return false;
    }
    return true;
  }

  /**
   * @param {string} id
   * @param {any} raw
   * @param {string} pk
   * @returns {number}
   */
  function infererContexte(id, raw, pk) {
    if (raw && typeof raw === 'object') {
      const candidats = [
        raw.context_length,
        raw.top_provider && raw.top_provider.context_length,
        raw.max_context_length,
        raw.context_window,
        raw.inputTokenLimit,
        raw.max_input_tokens,
        raw.max_model_len,
      ];
      for (let i = 0; i < candidats.length; i++) {
        const n = Number(candidats[i]);
        if (Number.isFinite(n) && n >= 4096 && n <= 10000000) return Math.round(n);
      }
    }
    const low = String(id || '').toLowerCase();
    if (/gemini-2\.|gemini-3|gemini-1\.5|nemotron-3\.5-lightning|nemotron-3-ultra|gpt-4\.1|llama-4-scout/.test(low)) return 1048576;
    if (/qwen3|qwen4|nemotron-3\.5-super|nemotron-3-super|nemotron-3-nano|kimi-k2|kimi-k3|gemma-4|laguna|step-5|minimax-m3/.test(low)) return 262144;
    if (/claude-3\.5|claude-3\.7|claude-4|claude-sonnet|claude-opus|claude-haiku|o1|o3|o4|gpt-5/.test(low)) return 200000;
    if (/gpt-4o|deepseek|llama-3\.[123]|mistral|mixtral|glm-4|glm-5|grok-3|grok-4|command-/.test(low)) return 131072;
    if (pk === 'gemini') return 1048576;
    if (pk === 'nvidia') return 131072;
    return 131072;
  }

  /**
   * Déduit les niveaux d'effort réels supportés par le modèle (depuis les
   * métadonnées live `supported_parameters` quand elles existent, sinon par famille).
   * @param {string} id
   * @param {any} raw
   * @param {string} pk
   * @returns {{ efforts: string[] | null, effortDefaut: string | null }}
   */
  function infererEfforts(id, raw, pk) {
    const low = String(id || '').toLowerCase();
    const params = (raw && Array.isArray(raw.supported_parameters))
      ? raw.supported_parameters.map((x) => String(x).toLowerCase())
      : [];
    const hasReasoningParam = params.indexOf('reasoning') >= 0
      || params.indexOf('include_reasoning') >= 0
      || params.indexOf('reasoning_effort') >= 0;

    if (/kimi-k3|deepseek-v4/.test(low)) {
      return { efforts: ['low', 'high', 'max'], effortDefaut: 'high' };
    }
    if (/nemotron-3|nemotron-3\.5|space-bunny|gemma-4|apodex|laguna/.test(low)) {
      return { efforts: ['low', 'medium', 'high', 'xhigh', 'max'], effortDefaut: 'high' };
    }
    if (/(?:^|[\/:-])(o1|o3|o4|gpt-5|grok-3-mini|grok-4)/.test(low)) {
      return { efforts: ['low', 'medium', 'high'], effortDefaut: 'medium' };
    }
    if (/claude-(?:3\.7|4|sonnet-4|opus-4)|gemini-(?:2\.5|3)|deepseek-(?:r1|reasoner|v3\.2)|qwq|qwen3|qwen4|glm-(?:4\.5|5)|step-5|thinking|reason/.test(low)) {
      return {
        efforts: pk === 'openrouter' ? ['low', 'medium', 'high', 'xhigh', 'max'] : ['low', 'medium', 'high'],
        effortDefaut: 'medium',
      };
    }
    if (hasReasoningParam) {
      return { efforts: ['low', 'medium', 'high', 'xhigh', 'max'], effortDefaut: 'medium' };
    }
    return { efforts: null, effortDefaut: null };
  }

  /**
   * @param {string} id
   * @param {any} raw
   * @param {string} pk
   * @returns {boolean}
   */
  function infererFC(id, raw, pk) {
    const params = (raw && Array.isArray(raw.supported_parameters))
      ? raw.supported_parameters.map((x) => String(x).toLowerCase())
      : [];
    if (params.length > 0) {
      return params.indexOf('tools') >= 0 || params.indexOf('tool_choice') >= 0;
    }
    const low = String(id || '').toLowerCase();
    if (/vision-instruct|diffusiongemma|muse-glimmer|ising-calibration/.test(low)) return false;
    if (/claude|gpt-4|gpt-5|o1|o3|o4|gemini|deepseek|llama-3|llama-4|qwen|mistral|mixtral|glm-|kimi|nemotron|grok|command|minimax|laguna|step-|gemma-4/.test(low)) {
      return true;
    }
    return pk === 'openai' || pk === 'groq' || pk === 'mistral' || pk === 'deepseek' || pk === 'gemini' || pk === 'xai';
  }

  /**
   * @param {string} pk
   * @param {any} raw
   */
  function normaliserModeleProvider(pk, raw) {
    let modelId = String((raw && (raw.id || raw.name)) || '').trim();
    if (!modelId) return null;
    if (pk === 'gemini' && modelId.indexOf('models/') === 0) {
      modelId = modelId.slice('models/'.length);
    }
    if (!estModeleChat(modelId, raw)) return null;

    const ctx = infererContexte(modelId, raw, pk);
    const ef = infererEfforts(modelId, raw, pk);
    const fc = infererFC(modelId, raw, pk);

    let isFree = /:free$/i.test(modelId);
    if (!isFree && raw && raw.pricing && typeof raw.pricing === 'object') {
      const pp = parseFloat(String(raw.pricing.prompt ?? ''));
      const pc = parseFloat(String(raw.pricing.completion ?? ''));
      if (pp === 0 && pc === 0) isFree = true;
    }

    const baseName = (raw && typeof raw.name === 'string' && raw.name.trim() && raw.name !== modelId)
      ? raw.name.replace(/^[^:]+:\s*/, '').trim()
      : (modelId.split('/').pop() || modelId);
    const labelName = baseName + (isFree && !/free|gratuit/i.test(baseName) ? ' (free)' : '') + ' · ' + pk;

    return {
      provider: pk,
      model: modelId,
      name: labelName.length > 64 ? (labelName.slice(0, 61) + '…') : labelName,
      ctx: ctx,
      fc: fc,
      efforts: ef.efforts,
      effortDefaut: ef.effortDefaut,
      free: isFree,
      chat: true,
      live: true,
    };
  }

  /**
   * Classement ergonomique : modèles phares + code + raisonnement + gratuits en tête.
   * @param {any} m
   * @returns {number}
   */
  function scoreTriModele(m) {
    const id = String((m && m.model) || '').toLowerCase();
    let s = 0;
    if (m && m.free) s += 18;
    if (m && m.fc) s += 10;
    if (m && Array.isArray(m.efforts)) s += 8;
    if (/(claude-(?:sonnet|opus)-4|claude-3\.7|gpt-5|gpt-4\.1|gpt-4o|o3|o4-mini|gemini-2\.5|deepseek-(?:r1|v3|v4|chat)|qwen3|qwen4|llama-3\.3-70b|llama-4|kimi-k3|nemotron-3\.5|grok-3|grok-4|mistral-large|codestral)/.test(id)) {
      s += 40;
    }
    if (m && m.ctx >= 262144) s += 6;
    return s;
  }

  /**
   * @param {Record<string, any>} providers
   * @param {(pk: string) => string} keyFor
   * @param {(p: any) => string} baseFor
   * @returns {string}
   */
  function empreinteCles(providers, keyFor, baseFor) {
    const parts = [];
    const keys = Object.keys(providers || {}).sort();
    for (let i = 0; i < keys.length; i++) {
      const pk = keys[i];
      if (pk === 'tokenrouter' || pk === 'pollinations') continue;
      const p = providers[pk];
      const k = keyFor(pk) || '';
      const b = baseFor(p) || '';
      if (k || (p && p.viaProxy && b)) {
        parts.push(pk + ':' + (k ? k.slice(-6) : 'proxy') + ':' + b.slice(-16));
      }
    }
    return parts.join('|');
  }

  /**
   * @param {string} pk
   * @param {any} p
   * @param {string} key
   * @param {string} base
   * @param {typeof fetch} fetchFn
   * @returns {Promise<{ provider: string, models: any[], ok: boolean, err?: string }>}
   */
  async function interrogerProvider(pk, p, key, base, fetchFn) {
    const headers = { Accept: 'application/json' };
    if (key) headers['Authorization'] = 'Bearer ' + key;
    if (p && typeof p.extra === 'function') {
      try {
        const extra = p.extra();
        Object.keys(extra || {}).forEach((k) => { headers[k] = extra[k]; });
      } catch (_) {}
    }

    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => { try { ctrl.abort(); } catch (_) {} }, 8500) : null;
    const url = String(base || '').replace(/\/+$/, '') + '/models';

    try {
      const r = await fetchFn(url, {
        method: 'GET',
        headers,
        cache: 'no-store',
        signal: ctrl ? ctrl.signal : undefined,
      });
      if (!r || !r.ok) {
        return { provider: pk, models: [], ok: false, err: 'HTTP ' + (r ? r.status : '?') };
      }
      const data = await r.json().catch(() => null);
      const list = Array.isArray(data && data.data)
        ? data.data
        : (Array.isArray(data && data.models) ? data.models : (Array.isArray(data) ? data : []));
      const parsed = [];
      const vus = new Set();
      for (let i = 0; i < list.length; i++) {
        const item = normaliserModeleProvider(pk, list[i]);
        if (!item) continue;
        if (vus.has(item.model)) continue;
        vus.add(item.model);
        parsed.push(item);
      }
      parsed.sort((a, b) => (scoreTriModele(b) - scoreTriModele(a)) || a.model.localeCompare(b.model));
      return { provider: pk, models: parsed.slice(0, MAX_MODELS_PER_PROVIDER), ok: parsed.length > 0 };
    } catch (e) {
      return { provider: pk, models: [], ok: false, err: String(e && /** @type {any} */ (e).message || e).slice(0, 120) };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /**
   * Interroge tous les providers actifs (clé API ou proxy) et met en cache le résultat.
   * @param {{
   *   providers: Record<string, any>,
   *   keyFor: (pk: string) => string,
   *   baseFor: (p: any) => string,
   *   realFetch: typeof fetch,
   *   force?: boolean
   * }} opts
   */
  async function decouvrirTousModeles(opts) {
    const fp = empreinteCles(opts.providers, opts.keyFor, opts.baseFor);
    if (!opts.force && typeof localStorage !== 'undefined') {
      try {
        const raw = localStorage.getItem(CACHE_KEY);
        if (raw) {
          const cached = JSON.parse(raw);
          if (cached && cached.fp === fp && (Date.now() - cached.ts) < CACHE_TTL_MS && cached.byProvider) {
            return { ts: cached.ts, fp, byProvider: cached.byProvider, fromCache: true };
          }
        }
      } catch (_) {}
    }

    /** @type {Array<Promise<{ provider: string, models: any[], ok: boolean, err?: string }>>} */
    const jobs = [];
    const pks = Object.keys(opts.providers || {});
    for (let i = 0; i < pks.length; i++) {
      const pk = pks[i];
      if (pk === 'tokenrouter' || pk === 'pollinations') continue;
      const p = opts.providers[pk];
      const key = opts.keyFor(pk);
      const base = opts.baseFor(p);
      if (!base) continue;
      if (!key && !p.viaProxy) continue;
      jobs.push(interrogerProvider(pk, p, key, base, opts.realFetch));
    }

    /** @type {Record<string, any[]>} */
    const byProvider = {};
    if (jobs.length) {
      const settled = await Promise.allSettled(jobs);
      for (let j = 0; j < settled.length; j++) {
        const s = settled[j];
        if (s.status === 'fulfilled' && s.value && s.value.ok && s.value.models.length) {
          byProvider[s.value.provider] = s.value.models;
        }
      }
    }

    const ts = Date.now();
    if (typeof localStorage !== 'undefined') {
      try {
        localStorage.setItem(CACHE_KEY, JSON.stringify({ ts, fp, byProvider }));
      } catch (_) {}
    }
    return { ts, fp, byProvider, fromCache: false };
  }

  function viderCache() {
    try {
      if (typeof localStorage !== 'undefined') localStorage.removeItem(CACHE_KEY);
    } catch (_) {}
  }

  /**
   * Lecture synchrone du dernier cache persisté (pour un rendu instantané au démarrage).
   * @param {Record<string, any>} providers
   * @param {(pk: string) => string} keyFor
   * @param {(p: any) => string} baseFor
   * @returns {Record<string, any[]>}
   */
  function lireCacheSynchrone(providers, keyFor, baseFor) {
    try {
      if (typeof localStorage === 'undefined') return {};
      const raw = localStorage.getItem(CACHE_KEY);
      if (!raw) return {};
      const cached = JSON.parse(raw);
      const fp = empreinteCles(providers, keyFor, baseFor);
      if (cached && cached.fp === fp && cached.byProvider && typeof cached.byProvider === 'object') {
        return cached.byProvider;
      }
    } catch (_) {}
    return {};
  }

  const api = {
    CACHE_KEY,
    estModeleChat,
    infererContexte,
    infererEfforts,
    infererFC,
    normaliserModeleProvider,
    decouvrirTousModeles,
    lireCacheSynchrone,
    viderCache,
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.AthenaDiscovery = api;
})(typeof window !== 'undefined' ? window : globalThis);
