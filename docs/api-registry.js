// @ts-check
/* ============================================================================
 * Athéna — Registre Providers, Santé, Pauses & Traces (docs/api-registry.js)
 * Extrait de docs/api-shim.js : source unique typée pour les providers, clés,
 * scores de session, pauses persistées (dures & souples) et traces API.
 * ============================================================================ */
(function (root) {
  'use strict';

  const CLE_PAUSES = 'athena_pauses_providers';
  const CLE_TRACES = 'athena_traces';
  const PAUSE_PLAFOND_MS = 6 * 3600 * 1000;
  const LIMITE_DEFAUT = 262144;

  const OR_TRIO = [
    'google/gemma-4-31b-it:free',
    'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free',
  ];
  const OR_EXTRA = [
    'nvidia/nemotron-3-ultra-550b-a55b:free',
  ];
  const OR_FREE = OR_TRIO.concat(OR_EXTRA, [
    'google/gemma-4-26b-a4b-it:free',
    'nvidia/nemotron-3-super-120b-a12b:free',
    'nvidia/nemotron-3.5-lightning:free',
    'poolside/laguna-s-2.1:free',
    'poolside/laguna-xs-2.1:free',
    'cohere/north-mini-code:free',
    'inclusionai/ling-3.0-flash-sante:free',
    'inclusionai/ling-3.0-flash-fin:free',
    'dots-studio/dots-3-note-preview:free',
    'liquid/lfm-2.5-2.6b:free',
    'openrouter/free',
  ]);

  const LIMITES_CONTEXTE = {
    'openai:gpt-4o-mini': 128000,
    'deepseek:deepseek-chat': 131072,
    'mistral:mistral-small-latest': 131072,
    'groq:llama-3.3-70b-versatile': 131072,
    'groq:llama-3.1-8b-instant': 131072,
    'together:meta-llama/Llama-3.3-70B-Instruct-Turbo': 131072,
    'gemini:gemini-2.0-flash': 1048576,
    'zai:glm-4.5-air': 131072,
    'cerebras:llama-3.3-70b': 131072,
    'nebius:meta-llama/Llama-3.3-70B-Instruct': 131072,
    'xai:grok-3-mini': 131072,
  };

  const LIMITES_OR = {
    'google/gemma-4-31b-it:free': 262144,
    'google/gemma-4-26b-a4b-it:free': 262144,
    'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free': 262144,
    'nvidia/nemotron-3-ultra-550b-a55b:free': 1048576,
    'nvidia/nemotron-3-super-120b-a12b:free': 262144,
    'nvidia/nemotron-3.5-lightning:free': 1048576,
    'poolside/laguna-s-2.1:free': 262144,
    'poolside/laguna-xs-2.1:free': 262144,
    'cohere/north-mini-code:free': 262144,
    'inclusionai/ling-3.0-flash-sante:free': 262144,
    'inclusionai/ling-3.0-flash-fin:free': 262144,
    'dots-studio/dots-3-note-preview:free': 524288,
    'liquid/lfm-2.5-2.6b:free': 65536,
    'stealth/space-bunny-alpha': 1048576,
    'openrouter/free': 32768,
  };

  /** @param {(entry: any, et?: any) => string} effortFn */
  function creerProviders(effortFn) {
    return {
      groq:        { base: 'https://api.groq.com/openai/v1', label: 'groq · clé API', sse: true },
      openrouter:  { base: 'https://openrouter.ai/api/v1', label: 'openrouter · clé API', sse: true, extra: function () { return { 'HTTP-Referer': typeof location !== 'undefined' ? location.origin : '', 'X-Title': 'Athéna' }; } },
      openai:      { base: 'https://api.openai.com/v1', label: 'openai · clé API', sse: true },
      deepseek:    { base: 'https://api.deepseek.com/v1', label: 'deepseek · clé API', sse: true },
      mistral:     { base: 'https://api.mistral.ai/v1', label: 'mistral · clé API', sse: true },
      together:    { base: 'https://api.together.xyz/v1', label: 'together · clé API', sse: true },
      gemini:      { base: 'https://generativelanguage.googleapis.com/v1beta/openai', label: 'gemini · clé API', sse: true },
      zai:         { base: 'https://open.bigmodel.cn/api/paas/v4', label: 'zhipu zai · clé API', sse: true },
      cerebras:    { base: 'https://api.cerebras.ai/v1', label: 'cerebras · clé API', sse: true },
      nebius:      { base: 'https://api.studio.nebius.ai/v1', label: 'nebius · clé API', sse: true },
      xai:         { base: 'https://api.x.ai/v1', label: 'xai · clé API', sse: true },
      tokenrouter: { baseKey: 'tokenrouter_proxy', label: 'tokenrouter · proxy CF', viaProxy: true },
      ollama:      { baseKey: 'ollama_url', defaultBase: 'http://127.0.0.1:11434/v1', label: 'ollama · PC local', sse: true, noKeyRequired: true, local: true },
      lmstudio:    { baseKey: 'lmstudio_url', defaultBase: 'http://127.0.0.1:1234/v1', label: 'lmstudio · PC local', sse: true, noKeyRequired: true, local: true },
      custom:      { baseKey: 'custom_url', label: 'open-weight · cloud/serveur', sse: true, noKeyRequired: true },
      nvidia:      {
        baseKey: 'nvidia_proxy',
        label: 'nvidia · proxy CF',
        viaProxy: true,
        sse: true,
        payload: function (entry) {
          return entry && entry.efforts
            ? { max_tokens: 24576, seed: 0, reasoning_effort: effortFn(entry) }
            : { max_tokens: 24576, seed: 0 };
        },
      },
    };
  }

  /** @param {(entry: any, et?: any) => string} effortFn */
  function creerModelsSeed(effortFn) {
    return [
      { provider: 'groq', model: 'llama-3.3-70b-versatile', name: 'llama-3.3-70b', fc: true, ctx: 131072 },
      { provider: 'openrouter', model: 'google/gemma-4-31b-it:free', name: 'gemma-4-31b (free)', fc: true, ctx: 262144, efforts: ['low', 'medium', 'high', 'xhigh', 'max'], effortDefaut: 'medium', payload: function (entry) { return { reasoning: { enabled: effortFn(entry) !== 'low' } }; } },
      { provider: 'openrouter', model: 'openrouter/free', name: 'free models router', fc: true, ctx: 32768 },
      { provider: 'openai', model: 'gpt-4o-mini', name: 'gpt-4o-mini', fc: true, ctx: 128000 },
      { provider: 'deepseek', model: 'deepseek-chat', name: 'deepseek-chat', fc: true, ctx: 131072 },
      { provider: 'mistral', model: 'mistral-small-latest', name: 'mistral-small', fc: true, ctx: 131072 },
      { provider: 'together', model: 'meta-llama/Llama-3.3-70B-Instruct-Turbo', name: 'llama-3.3-70b', fc: true, ctx: 131072 },
      { provider: 'gemini', model: 'gemini-2.0-flash', name: 'gemini-2.0-flash', fc: true, ctx: 1048576 },
      { provider: 'zai', model: 'glm-4.5-air', name: 'glm-4.5-air', fc: true, ctx: 131072 },
      { provider: 'cerebras', model: 'llama-3.3-70b', name: 'llama-3.3-70b', fc: true, ctx: 131072 },
      { provider: 'nebius', model: 'meta-llama/Llama-3.3-70B-Instruct', name: 'llama-3.3-70b', fc: true, ctx: 131072 },
      { provider: 'xai', model: 'grok-3-mini', name: 'grok-3-mini', fc: true, efforts: ['low', 'medium', 'high'], effortDefaut: 'medium', ctx: 131072 },
      { provider: 'nvidia', model: 'nvidia/nemotron-3.5-lightning-30b-a3b', name: 'nemotron-3.5-lightning-30b', fc: true, efforts: ['low', 'medium', 'high', 'xhigh', 'max'], effortDefaut: 'high', ctx: 1048576 },
      { provider: 'nvidia', model: 'nvidia/nemotron-3.5-super-vl-120b-a12b', name: 'nemotron-3.5-super-vl-120b', fc: true, efforts: ['low', 'medium', 'high', 'xhigh', 'max'], effortDefaut: 'high', ctx: 262144 },
      { provider: 'nvidia', model: 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning', name: 'nemotron-3-nano-omni-30b', fc: true, efforts: ['low', 'medium', 'high', 'xhigh', 'max'], effortDefaut: 'medium', ctx: 262144 },
      { provider: 'nvidia', model: 'qwen/qwen4-35b-a3b', name: 'qwen4-35b-a3b', fc: true, efforts: ['low', 'medium', 'high'], effortDefaut: 'medium', ctx: 262144 },
      { provider: 'nvidia', model: 'thinkingmachines/inkling-2-mini', name: 'inkling-2-mini', fc: true, ctx: 131072 },
    ];
  }

  /** @param {string} provider */
  function keyFor(provider) {
    /** @type {Record<string, any>} */
    let store = {};
    if (typeof localStorage !== 'undefined') {
      try { store = JSON.parse(localStorage.getItem('athena_api_keys') || '{}') || {}; } catch (_) { store = {}; }
    }
    const winKeys = (typeof window !== 'undefined' && /** @type {any} */ (window).ATHENA_KEYS) || {};
    const k = winKeys[provider] || store[provider] || '';
    return typeof k === 'string' ? k.trim() : '';
  }

  /** @param {any} p */
  function baseFor(p) {
    if (!p) return '';
    let url = '';
    if (p.base) url = p.base;
    else if (p.baseKey) url = keyFor(p.baseKey) || p.defaultBase || '';
    url = String(url || '').trim().replace(/\/+$/, '');
    if (!url) return '';
    if (p.local && !/\/v1$/i.test(url) && !/\/api$/i.test(url)) {
      url = url + '/v1';
    }
    return url;
  }

  /**
   * @param {string} texte
   * @param {Record<string, any>} providers
   */
  function purgerCles(texte, providers) {
    let t = String(texte || '');
    if (!t) return t;
    const keys = Object.keys(providers || {});
    for (let i = 0; i < keys.length; i++) {
      const k = keyFor(keys[i]);
      if (k && k.length > 8) t = t.split(k).join('[clé masquée]');
    }
    return t;
  }

  /**
   * @param {string} msg
   * @param {boolean} solo
   * @param {Record<string, any>} providers
   */
  function detailAffichable(msg, solo, providers) {
    let t = purgerCles(String(msg || 'erreur inconnue'), providers)
      .replace(/[{ }<>"']+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (t.length > 280) t = t.slice(0, 280) + '…';
    return (solo ? 'Échec du modèle : ' : 'Échec des modèles : ') + t;
  }

  /** @param {any} entry */
  function orModelsBody(entry) {
    const entryModel = entry && entry.model;
    if (OR_FREE.indexOf(entryModel) < 0) return null;
    if (entry && entry.strictChoisi) return [entryModel];
    if (OR_TRIO.indexOf(entryModel) >= 0) {
      const autres = OR_TRIO.filter((m) => m !== entryModel);
      return [entryModel].concat(autres);
    }
    if (entryModel === 'openrouter/free') return [entryModel];
    const pad = OR_TRIO.filter((m) => m !== entryModel).slice(0, 2);
    return [entryModel].concat(pad);
  }

  /**
   * Gestionnaire de santé/pauses persisté (distingue pauses dures et pauses souples).
   */
  function creerGestionnairePauses() {
    /** @type {Record<string, number>} */
    let pauses = {};
    /** @type {Record<string, number>} */
    let pausesSouples = {};
    /** @type {Record<string, number>} */
    const scores = {};
    let rotation = 0;

    try { if (typeof localStorage !== 'undefined') localStorage.removeItem('athena_scores_modeles'); } catch (_) {}

    function sauver() {
      if (typeof localStorage === 'undefined') return;
      try {
        const keys = Object.keys(pauses);
        if (keys.length) localStorage.setItem(CLE_PAUSES, JSON.stringify(pauses));
        else localStorage.removeItem(CLE_PAUSES);
      } catch (_) {}
    }

    function charger() {
      if (typeof localStorage === 'undefined') return;
      try {
        const brut = localStorage.getItem(CLE_PAUSES);
        if (!brut) return;
        const obj = JSON.parse(brut) || {};
        const maintenant = Date.now();
        let restant = 0;
        Object.keys(obj).forEach((pk) => {
          const fin = Number(obj[pk]);
          if (Number.isFinite(fin) && fin > maintenant && fin - maintenant <= PAUSE_PLAFOND_MS + 60000) {
            pauses[pk] = fin;
            restant++;
          }
        });
        if (!restant) localStorage.removeItem(CLE_PAUSES);
      } catch (_) {}
    }
    charger();

    /** @param {string} pk @param {number} [ms] */
    function marquerPause(pk, ms) {
      if (!pk) return;
      pauses[pk] = Date.now() + Math.min(ms || 180000, PAUSE_PLAFOND_MS);
      sauver();
    }

    /** @param {string} pk @param {number} [ms] */
    function marquerPauseSouple(pk, ms) {
      if (!pk) return;
      marquerPause(pk, ms);
      pausesSouples[pk] = pauses[pk];
    }

    /** @param {any} entry */
    function libererPauseSouples(entry) {
      if (!entry) return;
      [entry.providerKey || entry.provider, entry.id].forEach((ck) => {
        if (!ck) return;
        if (pausesSouples[ck] && pauses[ck] === pausesSouples[ck]) {
          delete pauses[ck];
          sauver();
        }
        delete pausesSouples[ck];
      });
    }

    /** @param {string} pk */
    function providerSain(pk) {
      if (!pk) return true;
      const fin = pauses[pk];
      if (!fin) return true;
      if (Date.now() >= fin) { delete pauses[pk]; sauver(); return true; }
      return false;
    }

    /** @param {string} id @param {boolean} ok */
    function noterModele(id, ok) {
      if (!id) return;
      const next = Math.max(-8, Math.min(8, (scores[id] || 0) + (ok ? 1 : -1)));
      scores[id] = next;
      const keys = Object.keys(scores);
      if (keys.length > 60) {
        keys.sort((a, b) => scores[a] - scores[b]).slice(0, keys.length - 60).forEach((k) => { delete scores[k]; });
      }
    }

    /** @param {string} id */
    function scoreModele(id) {
      return (id && scores[id]) || 0;
    }

    /** @param {Array<any>} liste */
    function tournerEgaux(liste) {
      if (!Array.isArray(liste) || liste.length < 2) return liste;
      /** @type {Array<any>} */
      let out = [];
      let i = 0;
      while (i < liste.length) {
        let j = i;
        const s = scoreModele(liste[i].id);
        while (j < liste.length && scoreModele(liste[j].id) === s) j++;
        let bloc = liste.slice(i, j);
        if (bloc.length > 1) {
          const r = rotation % bloc.length;
          bloc = bloc.slice(r).concat(bloc.slice(0, r));
        }
        out = out.concat(bloc);
        i = j;
      }
      rotation += 1;
      return out;
    }

    /** @param {string} [pk] */
    function reset(pk) {
      if (pk) {
        delete pauses[pk];
        delete pausesSouples[pk];
      } else {
        pauses = {};
        pausesSouples = {};
      }
      sauver();
      if (!pk && typeof localStorage !== 'undefined') {
        try { localStorage.removeItem(CLE_PAUSES); } catch (_) {}
      }
    }

    return {
      cle: CLE_PAUSES,
      get pauses() { return pauses; },
      providerSain,
      marquerPause,
      marquerPauseSouple,
      libererPauseSouples,
      noterModele,
      scoreModele,
      tournerEgaux,
      /** @param {string} pk */
      restantMs: (pk) => (pauses[pk] ? Math.max(0, pauses[pk] - Date.now()) : 0),
      etat: () => Object.assign({}, pauses),
      reset,
    };
  }

  /**
   * Ring buffer persisté de traces API (200 en RAM, 50 persistées).
   */
  function creerRingTraces() {
    /** @type {Array<any>} */
    let list = [];
    if (typeof localStorage !== 'undefined') {
      try {
        const brut = JSON.parse(localStorage.getItem(CLE_TRACES) || '[]');
        if (Array.isArray(brut)) list = brut.slice(-200);
      } catch (_) {}
    }

    /** @param {any} t @param {((ev: any) => void) | null} [emit] */
    function noter(t, emit) {
      try {
        list.push(t);
        if (list.length > 200) list.shift();
        if (typeof window !== 'undefined') /** @type {any} */ (window).__athenaTraces = list;
        if (typeof localStorage !== 'undefined') {
          try { localStorage.setItem(CLE_TRACES, JSON.stringify(list.slice(-50))); } catch (_) {}
        }
      } catch (_) {}
      if (typeof emit === 'function') {
        try { emit({ type: 'trace', trace: t }); } catch (_) {}
      }
    }

    return { list, noter };
  }

  const api = {
    CLE_PAUSES,
    CLE_TRACES,
    PAUSE_PLAFOND_MS,
    LIMITE_DEFAUT,
    OR_FREE,
    OR_TRIO,
    LIMITES_CONTEXTE,
    LIMITES_OR,
    creerProviders,
    creerModelsSeed,
    keyFor,
    baseFor,
    purgerCles,
    detailAffichable,
    orModelsBody,
    creerGestionnairePauses,
    creerRingTraces,
  };

  if (typeof window !== 'undefined') /** @type {any} */ (window).AthenaApiRegistry = api;
  if (typeof root !== 'undefined' && root && (typeof window === 'undefined' || root !== window)) /** @type {any} */ (root).AthenaApiRegistry = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
