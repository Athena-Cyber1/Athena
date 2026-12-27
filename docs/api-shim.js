/* ============================================================================
 * Athéna — api-shim.js (Routeur & Orchestrateur HTTP modulaire)
 * Délègue le registre/santé/traces à AthenaApiRegistry (docs/api-registry.js),
 * les prompts/langue/CoT à AthenaApiPrompts (docs/api-prompts.js),
 * la compaction/budget à AthenaApiCompaction (docs/api-compaction.js),
 * le transport/backoff/erreurs à AthenaApiTransport (docs/api-transport.js),
 * et le contrat Function Calling à AthenaApiTools (docs/api-tools.js).
 * ============================================================================ */
(function () {
  'use strict';

  var realFetch = window.fetch.bind(window);
  var REG = window.AthenaApiRegistry;
  var PRM = window.AthenaApiPrompts;
  var CMP = window.AthenaApiCompaction;
  var TRP = window.AthenaApiTransport;
  var _atTools = window.AthenaApiTools || null;

  var etatDefaut = { effort: null, effortBaisse: false, cleTour: '', posts: 0 };
  function nouvelEtat() {
    return { effort: null, effortBaisse: false, cleTour: '', posts: 0 };
  }

  /* ---- Traces & Santé/Pauses (délégués à AthenaApiRegistry) ---- */
  var ringTraces = REG.creerRingTraces();
  window.__athenaTraces = ringTraces.list;

  var gestionPauses = REG.creerGestionnairePauses();
  var marquerPause = gestionPauses.marquerPause;
  var marquerPauseSouple = gestionPauses.marquerPauseSouple;
  var libererPauseSouples = gestionPauses.libererPauseSouples;
  var providerSain = gestionPauses.providerSain;
  var noterModele = gestionPauses.noterModele;
  var scoreModele = gestionPauses.scoreModele;
  var tournerEgaux = gestionPauses.tournerEgaux;

  window.__athenaPauses = {
    cle: gestionPauses.cle,
    etat: gestionPauses.etat,
    restantMs: gestionPauses.restantMs,
    reset: gestionPauses.reset,
  };

  /* ---- Effort adaptatif par modèle ---- */
  var EFFORTS_HUD = ['low', 'medium', 'high', 'xhigh', 'max'];
  function effortNvidia(entry, et) {
    var v = '';
    var etat = et || etatDefaut;
    if (etat.effort && EFFORTS_HUD.indexOf(etat.effort) >= 0) v = etat.effort;
    if (!v) {
      try { v = String(localStorage.getItem('athena_effort') || ''); } catch (e) { v = ''; }
    }
    if (EFFORTS_HUD.indexOf(v) < 0) v = 'medium';
    if (etat.effortBaisse) v = 'low';
    var admis = (entry && entry.efforts) || EFFORTS_HUD;
    if (!etat.effortBaisse && etat.effortBoost && window.AthenaHarness && typeof window.AthenaHarness.escaladerEffort === 'function') {
      v = window.AthenaHarness.escaladerEffort(v, admis);
    }
    if (admis.indexOf(v) >= 0) return v;
    var i = EFFORTS_HUD.indexOf(v);
    var j = i;
    while (j > 0 && admis.indexOf(EFFORTS_HUD[j - 1]) < 0) j -= 1;
    if (admis.indexOf(EFFORTS_HUD[j]) >= 0) return EFFORTS_HUD[j];
    j = i;
    while (j < EFFORTS_HUD.length - 1 && admis.indexOf(EFFORTS_HUD[j + 1]) < 0) j += 1;
    return admis.indexOf(EFFORTS_HUD[j]) >= 0 ? EFFORTS_HUD[j] : admis[0];
  }

  /* ---- Registres & Helpers délégués ---- */
  var PROVIDERS = REG.creerProviders(effortNvidia);
  var MODELS = REG.creerModelsSeed(effortNvidia);
  var OR_FREE = REG.OR_FREE;
  var LIMITE_DEFAUT = REG.LIMITE_DEFAUT;
  var keyFor = REG.keyFor;
  var baseFor = REG.baseFor;
  var orModelsBody = REG.orModelsBody;
  function detailAffichable(msg, solo) { return REG.detailAffichable(msg, solo, PROVIDERS); }

  var delaiBackoff = TRP.delaiBackoff;
  var appelBorne = TRP.appelBorne;
  var signalEssai = TRP.signalEssai;
  var abandonner = TRP.abandonner;
  var saturation = TRP.saturation;

  var nettoyageCot = PRM.nettoyageCot;
  var besoinNavigateur = PRM.besoinNavigateur;
  var consigneFin = PRM.consigneFin;
  var avecPlan = PRM.avecPlan;
  var langueDemande = PRM.langueDemande;

  var jetonsEstimes = CMP.jetonsEstimes;
  function limiteModele(entry) { return CMP.limiteModele(entry, REG); }
  function petitPourResume(cat) { return CMP.petitPourResume(cat, providerSain); }

  /* Expositions observabilité / tests */
  try { window.__athenaCot = nettoyageCot; } catch (_) {}
  try { window.__athenaBackoff = delaiBackoff; } catch (_) {}
  try { window.__athenaConstruireChaine = construireChaine; } catch (_) {}
  try { window.__athenaOrModelsBody = orModelsBody; } catch (_) {}
  try { window.__athenaPetitPourResume = petitPourResume; } catch (_) {}
  try { window.__athenaPlanConsigne = avecPlan; } catch (_) {}

  function tracerEssai(entry, pk, ms, erreur) {
    var c = entry._corps || {};
    var u = entry._usage || null;
    var msgs = c.messages || [];
    var charsMsgs = null;
    try { charsMsgs = JSON.stringify(msgs).length; } catch (_) {}
    return {
      t: Date.now(),
      provider: pk,
      id: entry.id || null,
      servi: entry._modeleReel || c.model || (Array.isArray(c.models) ? c.models.join(' > ') : null) || '?',
      fin: entry._fin || null,
      usage: u ? {
        prompt: u.prompt_tokens || 0,
        complet: u.completion_tokens || 0,
        raison: (u.completion_tokens_details && u.completion_tokens_details.reasoning_tokens) || 0,
      } : null,
      payload: {
        model: c.model || c.models || null,
        max_tokens: typeof c.max_tokens === 'number' ? c.max_tokens : null,
        temperature: typeof c.temperature === 'number' ? c.temperature : null,
        reasoning: c.reasoning || null,
        stream_options: c.stream_options || null,
        messages: msgs.length,
        chars: charsMsgs,
      },
      ms: ms,
      statut: entry._statut || null,
      essais: entry._essais || null,
      ttfb: typeof entry._ttfb === 'number' ? entry._ttfb : null,
      rang: typeof entry._rang === 'number' ? entry._rang : null,
      borne: entry._borne || null,
      limiteSource: entry._limitSource || null,
      postsTour: POSTS_MAX_TOUR - postsRestants(),
      erreur: erreur || null,
    };
  }
  function noterTrace(t, emit) { ringTraces.noter(t, emit); }

  function json(obj, status) {
    return new Response(JSON.stringify(obj), {
      status: status || 200,
      headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
    });
  }
  function ndjson(events, status) {
    var txt = events.map(function (e) { return JSON.stringify(e); }).join('\n') + '\n';
    return new Response(txt, {
      status: status || 200,
      headers: { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store' },
    });
  }

  /* ---- Découverte dynamique live (/models) pour TOUS les fournisseurs ---- */
  var DYN = { ts: 0, byProvider: {}, err: '' };
  try {
    if (window.AthenaDiscovery && typeof window.AthenaDiscovery.lireCacheSynchrone === 'function') {
      DYN.byProvider = window.AthenaDiscovery.lireCacheSynchrone(PROVIDERS, keyFor, baseFor) || {};
    }
  } catch (_) {}

  async function refreshDyn(force) {
    try {
      if (window.AthenaDiscovery && typeof window.AthenaDiscovery.decouvrirTousModeles === 'function') {
        var res = await window.AthenaDiscovery.decouvrirTousModeles({
          providers: PROVIDERS,
          keyFor: keyFor,
          baseFor: baseFor,
          realFetch: realFetch,
          force: Boolean(force),
        });
        DYN = { ts: (res && res.ts) || Date.now(), byProvider: (res && res.byProvider) || {}, err: '' };
        return;
      }
    } catch (eDyn) {
      DYN.err = String((eDyn && eDyn.message) || eDyn);
    }
    DYN.ts = Date.now();
  }

  function catalogue() {
    var byProv = DYN.byProvider || {};
    var liste = [];
    Object.keys(byProv).forEach(function (pk) {
      if (pk === 'tokenrouter') return;
      var arr = byProv[pk];
      if (Array.isArray(arr) && arr.length) {
        for (var i = 0; i < arr.length; i++) liste.push(arr[i]);
      }
    });
    for (var j = 0; j < MODELS.length; j++) {
      var sm = MODELS[j];
      if (!sm || sm.provider === 'tokenrouter') continue;
      if (Array.isArray(byProv[sm.provider]) && byProv[sm.provider].length > 0) continue;
      liste.push(sm);
    }
    var pausesActives = gestionPauses.pauses;
    return liste.map(function (m) {
      var p = PROVIDERS[m.provider];
      var id = m.provider + ':' + m.model;
      var aCle = !!(p && keyFor(m.provider));
      var aBase = !!(p && baseFor(p));
      var up = !!(p && (p.free || (aBase && (aCle || p.viaProxy || p.noKeyRequired))));
      var enPause = false;
      if (up && m.mort) up = false;
      if (up && !providerSain(m.provider)) { up = false; enPause = true; }
      if (up && !providerSain(id)) { up = false; enPause = true; }
      var label = p ? p.label : m.provider;
      if (m.free && m.provider === 'openrouter' && up) label = 'openrouter · gratuit';
      else if (m.provider === 'nvidia' && aCle && up) label = 'nvidia · clé API';
      if (m.mort) {
        label = m.provider + ' · indisponible';
      } else if (!up && enPause) {
        var finPause = Math.max(pausesActives[m.provider] || 0, pausesActives[id] || 0);
        var reste = finPause > Date.now() ? Math.ceil((finPause - Date.now()) / 60000) : 0;
        label = m.provider + ' · en pause' + (reste ? ' (~' + reste + ' min)' : '');
      } else if (!up && p && !p.free) {
        label = m.provider + ' · ' + ((!aCle && !p.viaProxy) ? 'clé manquante' : 'proxy non déployé');
      } else if (!up) {
        label = m.provider + ' · indisponible';
      }
      var entryObj = {
        id: id,
        name: m.name,
        model: m.model,
        provider: label,
        providerKey: m.provider,
        active: false,
        local: Boolean(m.local || (p && p.local)),
        up: up,
        pause: enPause,
        payload: m.payload || null,
        efforts: m.efforts || null,
        effortDefaut: m.effortDefaut || null,
        ctx: m.ctx || null,
        chat: m.chat !== false,
        fc: Boolean(m.fc),
        free: Boolean(m.free),
        live: Boolean(m.live),
      };
      entryObj.contextWindow = limiteModele(entryObj);
      return entryObj;
    });
  }

  /* ---- Contrat Outils Natifs (délégué à AthenaApiTools) ---- */
  var OUTILS_SCHEMA = (_atTools && Array.isArray(_atTools.OUTILS_SCHEMA)) ? _atTools.OUTILS_SCHEMA : [];
  var outilsIgnores = {};
  var effortsIgnores = {};
  var EST_WIN_HOTE = typeof navigator !== 'undefined' && /Win/i.test(navigator.userAgent || navigator.platform || '');

  function ajouterOutilsNatives(entry, c, opts) {
    if (entry && entry.fc && !entry._toolsIgnore && !outilsIgnores[entry.id] && c && !c.tools) {
      var listeOutils = OUTILS_SCHEMA;
      if (window.AthenaProviderAdapters && typeof window.AthenaProviderAdapters.selectToolSchemas === 'function') {
        var profF = typeof window.AthenaProviderAdapters.getModelProfile === 'function'
          ? window.AthenaProviderAdapters.getModelProfile(entry, entry.providerKey || '')
          : null;
        var mergedOpts = Object.assign({}, opts || {}, profF && profF.leanTools ? { leanTools: true } : {});
        listeOutils = window.AthenaProviderAdapters.selectToolSchemas(OUTILS_SCHEMA, c.messages || [], mergedOpts);
      }
      if (listeOutils && listeOutils.length) {
        c.tools = listeOutils;
        c.tool_choice = 'auto';
      }
    }
    return c;
  }
  function accumulerToolCalls(appels, delta) { return _atTools ? _atTools.accumulerToolCalls(appels, delta) : appels; }
  function formaterToolCallsNatifs(appels) { return _atTools ? _atTools.formaterToolCallsNatifs(appels) : []; }
  function toolCallsVersBlocs(appels) { return _atTools ? _atTools.toolCallsVersBlocs(appels) : ''; }

  window.__athenaOutils = {
    schema: OUTILS_SCHEMA,
    ajouter: ajouterOutilsNatives,
    accumuler: accumulerToolCalls,
    versBlocs: toolCallsVersBlocs,
  };

  /* ---- Relais Agent Local (:3020) — mode Pages statique ---- */
  var LOCAL_AGENT = (typeof window.ATHENA_LOCAL_AGENT === 'string' && window.ATHENA_LOCAL_AGENT.trim()
    ? window.ATHENA_LOCAL_AGENT.trim().replace(/\/+$/, '')
    : 'http://127.0.0.1:3020');
  var MSG_AGENT_ABSENT = 'Agent local injoignable ou Local Network bloqué — démarrez node mini-services/local-agent/index.js, puis autorisez le site (⋮ → Local Network → Allow).';

  function jetonAgent() {
    var t = (typeof window.ATHENA_AGENT_TOKEN === 'string' && window.ATHENA_AGENT_TOKEN) || keyFor('agent') || '';
    return String(t).trim();
  }
  function entetesAgent(base) {
    var h = Object.assign({}, base || { 'Content-Type': 'application/json' });
    var j = jetonAgent();
    if (j && !h['x-athena-token']) h['x-athena-token'] = j;
    return h;
  }
  function initAgent(init) {
    var o = Object.assign({}, init || {});
    var j = jetonAgent();
    if (j) {
      o.headers = Object.assign({}, o.headers || {});
      if (!o.headers['x-athena-token']) o.headers['x-athena-token'] = j;
    }
    return o;
  }

  async function fetchLoopback(route, reqInit, timeoutMs) {
    var r;
    try {
      var rq = new Request(LOCAL_AGENT + route, reqInit);
      if ('targetAddressSpace' in rq) rq.targetAddressSpace = 'loopback';
      r = timeoutMs ? await appelBorne(realFetch(rq), timeoutMs) : await realFetch(rq);
    } catch (eReq) {
      if (eReq && eReq.name === 'AbortError') throw eReq;
      r = timeoutMs ? await appelBorne(realFetch(LOCAL_AGENT + route, reqInit), timeoutMs) : await realFetch(LOCAL_AGENT + route, reqInit);
    }
    return r;
  }

  async function relaisAgentJson(route, method, bodyObjOrStr, signal, timeoutMs) {
    try {
      var reqInit = { method: method || 'GET', signal: signal || undefined, headers: entetesAgent({}) };
      if (bodyObjOrStr != null) {
        reqInit.headers = entetesAgent({ 'Content-Type': 'application/json' });
        reqInit.body = typeof bodyObjOrStr === 'string' ? bodyObjOrStr : JSON.stringify(bodyObjOrStr);
      }
      var r = await fetchLoopback(route, reqInit, timeoutMs || 25000);
      var t = await r.text();
      var d = null;
      try { d = JSON.parse(t); } catch (_) { d = null; }
      if (!d) return json({ erreur: 'agent local : réponse illisible' }, 502);
      return json(d, r.status || 200);
    } catch (e) {
      if (e && e.name === 'AbortError') throw e;
      return json({ erreur: MSG_AGENT_ABSENT, detail: String((e && e.message) || e).slice(0, 160) }, 503);
    }
  }

  async function gererExec(bodyStr, signal) {
    var body = {};
    try { body = JSON.parse(bodyStr || '{}'); } catch (_) {}
    var commande = String(body.commande || body.command || '').trim();
    if (!commande) return json({ erreur: 'commande absente' }, 400);
    var payload = {
      commande: commande,
      confirme: body.confirme === true,
      nonce: typeof body.nonce === 'string' ? body.nonce : undefined,
      cwd: typeof body.cwd === 'string' ? body.cwd : undefined,
      timeout_ms: typeof body.timeout_ms === 'number' ? body.timeout_ms : undefined,
    };
    if (body.flux === true) {
      payload.flux = true;
      try {
        var rF = await fetchLoopback('/exec', { method: 'POST', headers: entetesAgent(), body: JSON.stringify(payload), signal: signal || undefined }, 0);
        if (!rF.ok || !rF.body) {
          var tF = await rF.text();
          var dF = null;
          try { dF = JSON.parse(tF); } catch (_) {}
          return dF ? json(dF, rF.status || 200) : json({ erreur: 'agent local : réponse illisible' }, 502);
        }
        return new Response(rF.body, {
          status: 200,
          headers: { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store' },
        });
      } catch (e) {
        if (e && e.name === 'AbortError') throw e;
        return json({ erreur: MSG_AGENT_ABSENT, detail: String((e && e.message) || e).slice(0, 160) }, 503);
      }
    }
    return relaisAgentJson('/exec', 'POST', payload, signal, 25000);
  }

  async function gererBrowser(bodyStr, signal) {
    var body = {};
    try { body = JSON.parse(bodyStr || '{}'); } catch (_) {}
    var action = String(body.action || '').trim().toLowerCase();
    if (!action) return json({ erreur: 'action absente' }, 400);
    return relaisAgentJson('/browser', 'POST', {
      action: action,
      arg: typeof body.arg === 'string' ? body.arg : undefined,
      confirme: body.confirme === true,
      nonce: typeof body.nonce === 'string' ? body.nonce : undefined,
      taille: (body.taille && typeof body.taille === 'object' && Number.isFinite(body.taille.w) && Number.isFinite(body.taille.h))
        ? { w: Math.round(body.taille.w), h: Math.round(body.taille.h) }
        : undefined,
    }, signal, 30000);
  }

  async function gererPatch(bodyStr, signal) {
    var body = {};
    try { body = JSON.parse(bodyStr || '{}'); } catch (_) {}
    var chemin = String(body.chemin || body.path || '').trim();
    var recherche = typeof body.recherche === 'string' ? body.recherche : '';
    var remplacement = typeof body.remplacement === 'string' ? body.remplacement : null;
    if (!chemin || !recherche || remplacement == null) {
      return json({ erreur: 'chemin, recherche et remplacement requis' }, 400);
    }
    return relaisAgentJson('/patch', 'POST', {
      chemin: chemin,
      recherche: recherche,
      remplacement: remplacement,
      tous: body.tous === true,
      confirme: body.confirme === true,
      nonce: typeof body.nonce === 'string' ? body.nonce : undefined,
      dossier: typeof body.dossier === 'string' ? body.dossier : undefined,
    }, signal, 30000);
  }

  async function gererWrite(bodyStr, signal) {
    var body = {};
    try { body = JSON.parse(bodyStr || '{}'); } catch (_) {}
    var chemin = String(body.chemin || body.path || '').trim();
    var contenu = typeof body.contenu === 'string' ? body.contenu : null;
    if (!chemin || contenu == null) return json({ erreur: 'chemin et contenu requis' }, 400);
    return relaisAgentJson('/write', 'POST', {
      chemin: chemin,
      contenu: contenu,
      confirme: body.confirme === true,
      nonce: typeof body.nonce === 'string' ? body.nonce : undefined,
      ecraser: body.ecraser === true,
      dossier: typeof body.dossier === 'string' ? body.dossier : undefined,
    }, signal, 25000);
  }

  /* ---- Budgets d'appels & Bornes temporelles ---- */
  function bornePour(entry, et) {
    var ef = 'medium';
    try { ef = effortNvidia(entry, et); } catch (_) {}
    if (entry.providerKey === 'openrouter') {
      if (ef === 'max') return 300000;
      if (ef === 'xhigh' || ef === 'high') return 240000;
      return 150000;
    }
    if (entry.providerKey === 'nvidia') return ef === 'max' ? 1200000 : 300000;
    return 90000;
  }

  var BUDGET_CASCADE = 1800000;
  var POSTS_MAX_TOUR = 120;
  function errBudget() {
    return new Error('aucun modèle n\'a répondu en ' + (BUDGET_CASCADE / 60000) + ' min (cascade épuisée) — réessayez plus tard.');
  }
  function debutDeTour(cle, et) {
    var s = et || etatDefaut;
    if (!cle) { s.posts = 0; s.cleTour = ''; return; }
    if (cle !== s.cleTour) { s.cleTour = cle; s.posts = 0; }
  }
  function postsRestants(et) {
    var s = et || etatDefaut;
    return Math.max(0, POSTS_MAX_TOUR - s.posts);
  }
  function errPostsTour() {
    var e = new Error('plafond de ' + POSTS_MAX_TOUR + ' requêtes modèles atteint pour ce tour — choisissez un modèle ou relancez.');
    e.tropDePosts = true;
    return e;
  }
  function compterPost(et) {
    var s = et || etatDefaut;
    s.posts += 1;
    if (s.posts > POSTS_MAX_TOUR) throw errPostsTour();
  }
  function borneRestante(entry, tDebut, et) {
    var restant = BUDGET_CASCADE - (Date.now() - tDebut);
    return Math.max(20000, Math.min(bornePour(entry, et), restant));
  }
  function errAucuneTentative() {
    var maintenant = Date.now();
    var pMap = gestionPauses.pauses;
    var noms = Object.keys(pMap).filter(function (pk) { return pMap[pk] > maintenant; });
    if (!noms.length) return new Error('aucun modèle disponible pour l\'instant — réessayez plus tard.');
    var detail = noms.map(function (pk) {
      return pk + ' (~' + Math.max(1, Math.ceil((pMap[pk] - maintenant) / 60000)) + ' min)';
    });
    return new Error('modèle choisi en pause (quota ou erreur récente) : ' + detail.join(', ') + ' — choisissez un autre modèle.');
  }

  /* ---- Appel d'un modèle (SSE / JSON + retry + auto-guérison) ---- */
  function callModel(entry, messages, signal, onDelta, et) {
    var pk = entry.providerKey || entry.provider;
    var p = PROVIDERS[pk];
    if (!p) return Promise.reject(new Error('provider inconnu : ' + pk));
    var key = keyFor(pk);
    if (!p.free && !key && !p.viaProxy && !p.noKeyRequired) return Promise.reject(new Error(pk + ' : clé API manquante'));
    var base = baseFor(p);
    if (!base) return Promise.reject(new Error(pk + ' : proxy non déployé (keys.js: ' + (p.baseKey || 'base') + ')'));

    var headers = { 'Content-Type': 'application/json' };
    if (key) headers['Authorization'] = 'Bearer ' + key;
    if (p.extra) {
      var x = p.extra();
      Object.keys(x).forEach(function (k) { headers[k] = x[k]; });
    }
    var orList = pk === 'openrouter' ? orModelsBody(entry) : null;
    var orBase = orList ? orList.slice() : null;

    function corpsPour(liste, enFlux, etReq) {
      var c = { messages: messages, stream: !!enFlux };
      var pe = entry.payload;
      if (typeof pe === 'function') { try { pe = pe(entry); } catch (_) { pe = null; } }
      var opts = pe || (p.payload ? p.payload(entry) : null);
      if (opts) Object.keys(opts).forEach(function (k) { c[k] = opts[k]; });
      if (typeof c.max_tokens !== 'number') {
        var profTok = (window.AthenaProviderAdapters && typeof window.AthenaProviderAdapters.getModelProfile === 'function')
          ? window.AthenaProviderAdapters.getModelProfile(entry, pk)
          : null;
        c.max_tokens = (profTok && profTok.maxTokens) ? profTok.maxTokens : 24576;
      }
      if (pk === 'openrouter' && entry && !entry._effortIgnore && !effortsIgnores[entry.id] && Array.isArray(entry.efforts)) {
        var eOR = effortNvidia(entry, etReq);
        if (!c.reasoning) c.reasoning = { effort: eOR, exclude: false };
        else if (c.reasoning.enabled !== false && typeof c.reasoning.effort !== 'string') {
          c.reasoning.effort = eOR;
          if (c.reasoning.exclude === undefined) c.reasoning.exclude = false;
        }
      } else if ((pk === 'openai' || pk === 'xai' || pk === 'groq' || pk === 'gemini' || pk === 'cerebras' || pk === 'nvidia')
          && entry && !entry._effortIgnore && !effortsIgnores[entry.id] && Array.isArray(entry.efforts)) {
        if (typeof c.reasoning_effort !== 'string') c.reasoning_effort = effortNvidia(entry, etReq);
      }
      if (window.AthenaProviderAdapters && typeof window.AthenaProviderAdapters.applyPromptCaching === 'function') {
        window.AthenaProviderAdapters.applyPromptCaching(c, entry, pk, etReq && etReq._promptParts ? etReq._promptParts : null);
      } else if (pk === 'openrouter') {
        c.prompt_cache_key = 'athena:' + String(entry.model || entry.id || 'inconnu');
      }
      if (enFlux && !c.stream_options) c.stream_options = { include_usage: true };
      delete c.temperature;
      if (liste) c.models = liste;
      else c.model = entry.model;
      try {
        var ms = messages;
        var der = ms && ms.length ? ms[ms.length - 1] : null;
        if (der && der.role === 'user' && typeof der.content === 'string' && der.content.indexOf('<consigne>') < 0) {
          c.messages = ms.slice(0, -1).concat([{ role: 'user', content: der.content + '\n\n' + consigneFin(langueDemande(messages)) }]);
        }
      } catch (_) {}
      try { entry._corps = c; } catch (_) {}
      ajouterOutilsNatives(entry, c, etReq && etReq._toolsOpts ? etReq._toolsOpts : undefined);
      if (window.AthenaProviderAdapters && typeof window.AthenaProviderAdapters.normalizePayload === 'function') {
        window.AthenaProviderAdapters.normalizePayload(c, entry, pk);
      }
      if (window.AthenaHarness && typeof window.AthenaHarness.normaliserMessagesNatifs === 'function') {
        c.messages = window.AthenaHarness.normaliserMessagesNatifs(c.messages, Boolean(c.tools && c.tools.length));
      }
      return JSON.stringify(c);
    }

    function erreurHttp(r, t) {
      return TRP.construireErreurHttp(entry, r, t, gestionPauses);
    }

    function texteDe(d) {
      var ch = d && d.choices && d.choices[0];
      var c = ch && ch.message;
      var txt = c && c.content;
      if (Array.isArray(txt)) txt = txt.map(function (x) { return (x && x.text) || ''; }).join('');
      if (txt && typeof txt !== 'string') txt = JSON.stringify(txt);
      if (d && d.model) { try { entry._modeleReel = String(d.model); } catch (_) {} }
      if (ch && typeof ch.finish_reason === 'string') { try { entry._fin = ch.finish_reason; } catch (_) {} }
      if (d && d.usage) { try { entry._usage = d.usage; } catch (_) {} }
      if (c && Array.isArray(c.tool_calls) && c.tool_calls.length) {
        try { entry._toolCalls = c.tool_calls; } catch (_) {}
      }
      var callsExtraNS = [];
      if (txt && window.AthenaGuardrails && typeof window.AthenaGuardrails.extractFallbackToolCalls === 'function') {
        var recNS = window.AthenaGuardrails.extractFallbackToolCalls(String(txt));
        if (recNS.calls && recNS.calls.length) {
          txt = recNS.cleanedText;
          callsExtraNS = recNS.calls;
        }
      }
      var blocsNT = toolCallsVersBlocs((c && c.tool_calls ? c.tool_calls : []).concat(callsExtraNS));
      if (blocsNT) txt = (txt ? String(txt) + '\n\n' : '') + blocsNT;
      return txt ? String(txt) : '';
    }

    async function lireSSE(r, etReq) {
      var reader = r.body.getReader();
      var dec = new TextDecoder();
      var tampon = '';
      var contenu = '';
      var pensee = '';
      var appelsNT = [];
      var fini = false;
      var emis = false;
      var premierOctet = false;
      var raisonneFlux = (entry && Array.isArray(entry.efforts) && entry.efforts.length > 0) || (entry && entry.providerKey === 'nvidia');
      var efFlux = 'low';
      if (raisonneFlux) { try { efFlux = effortNvidia(entry, etReq); } catch (_) {} }
      var delaiPremier = !raisonneFlux ? 25000 : efFlux === 'max' ? 150000 : efFlux === 'xhigh' ? 120000 : efFlux === 'high' ? 90000 : efFlux === 'medium' ? 45000 : 20000;
      var delaiInactivite = !raisonneFlux ? 40000 : efFlux === 'max' ? 150000 : efFlux === 'xhigh' ? 120000 : efFlux === 'high' ? 90000 : 60000;
      var vuFin = false;
      var finPropre = false;
      var emisJetonContenu = 0;
      var emisJetonPensee = 0;
      var dernierJetonPensee = 0;
      var dernierJetonContenu = 0;
      var reponseAnnoncee = false;
      var finPenseeEmise = false;
      var thinkSplitter = (window.AthenaSseParser && typeof window.AthenaSseParser.createThinkSplitter === 'function')
        ? window.AthenaSseParser.createThinkSplitter() : null;

      function annoncerFinPensee() {
        if (finPenseeEmise || !pensee.length || !onDelta) return;
        finPenseeEmise = true;
        if (pensee.length > emisJetonPensee) {
          onDelta('jeton-raisonnement', pensee.slice(emisJetonPensee));
          emisJetonPensee = pensee.length;
        }
        onDelta('fin-raisonnement', '');
      }
      function diffuser() {
        if (!onDelta || reponseAnnoncee || (!contenu.length && !appelsNT.length)) return;
        reponseAnnoncee = true;
        onDelta('generation', appelsNT.length > 0 ? 'Préparation de l’action…' : 'Rédaction de la réponse…');
        emis = true;
      }
      function jetons() {
        if (!onDelta) return;
        var maintenant = Date.now();
        var np = pensee.length - emisJetonPensee;
        var nc = contenu.length - emisJetonContenu;
        if (np > 0 && (np >= 6 || maintenant - dernierJetonPensee >= 20)) {
          onDelta('jeton-raisonnement', pensee.slice(emisJetonPensee));
          emisJetonPensee = pensee.length;
          dernierJetonPensee = maintenant;
          emis = true;
        }
        if (nc > 0 && (nc >= 4 || maintenant - dernierJetonContenu >= 16)) {
          onDelta('jeton-reponse', contenu.slice(emisJetonContenu));
          emisJetonContenu = contenu.length;
          dernierJetonContenu = maintenant;
          emis = true;
        }
      }

      try {
        while (!fini) {
          var lu = await appelBorne(reader.read(), premierOctet ? delaiInactivite : delaiPremier);
          premierOctet = true;
          if (lu.done) { finPropre = true; break; }
          tampon += dec.decode(lu.value, { stream: true });
          var idx;
          while ((idx = tampon.indexOf('\n')) >= 0) {
            var ligne = tampon.slice(0, idx);
            tampon = tampon.slice(idx + 1);
            var evSse = (window.AthenaSseParser && typeof window.AthenaSseParser.parseSseLine === 'function')
              ? window.AthenaSseParser.parseSseLine(ligne) : null;
            if (evSse) {
              if (evSse.done) { fini = true; vuFin = true; break; }
              if (evSse.error) {
                var eFluxP = new Error(entry.provider + ' : ' + evSse.error.message);
                eFluxP.status = evSse.error.status || 500;
                throw eFluxP;
              }
              if (evSse.finishReason) { vuFin = true; try { entry._fin = evSse.finishReason; } catch (_) {} }
              if (evSse.reasoning) pensee += evSse.reasoning;
              if (evSse.content) {
                if (thinkSplitter) {
                  var split = thinkSplitter.push(evSse.content);
                  if (split.reasoning) pensee += split.reasoning;
                  if (split.content) { annoncerFinPensee(); contenu += split.content; }
                } else {
                  annoncerFinPensee();
                  contenu += evSse.content;
                }
              }
              if (evSse.toolCallsDelta && evSse.toolCallsDelta.length > 0) {
                annoncerFinPensee();
                accumulerToolCalls(appelsNT, { tool_calls: evSse.toolCallsDelta });
              }
              if (evSse.finishReason) annoncerFinPensee();
              if (evSse.model) { try { entry._modeleReel = evSse.model; } catch (_) {} }
              if (evSse.usage) { try { entry._usage = evSse.usage; } catch (_) {} }
            } else {
              if (ligne.charAt(0) === '\r') ligne = ligne.slice(1);
              if (ligne.indexOf('data:') !== 0) continue;
              var donnees = ligne.slice(5).replace(/^ /, '');
              if (donnees === '[DONE]') { fini = true; vuFin = true; break; }
              var d = null;
              try { d = JSON.parse(donnees); } catch (_) { continue; }
              if (d && d.error) {
                var eFlux = new Error(entry.provider + ' : ' + ((d.error && d.error.message) || 'erreur de flux'));
                eFlux.status = (d.error && d.error.status) || 500;
                throw eFlux;
              }
              var ch = d && d.choices && d.choices[0];
              var delta = (ch && ch.delta) || {};
              if (ch && ch.finish_reason) { vuFin = true; try { entry._fin = ch.finish_reason; } catch (_) {} }
              if (typeof delta.reasoning_content === 'string') pensee += delta.reasoning_content;
              else if (typeof delta.reasoning === 'string') pensee += delta.reasoning;
              else if (Array.isArray(delta.reasoning_details)) {
                for (var ird = 0; ird < delta.reasoning_details.length; ird++) {
                  var rd = delta.reasoning_details[ird] || {};
                  if (typeof rd.text === 'string' && rd.text) pensee += rd.text;
                  else if (typeof rd.summary === 'string' && rd.summary) pensee += rd.summary;
                }
              }
              if (typeof delta.content === 'string') {
                if (delta.content.length > 0) annoncerFinPensee();
                contenu += delta.content;
              }
              if (Array.isArray(delta.tool_calls) && delta.tool_calls.length > 0) annoncerFinPensee();
              accumulerToolCalls(appelsNT, delta);
              if (ch && ch.finish_reason) annoncerFinPensee();
              if (d && d.model) { try { entry._modeleReel = String(d.model); } catch (_) {} }
              if (d && d.usage) { try { entry._usage = d.usage; } catch (_) {} }
            }
            diffuser();
            jetons();
          }
        }
      } catch (e) {
        try { reader.cancel(); } catch (_) {}
        if (e && emis) e.partiel = true;
        if (e && contenu) e.contenuPartiel = contenu;
        throw e;
      }
      if (thinkSplitter) {
        var remThink = thinkSplitter.flush();
        if (remThink.reasoning) pensee += remThink.reasoning;
        if (remThink.content) { annoncerFinPensee(); contenu += remThink.content; }
      }
      if (contenu && window.AthenaGuardrails && typeof window.AthenaGuardrails.extractFallbackToolCalls === 'function') {
        var recSSE = window.AthenaGuardrails.extractFallbackToolCalls(contenu);
        if (recSSE.calls && recSSE.calls.length) {
          contenu = recSSE.cleanedText;
          for (var irs = 0; irs < recSSE.calls.length; irs++) {
            appelsNT.push({ id: 'call_xml_' + Date.now().toString(36) + '_' + irs, name: recSSE.calls[irs].name, args: recSSE.calls[irs].args });
          }
        }
      }
      var tcNatifs = formaterToolCallsNatifs(appelsNT);
      if (tcNatifs.length) { try { entry._toolCalls = tcNatifs; } catch (_) {} }
      var blocsNT = toolCallsVersBlocs(appelsNT);
      if (blocsNT) contenu = (contenu ? contenu + '\n\n' : '') + blocsNT;
      var txt = contenu;
      if (!String(txt).trim()) {
        throw new Error(entry.provider + ' : réponse vide' + (String(pensee).trim() ? ' (raisonnement seul, sans réponse)' : ''));
      }
      txt = nettoyageCot(txt);
      if (txt === null) throw new Error(entry.provider + ' : réponse = raisonnement visible (CoT vomi)');
      if (onDelta) {
        if (pensee.length > emisJetonPensee) onDelta('jeton-raisonnement', pensee.slice(emisJetonPensee));
        if (contenu.length > emisJetonContenu) onDelta('jeton-reponse', contenu.slice(emisJetonContenu));
      }
      if (!vuFin && !finPropre) {
        var eCoup = new Error(entry.provider + ' : flux coupe sans marqueur de fin');
        eCoup.partiel = true;
        eCoup.contenuPartiel = String(txt);
        throw eCoup;
      }
      return String(txt);
    }

    function uneTentative(liste, etReq) {
      entry._essais = (entry._essais || 0) + 1;
      var tRequete = Date.now();
      compterPost(etReq);
      var enFlux = !!p.sse && !!onDelta;
      var enTetes = enFlux ? Object.assign({}, headers, { Accept: 'text/event-stream' }) : headers;
      var raisonneTete = (entry && Array.isArray(entry.efforts) && entry.efforts.length > 0) || (entry && entry.providerKey === 'nvidia');
      var efTete = 'low';
      if (raisonneTete) { try { efTete = effortNvidia(entry, etReq); } catch (_) {} }
      var delaiTete = !raisonneTete ? 45000 : efTete === 'max' ? 150000 : efTete === 'xhigh' ? 120000 : efTete === 'high' ? 90000 : efTete === 'medium' ? 45000 : 30000;
      if (scoreModele(entry.id) < 0 && delaiTete > 18000) delaiTete = 18000;

      var ctrlTete = null;
      var courseTete = null;
      var teteExpiree = false;
      var signalEnvoi = signal || undefined;
      if (typeof AbortController !== 'undefined') {
        ctrlTete = new AbortController();
        if (signal) {
          if (signal.aborted) { try { ctrlTete.abort(); } catch (_) {} }
          else signal.addEventListener('abort', function () { try { ctrlTete.abort(); } catch (_) {} }, { once: true });
        }
        courseTete = setTimeout(function () { teteExpiree = true; try { ctrlTete.abort(); } catch (_) {} }, delaiTete);
        signalEnvoi = ctrlTete.signal;
      }
      return realFetch(base + '/chat/completions', {
        method: 'POST',
        headers: enTetes,
        signal: signalEnvoi,
        body: corpsPour(liste, enFlux, etReq),
      }).then(function (r) {
        if (courseTete) clearTimeout(courseTete);
        try { entry._ttfb = Date.now() - tRequete; entry._statut = r.status; } catch (_) {}
        if (enFlux && r.ok && r.body) return lireSSE(r, etReq);
        return r.text().then(function (t) {
          if (!r.ok) throw erreurHttp(r, t);
          var d = null;
          try { d = JSON.parse(t); } catch (_) { d = null; }
          var txt = nettoyageCot(texteDe(d));
          if (txt === null) throw new Error(entry.provider + ' : réponse = raisonnement visible (CoT vomi)');
          if (!txt || !String(txt).trim()) throw new Error(entry.provider + ' : réponse vide');
          return txt;
        });
      }, function (eErr) {
        if (courseTete) clearTimeout(courseTete);
        if (teteExpiree && (!signal || !signal.aborted)) {
          throw new Error('timeout ' + delaiTete + ' ms (en-têtes jamais reçus)');
        }
        throw eErr;
      });
    }

    var RETRY_MAX = 3;
    var SAT_MAX = 5;
    function avecRetry(n, liste, etReq) {
      return uneTentative(liste, etReq).catch(function (err) {
        if (err && (err.name === 'AbortError' || err.pasRetry || err.partiel || err.quotidien)) throw err;
        if (err && (err.status === 400 || err.status === 422) && entry && !entry._effortIgnore
            && !effortsIgnores[entry.id] && /reasoning|effort/i.test(String(err.message || ''))) {
          entry._effortIgnore = true;
          effortsIgnores[entry.id] = true;
          return avecRetry(n + 1, liste, etReq);
        }
        if (err && (err.status === 400 || err.status === 422) && entry && !entry._toolsIgnore
            && !outilsIgnores[entry.id] && /tools?|tool_calls|function[_ ]calling|function[_ ]call/i.test(String(err.message || ''))) {
          entry._toolsIgnore = true;
          outilsIgnores[entry.id] = true;
          return avecRetry(n, liste, etReq);
        }
        var st = err && err.status;
        var sat = saturation(err);
        var maxEssais = sat ? SAT_MAX : RETRY_MAX;
        var retryable = st === 429 || st === 502 || st === 503 || sat;
        if (retryable && n < maxEssais && !(signal && signal.aborted)) {
          var prochaine = (liste && liste.length > 1) ? liste.slice(1).concat(liste.slice(0, 1)) : liste;
          var attente = null;
          if (window.AthenaProviderAdapters && typeof window.AthenaProviderAdapters.computeRetryDelay === 'function') {
            attente = window.AthenaProviderAdapters.computeRetryDelay(err, n, sat, delaiBackoff);
            if (attente === null) throw err;
          } else {
            attente = delaiBackoff(n, sat);
            if (err.resetAt) {
              var reste = err.resetAt - Date.now();
              if (reste > 0 && reste < 8000) attente = Math.min(reste + 250, 8000);
              else if (reste >= 8000) {
                if (sat && n < SAT_MAX) attente = Math.min(reste + 250, 30000);
                else throw err;
              }
            } else if (err.retryAfter) {
              var ra = parseInt(err.retryAfter, 10);
              if (!isNaN(ra) && ra > 0) {
                if (ra <= 30) attente = Math.min(ra * 1000 + 250, 30000);
                else throw err;
              }
            }
          }
          if (err.limitSource === 'openrouter_free_tier_per_minute' && n >= 1 && !sat) throw err;
          return new Promise(function (res) { setTimeout(res, attente); })
            .then(function () { return avecRetry(n + 1, prochaine, etReq); });
        }
        throw err;
      });
    }
    return avecRetry(0, orBase, et);
  }

  /* ---- Construction de la chaîne de modèles ---- */
  function construireChaine(modelId) {
    var cat = catalogue();
    var parId = {};
    cat.forEach(function (e) { parId[e.id] = e; });
    var chaine = [];
    if (modelId && parId[modelId]) {
      parId[modelId].strictChoisi = true;
      chaine.push(parId[modelId]);
      return { chaine: chaine, choisiOk: parId[modelId].up, strict: true };
    }
    if (modelId && modelId.indexOf(':') > 0) {
      var sepIdx = modelId.indexOf(':');
      var pkDyn = modelId.slice(0, sepIdx);
      var slugDyn = modelId.slice(sepIdx + 1);
      var pDyn = PROVIDERS[pkDyn];
      if (pDyn && slugDyn && (pDyn.free || (baseFor(pDyn) && (keyFor(pkDyn) || pDyn.viaProxy || pDyn.noKeyRequired)))) {
        var normDyn = (window.AthenaDiscovery && typeof window.AthenaDiscovery.normaliserModeleProvider === 'function')
          ? window.AthenaDiscovery.normaliserModeleProvider(pkDyn, { id: slugDyn })
          : { provider: pkDyn, model: slugDyn, name: slugDyn + ' · ' + pkDyn, ctx: LIMITE_DEFAUT, fc: true, efforts: null, effortDefaut: null, chat: true, live: true };
        if (normDyn) {
          chaine.push({
            id: modelId, name: normDyn.name, model: slugDyn, provider: pDyn.label, providerKey: pkDyn,
            active: false, local: false, up: true, pause: false, payload: null,
            efforts: normDyn.efforts || null, effortDefaut: normDyn.effortDefaut || null,
            ctx: normDyn.ctx || LIMITE_DEFAUT, contextWindow: normDyn.ctx || LIMITE_DEFAUT,
            chat: true, fc: Boolean(normDyn.fc), strictChoisi: true,
          });
          return { chaine: chaine, choisiOk: true, strict: true };
        }
      }
    }
    var candidats = cat.filter(function (e) {
      return e.up && e.chat !== false && providerSain(e.providerKey) && providerSain(e.id);
    });
    candidats = tournerEgaux(candidats.slice().sort(function (a, b) { return scoreModele(b.id) - scoreModele(a.id); }));
    var orPremier = null, autrePremier = null, nvPremier = null;
    for (var k = 0; k < candidats.length; k++) {
      var ce = candidats[k];
      var estOrFree = ce.providerKey === 'openrouter' && OR_FREE.indexOf(ce.model) >= 0;
      if (estOrFree && !orPremier) orPremier = ce;
      else if (!estOrFree && ce.providerKey === 'nvidia' && !nvPremier) nvPremier = ce;
      else if (!estOrFree && !autrePremier) autrePremier = ce;
    }
    var ordre = [orPremier, autrePremier, nvPremier].filter(Boolean)
      .sort(function (a, b) { return scoreModele(b.id) - scoreModele(a.id); });
    var vus = {};
    ordre.concat(candidats).forEach(function (e) {
      if (e && !vus[e.id] && chaine.length < 7) { vus[e.id] = 1; chaine.push(e); }
    });
    return { chaine: chaine, choisiOk: !modelId || (parId[modelId] && parId[modelId].up), strict: true };
  }

  function obtenirMoteurCompletion() {
    return window.AthenaCompletion || (typeof globalThis !== 'undefined' && globalThis.AthenaCompletion) || null;
  }

  async function completerSiInacheve(entry, messages, texteInitial, coupureInitiale, signal, emit, etOrig) {
    var CE = obtenirMoteurCompletion();
    if (!CE || !texteInitial) return { texte: texteInitial, tronquee: entry._fin === 'length', segments: 1 };
    var diag = CE.analyserCompletude(texteInitial, entry._fin || null, { coupureFlux: Boolean(coupureInitiale) });
    if (!diag.incomplete) return { texte: texteInitial, tronquee: false, segments: 1 };
    var etCont = nouvelEtat();
    etCont.effort = etOrig ? etOrig.effort : null;
    return CE.executerJusquaFin({
      messages: messages,
      segmentInitial: {
        texte: texteInitial, fin: entry._fin || null, coupureFlux: Boolean(coupureInitiale),
        model: entry._modeleReel || entry.model || null, provider: entry.provider || null, usage: entry._usage || null,
      },
      signal: signal,
      maxSegments: CE.MAX_SEGMENTS_DEFAUT || 12,
      onJeton: emit ? function (delta) { if (delta) emit({ type: 'jeton', canal: 'reponse', texte: delta }); } : null,
      onStatut: emit ? function (etape, msg) { emit({ type: 'progress', etape: etape, message: msg }); } : null,
      appelerSegment: async function (msgsSeg, ctx) {
        entry._fin = null;
        var essaiCont = signalEssai(ctx.signal);
        var act = { touch: null };
        var onDeltaSeg = function (etape, message) {
          if (act.touch) act.touch();
          if (etape === 'jeton-reponse' && message) ctx.onDelta(message);
        };
        var txt = await appelBorne(callModel(entry, msgsSeg, essaiCont.signal, onDeltaSeg, etCont), bornePour(entry, etCont), abandonner(essaiCont), act);
        return {
          texte: txt, fin: entry._fin || null, coupureFlux: false,
          model: entry._modeleReel || entry.model || null, provider: entry.provider || null, usage: entry._usage || null,
        };
      },
    });
  }

  function compactionDeps() {
    return { reg: REG, catalogue: catalogue, providerSain: providerSain, nouvelEtat: nouvelEtat, appelBorne: appelBorne, callModel: callModel };
  }

  /* ---- Route /api/chat ---- */
  async function gererChat(bodyStr, signal) {
    var body = {};
    try { body = JSON.parse(bodyStr || '{}'); } catch (_) {}
    var et = nouvelEtat();
    debutDeTour(typeof body.tour_id === 'string' ? body.tour_id : '', et);
    et.effort = (body && typeof body.effort === 'string' && EFFORTS_HUD.indexOf(body.effort) >= 0) ? body.effort : null;
    var convoIdChat = typeof body.conversation_id === 'string' ? body.conversation_id : '';
    et.effortBoost = Boolean(
      convoIdChat && window.AthenaHarness && typeof window.AthenaHarness.escaladeEffortActive === 'function'
      && window.AthenaHarness.escaladeEffortActive(convoIdChat)
    );
    etatDefaut.effort = et.effort;
    etatDefaut.cleTour = et.cleTour;
    etatDefaut.posts = et.posts;

    var wantStream = body.stream === true;
    var messages = (Array.isArray(body.messages) ? body.messages : []).filter(function (m) {
      return m && typeof m === 'object' && (typeof m.content === 'string' || (m.role === 'assistant' && Array.isArray(m.tool_calls)));
    });
    if (!messages.length) {
      var e1 = 'Aucun message à traiter.';
      return wantStream ? ndjson([{ type: 'erreur', erreur: e1 }], 400) : json({ erreur: e1 }, 400);
    }

    var attachments = Array.isArray(body.attachments) ? body.attachments : [];
    if (attachments.length) {
      messages = messages.slice();
      var idxCible = -1;
      for (var iu = messages.length - 1; iu >= 0; iu--) {
        var mu = messages[iu];
        if (!mu || mu.role !== 'user' || typeof mu.content !== 'string') continue;
        if (mu.content.indexOf('<resultat_') === 0 || mu.content.indexOf('<resultat_commande>') >= 0
            || mu.content.indexOf('<resultat_lecture>') >= 0 || mu.content.indexOf('<resultat_navigateur>') >= 0) continue;
        idxCible = iu;
        break;
      }
      if (idxCible < 0) idxCible = messages.length - 1;
      var dernier = messages[idxCible];
      var restant = 240000;
      var morceaux = [];
      var imagesParts = [];
      for (var ip = 0; ip < attachments.length; ip++) {
        var att = attachments[ip] || {};
        var nom = String(att.name || att.filename || att.file_id || 'fichier').replace(/[\r\n\t]+/g, ' ').trim().slice(0, 120) || 'fichier';
        if (typeof att.image_data_url === 'string' && att.image_data_url.indexOf('data:image/') === 0) {
          imagesParts.push({ type: 'image_url', image_url: { url: att.image_data_url } });
          morceaux.push('--- Image jointe : ' + nom + ' ---');
          continue;
        }
        var contenuAtt = typeof att.contenu === 'string' ? att.contenu : '';
        if (restant <= 0) { morceaux.push('--- Pièce jointe : ' + nom + ' ---\n(budget atteint)'); continue; }
        if (!contenuAtt) { morceaux.push('--- Pièce jointe : ' + nom + ' ---\n(fichier binaire : utilise un outil si sur disque)'); continue; }
        if (contenuAtt.length > restant) contenuAtt = contenuAtt.slice(0, restant) + '\n[…contenu tronqué…]';
        restant -= contenuAtt.length;
        morceaux.push('--- Pièce jointe : ' + nom + ' (' + contenuAtt.length + ' car.) ---\n' + contenuAtt);
      }
      var texteFinalAtt = (dernier.content || '') + (morceaux.length ? ('\n\n' + morceaux.join('\n\n')) : '');
      messages[idxCible] = imagesParts.length
        ? { role: dernier.role, content: [{ type: 'text', text: texteFinalAtt }].concat(imagesParts) }
        : { role: dernier.role, content: texteFinalAtt };
    }

    if (window.AthenaHarness && typeof window.AthenaHarness.elaguerHistoriqueOutils === 'function') {
      messages = window.AthenaHarness.elaguerHistoriqueOutils(messages);
    }

    await refreshDyn();

    var aSystem = messages.some(function (m) { return m.role === 'system'; });
    var outilsDemandes = !(body && body.outils === false);
    var needNav = besoinNavigateur(messages);
    var baseSysteme = outilsDemandes
      ? (needNav
        ? (PRM.ATHENA_SYSTEM_BASE + '\n\n' + PRM.ATHENA_SYSTEM_CYCLE + '\n\n' + PRM.ATHENA_SYSTEM_EXEC
          + '\n\n' + PRM.ATHENA_SYSTEM_LECTURE + '\n\n' + PRM.ATHENA_SYSTEM_FICHIER
          + '\n\n' + PRM.ATHENA_SYSTEM_NAVIGATEUR + '\n\n' + PRM.ATHENA_SYSTEM_FIN)
        : PRM.ATHENA_SYSTEM_OUTILS)
      : PRM.ATHENA_SYSTEM_SANS_OUTILS;
    var staticSysteme = avecPlan(baseSysteme, body.plan);
    var dossierProjet = (body && typeof body.dossier === 'string' && body.dossier.trim())
      ? body.dossier.trim()
      : (typeof window.athenaDossierActif === 'function' ? String(window.athenaDossierActif() || '').trim() : '');
    var repoMap = '';
    if (dossierProjet && window.AthenaHarness && typeof window.AthenaHarness.rafraichirRepoMap === 'function') {
      repoMap = window.AthenaHarness.repoMapActuelle() || await window.AthenaHarness.rafraichirRepoMap(dossierProjet, false);
    }
    var projMemTxt = typeof window.__athenaProjectMemory === 'string' ? window.__athenaProjectMemory.trim() : '';
    var wmTxt = (convoIdChat && window.AthenaHarness && typeof window.AthenaHarness.formaterMemoireTravail === 'function')
      ? window.AthenaHarness.formaterMemoireTravail(convoIdChat) : '';
    var plan = construireChaine(typeof body.model_id === 'string' ? body.model_id : '');
    var subToolsMode = body && body.subagent ? String(body.subagent_tools || 'none') : '';
    var allowSubTools = Boolean(body && body.subagent && (subToolsMode === 'readonly' || subToolsMode === 'full'));
    et._toolsOpts = {
      toolsNeeded: Boolean((outilsDemandes && !body.subagent) || allowSubTools),
      needBrowser: Boolean(needNav && !body.subagent),
      subagentToolsMode: allowSubTools ? subToolsMode : null,
    };

    var derniereReqUser = '';
    for (var irq = messages.length - 1; irq >= 0; irq--) {
      if (messages[irq] && messages[irq].role === 'user' && typeof messages[irq].content === 'string' && messages[irq].content.indexOf('<resultat_') < 0) {
        derniereReqUser = messages[irq].content;
        break;
      }
    }
    if (repoMap && window.AthenaHarness && typeof window.AthenaHarness.filtrerRepoMap === 'function') {
      var wmActifs = (convoIdChat && typeof window.AthenaHarness.lireMemoireTravail === 'function')
        ? (window.AthenaHarness.lireMemoireTravail(convoIdChat).fichiers_modifies || []) : [];
      repoMap = window.AthenaHarness.filtrerRepoMap(repoMap, derniereReqUser, wmActifs, 18);
    }
    var premiereEntreeFC = Boolean(plan && plan.chaine && plan.chaine[0] && plan.chaine[0].fc && ((outilsDemandes && !body.subagent) || allowSubTools));
    var autoCtxPack = '';
    if (window.AthenaGuardrails && typeof window.AthenaGuardrails.buildAutoContextPack === 'function') {
      var topFilesPack = [];
      if (repoMap) {
        var rmLines = String(repoMap).split(/\r?\n/);
        for (var irm = 0; irm < rmLines.length && topFilesPack.length < 8; irm++) {
          var mt = rmLines[irm].match(/^-\s+([^\s\[]+)/);
          if (mt) topFilesPack.push(mt[1]);
        }
      }
      autoCtxPack = window.AthenaGuardrails.buildAutoContextPack({
        os: EST_WIN_HOTE ? 'Windows' : 'Linux/macOS',
        shell: EST_WIN_HOTE ? 'PowerShell 5.1 (utilise `;`, pas `&&`, et Get-Command/Remove-Item)' : 'POSIX sh/bash',
        cwd: dossierProjet || '',
        topFiles: topFilesPack,
      });
    }
    var relFilesTxt = '';
    var projLessonsTxt = '';
    if (window.AthenaHarnessV2) {
      if (repoMap && derniereReqUser && typeof window.AthenaHarnessV2.retrieveRelevantFiles === 'function') {
        relFilesTxt = window.AthenaHarnessV2.retrieveRelevantFiles(repoMap, derniereReqUser, 5);
      }
      if (typeof window.AthenaHarnessV2.formatProjectLessons === 'function') {
        projLessonsTxt = window.AthenaHarnessV2.formatProjectLessons(dossierProjet || '');
      }
      if (typeof window.AthenaHarnessV2.routeEffortForTurn === 'function' && !body.effort) {
        var wmCur = (convoIdChat && window.AthenaHarness && typeof window.AthenaHarness.lireMemoireTravail === 'function')
          ? window.AthenaHarness.lireMemoireTravail(convoIdChat) : null;
        var routed = window.AthenaHarnessV2.routeEffortForTurn(
          derniereReqUser, wmCur,
          effortNvidia(plan && plan.chaine && plan.chaine[0], et),
          plan && plan.chaine && plan.chaine[0] && plan.chaine[0].efforts
        );
        if (routed && routed.reason !== 'keep' && routed.effort) et.effort = routed.effort;
      }
    }

    var consignes = staticSysteme;
    if (window.AthenaPromptBuilder && typeof window.AthenaPromptBuilder.buildSystemPrompt === 'function') {
      var built = window.AthenaPromptBuilder.buildSystemPrompt({
        staticBase: staticSysteme, nativeTools: premiereEntreeFC, needBrowser: needNav,
        cwd: dossierProjet, autoContextPack: autoCtxPack, relevantFiles: relFilesTxt,
        projectLessons: projLessonsTxt, repoMap: repoMap, projectMemory: projMemTxt, workingMemory: wmTxt,
      });
      consignes = built.full;
      et._promptParts = { staticPrefix: built.staticPrefix, volatileSuffix: built.volatileSuffix };
    } else {
      if (dossierProjet) consignes += '\n\nPROJET ACTIF : ' + dossierProjet + (repoMap ? ('\n\n' + repoMap) : '');
      if (projMemTxt) consignes += '\n\nMÉMOIRE PROJET (ATHENA.md) :\n' + projMemTxt.slice(0, 12000);
      if (wmTxt) consignes += '\n\n' + wmTxt;
    }

    if (!aSystem) {
      messages = [{ role: 'system', content: consignes }].concat(messages);
    } else if (messages[0] && messages[0].role === 'system') {
      if (messages[0].content.indexOf(PRM.ATHENA_SYSTEM_FIN) < 0 && !body.subagent) {
        messages = [{ role: 'system', content: messages[0].content + '\n\n' + consignes }].concat(messages.slice(1));
      }
    } else {
      messages = [{ role: 'system', content: consignes }].concat(messages);
    }

    if (!plan.chaine.length) {
      var e2 = 'Aucun modèle disponible (clé API manquante pour tous les providers).';
      return wantStream ? ndjson([{ type: 'erreur', erreur: e2 }], 503) : json({ erreur: e2 }, 503);
    }

    var noteCompression = null;
    var compactionResult = null;
    var compTente = 0;
    try {
      var eRef = plan.chaine[0];
      for (var ci = 1; ci < plan.chaine.length; ci++) {
        if (limiteModele(plan.chaine[ci]) < limiteModele(eRef)) eRef = plan.chaine[ci];
      }
      var travailComp = messages;
      if (window.AthenaAgentLoop && typeof window.AthenaAgentLoop.shouldCompact === 'function'
          && window.AthenaAgentLoop.shouldCompact(jetonsEstimes(travailComp), limiteModele(eRef), 0.75)) {
        var wmObj = (convoIdChat && window.AthenaHarness && typeof window.AthenaHarness.lireMemoireTravail === 'function')
          ? window.AthenaHarness.lireMemoireTravail(convoIdChat) : null;
        var nonSys75 = travailComp.filter(function (m) { return !m || m.role !== 'system'; });
        if (nonSys75.length > 6) {
          var res75 = await CMP.resumerHistoriqueReel(nonSys75.slice(0, -6), eRef, wmObj, signal, compactionDeps());
          if (res75 && res75.summary) {
            var sys75 = travailComp.filter(function (m) { return m && m.role === 'system'; });
            var rec75 = nonSys75.slice(-6);
            travailComp = sys75.concat([{ role: 'assistant', content: res75.summary, compacted: true }], rec75);
            compactionResult = { summary: res75.summary, kept: rec75.length, reduced: nonSys75.length - rec75.length };
            noteCompression = 'compaction 75 % (' + compactionResult.reduced + ' messages résumés)';
          } else {
            var semComp = window.AthenaAgentLoop.compactWithCheckpoint(travailComp, wmObj, 6);
            if (semComp && semComp.compacted) { travailComp = semComp.messages; noteCompression = 'checkpoint 75 %'; }
          }
        }
      }
      var comp = await CMP.compresserSiPlein(travailComp, eRef, signal, compactionDeps());
      messages = comp.messages;
      if (comp.note) noteCompression = comp.note;
    } catch (eComp) {
      if (eComp && eComp.name === 'AbortError') throw eComp;
    }

    function assembler(entry, texte) {
      var modeleReel = entry._modeleReel || entry.model || '';
      var modeleDemande = typeof body.model_id === 'string' && body.model_id ? body.model_id.split(':').slice(1).join(':') : '';
      var repli = !!(modeleDemande && modeleReel && modeleReel !== modeleDemande);
      return {
        payload: {
          reponse: texte, outil: null, correction: false, verification: null, rag: null, tache: null, raisonnement: null,
          conversation_id: typeof body.conversation_id === 'string' ? body.conversation_id : null,
          modele_repli: repli || undefined, compression: noteCompression || undefined,
          tronquee: entry._fin === 'length' || undefined,
          provider: entry.providerKey || null, model: modeleReel || null,
          tool_calls: Array.isArray(entry._toolCalls) && entry._toolCalls.length ? entry._toolCalls : undefined,
        },
      };
    }

    var dernierErr = null;

    if (!wantStream) {
      var rejoues = {};
      var tDebutJson = Date.now();
      for (var i = 0; i < plan.chaine.length; i++) {
        var entry = plan.chaine[i];
        if (Date.now() - tDebutJson > BUDGET_CASCADE || postsRestants(et) <= 0) {
          dernierErr = postsRestants(et) <= 0 ? errPostsTour() : errBudget();
          break;
        }
        var pkEssai = entry.providerKey || entry.provider || entry.id;
        if (!providerSain(pkEssai) && !entry.strictChoisi) continue;
        var essaiJ = signalEssai(signal);
        var tEssaiJ = Date.now();
        try {
          var texte = await appelBorne(callModel(entry, messages, essaiJ.signal, null, et), borneRestante(entry, tDebutJson, et), abandonner(essaiJ));
          var compJ = await completerSiInacheve(entry, messages, texte, false, signal, null, et);
          texte = compJ.texte;
          if (compJ.tronquee === false && entry._fin === 'length') entry._fin = 'stop';
          noterModele(entry.id, true);
          libererPauseSouples(entry);
          noterTrace(tracerEssai(entry, pkEssai, Date.now() - tEssaiJ, null));
          var resPayloadJ = assembler(entry, texte).payload;
          if (typeof compJ.tronquee === 'boolean') resPayloadJ.tronquee = compJ.tronquee;
          return json(resPayloadJ);
        } catch (err) {
          noterTrace(tracerEssai(entry, pkEssai, Date.now() - tEssaiJ, String((err && err.message) || err).slice(0, 160)));
          if (err && err.name === 'AbortError') throw err;
          if (/timeout \d+ ms/.test(String((err && err.message) || '')) && !rejoues[pkEssai]) {
            rejoues[pkEssai] = true; i--; continue;
          }
          if (err && err.contexteTropLong && compTente < 3) {
            compTente += 1;
            var sysF = messages.filter(function (m) { return m && m.role === 'system'; });
            var nonSysF = messages.filter(function (m) { return !m || m.role !== 'system'; });
            var gardeF = Math.max(4, Math.floor(nonSysF.length * 0.4));
            messages = sysF.concat(nonSysF.slice(-gardeF));
            noteCompression = 'contexte compressé d\'urgence (' + (nonSysF.length - gardeF) + ' messages retirés)';
            i--; continue;
          }
          if (err && /timeout|en-têtes jamais reçus|réponse vide/i.test(String((err && err.message) || ''))) {
            marquerPauseSouple(entry.id, 180000);
          }
          if (!err.quotidien && !err.bloquageAmont && !err.tropDePosts) noterModele(entry.id, false);
          dernierErr = err;
        }
      }
      if (!dernierErr) dernierErr = errAucuneTentative();
      return json({ erreur: detailAffichable((dernierErr && dernierErr.message) || 'erreur inconnue', plan.strict) }, 400);
    }

    var enc = new TextEncoder();
    var flux = new ReadableStream({
      start: async function (ctrl) {
        var emit = function (ev) { try { ctrl.enqueue(enc.encode(JSON.stringify(ev) + '\n')); } catch (_) {} };
        var err = null;
        var journal = [];
        if (noteCompression) emit({ type: 'progress', etape: 'contexte', message: 'Contexte compressé : ' + noteCompression });
        var timeoutsParProvider = {};
        var sauterProvider = {};
        var rejoues = {};
        var providersSautes = 0;
        var quotaSignale = false;
        var tDebutCascade = Date.now();
        var chainDiag = [];
        var raisonnementAggr = '';

        for (var i = 0; i < plan.chaine.length; i++) {
          var entry = plan.chaine[i];
          if (Date.now() - tDebutCascade > BUDGET_CASCADE || postsRestants(et) <= 0) {
            err = postsRestants(et) <= 0 ? errPostsTour() : errBudget();
            break;
          }
          var pk = entry.providerKey || entry.provider;
          if (!providerSain(pk) && !entry.strictChoisi) continue;
          if (sauterProvider[pk]) {
            if (!sauterProvider[pk + ':compte']) { sauterProvider[pk + ':compte'] = true; providersSautes++; }
            if (providersSautes >= 3) break;
            continue;
          }
          var p = PROVIDERS[pk];
          emit({ type: 'progress', etape: 'appel', message: 'Appel « ' + (entry.name || entry.id) + ' »…', debug: entry.id });
          var jetonsVus = 0;
          var tEssai = Date.now();
          var onDelta = p && p.sse ? function (etape, message) {
            if (etape === 'jeton-reponse' || etape === 'jeton-raisonnement') {
              jetonsVus++;
              if (etape === 'jeton-raisonnement') raisonnementAggr += String(message || '');
              emit({ type: 'jeton', canal: etape === 'jeton-reponse' ? 'reponse' : 'raisonnement', texte: String(message || '') });
            } else {
              emit({ type: 'progress', etape: etape, message: message });
            }
          } : null;
          try {
            var borne = borneRestante(entry, tDebutCascade, et);
            var texte = null;
            var coupureInitiale = false;
            for (var nEssaiBas = 0; nEssaiBas < 2; nEssaiBas++) {
              et.effortBaisse = nEssaiBas === 1;
              var essaiS = signalEssai(signal);
              var actWatchdog = { touch: null };
              var onDeltaActif = onDelta ? function (etape, message) {
                if (actWatchdog.touch) actWatchdog.touch();
                onDelta(etape, message);
              } : null;
              try {
                texte = await appelBorne(callModel(entry, messages, essaiS.signal, onDeltaActif, et), borne, abandonner(essaiS), actWatchdog);
                break;
              } catch (eBas) {
                if (nEssaiBas === 0 && /raisonnement seul|CoT vomi/.test(String((eBas && eBas.message) || ''))) {
                  journal.push(entry.id + ' :: retry effort low');
                  noterTrace(tracerEssai(entry, pk, Date.now() - tEssai, String((eBas && eBas.message) || eBas).slice(0, 160)), emit);
                  continue;
                }
                if (eBas && eBas.name !== 'AbortError' && typeof eBas.contenuPartiel === 'string' && eBas.contenuPartiel.trim() && obtenirMoteurCompletion()) {
                  texte = eBas.contenuPartiel;
                  coupureInitiale = true;
                  break;
                }
                throw eBas;
              } finally {
                et.effortBaisse = false;
              }
            }
            var compS = await completerSiInacheve(entry, messages, texte, coupureInitiale, signal, emit, et);
            texte = compS.texte;
            if (compS.tronquee === false && entry._fin === 'length') entry._fin = 'stop';
            noterModele(entry.id, true);
            libererPauseSouples(entry);
            var fin = assembler(entry, texte);
            if (typeof compS.tronquee === 'boolean') fin.payload.tronquee = compS.tronquee;
            noterTrace(tracerEssai(entry, pk, Date.now() - tEssai, null), emit);
            chainDiag.push({ id: entry.id, nom: entry.name || entry.id, rang: i + 1, ok: true, ms: Date.now() - tEssai, statut: entry._statut || 200, essais: entry._essais || 1 });
            emit({
              type: 'final', reponse: fin.payload.reponse, outil: null, correction: false, verification: null,
              rag: null, tache: null, conversation_id: fin.payload.conversation_id, raisonnement: raisonnementAggr,
              compression: noteCompression, ms: Date.now() - tDebutCascade, chain: chainDiag,
              modele_repli: fin.payload.modele_repli, tronquee: fin.payload.tronquee,
              provider: fin.payload.provider, model: fin.payload.model, tool_calls: fin.payload.tool_calls,
              llm_appels: chainDiag.length || 1, trace_id: (body && body.trace_id) || null, compaction: compactionResult || null,
            });
            try { ctrl.close(); } catch (_) {}
            return;
          } catch (e2) {
            journal.push(entry.id + ' :: ' + String((e2 && e2.message) || e2).slice(0, 160));
            chainDiag.push({
              id: entry.id, nom: entry.name || entry.id, rang: i + 1, ok: false,
              ms: Date.now() - tEssai, statut: (e2 && e2.status) || null,
              essais: entry._essais || 1, raison: String((e2 && e2.message) || e2).slice(0, 120),
            });
            noterTrace(tracerEssai(entry, pk, Date.now() - tEssai, String((e2 && e2.message) || e2).slice(0, 160)), emit);
            if (e2 && e2.name === 'AbortError') { try { ctrl.error(e2); } catch (_) {} return; }
            if (e2 && e2.contexteTropLong && compTente < 3 && jetonsVus === 0) {
              compTente += 1;
              var sysS = messages.filter(function (m) { return m && m.role === 'system'; });
              var nonSysS = messages.filter(function (m) { return !m || m.role !== 'system'; });
              var gardeS = Math.max(3, Math.floor(nonSysS.length * 0.35));
              messages = sysS.concat(nonSysS.slice(-gardeS));
              emit({ type: 'progress', etape: 'contexte', message: 'Contexte trop long — compression (' + (nonSysS.length - gardeS) + ' messages retirés)' });
              i--; continue;
            }
            if (e2 && e2.partiel) {
              emit({ type: 'final', reponse: null, partiel: true, outil: null, correction: false, verification: null, rag: null, tache: null, conversation_id: null, raisonnement: null, modele_repli: false });
              try { ctrl.close(); } catch (_) {}
              return;
            }
            if (/timeout \d+ ms/.test(String((e2 && e2.message) || ''))) {
              timeoutsParProvider[pk] = (timeoutsParProvider[pk] || 0) + 1;
              if (timeoutsParProvider[pk] >= 2) {
                marquerPauseSouple(entry.id, 180000);
                if (sauterProvider[pk] === undefined) sauterProvider[pk] = true;
              }
              err = e2;
              if (jetonsVus === 0 && !rejoues[pk] && Date.now() - tDebutCascade <= BUDGET_CASCADE) {
                rejoues[pk] = true; i--; continue;
              }
            }
            if (e2 && /en-têtes jamais reçus|réponse vide/i.test(String((e2 && e2.message) || ''))) {
              marquerPauseSouple(entry.id, 180000);
            }
            if (e2 && e2.quotidien && !quotaSignale) {
              quotaSignale = true;
              emit({ type: 'progress', etape: 'quota', message: 'Quota gratuit du jour épuisé sur ' + String(pk) });
            }
            if (e2 && !e2.quotidien && !e2.bloquageAmont && !e2.tropDePosts) noterModele(entry.id, false);
            err = e2;
          }
        }
        if (!err) err = errAucuneTentative();
        var echecsChain = chainDiag.filter(function (x) { return x && !x.ok; });
        var enteteEchec = echecsChain.length > 1
          ? echecsChain.length + ' modèles ont échoué (dernier : ' + (echecsChain[echecsChain.length - 1].nom || '?') + ') — ' : '';
        emit({ type: 'erreur', erreur: enteteEchec + detailAffichable((err && err.message) || 'erreur inconnue', plan.strict), debug: journal, chain: chainDiag });
        try { ctrl.close(); } catch (_) {}
      },
    });
    return new Response(flux, { status: 200, headers: { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store' } });
  }

  /* ---- Stack réel (Next.js) vs Pages statique ---- */
  var stackReel = null;
  function sonderStackReel() {
    if (stackReel !== null) return Promise.resolve(stackReel);
    if (typeof location !== 'undefined' && !/^(localhost|127\.0\.0\.1)$/i.test(location.hostname || '')) {
      stackReel = false;
      return Promise.resolve(false);
    }
    return appelBorne(realFetch('/api/skills', { cache: 'no-store' }), 4000)
      .then(function (r) { return r.json(); })
      .then(function (d) { stackReel = !!(d && Array.isArray(d.skills)); return stackReel; })
      .catch(function () { stackReel = false; return false; });
  }
  function viseMoteur(bodyStr) {
    var b = null;
    try { b = JSON.parse(bodyStr || '{}'); } catch (_) { return false; }
    if (!b || typeof b !== 'object') return false;
    if (typeof b.skill === 'string' && b.skill) return true;
    var dernier = typeof b.question === 'string' ? b.question : '';
    var msgs = Array.isArray(b.messages) ? b.messages : [];
    for (var i = msgs.length - 1; i >= 0; i--) {
      if (msgs[i] && msgs[i].role === 'user' && typeof msgs[i].content === 'string' && msgs[i].content.trim()) {
        dernier = msgs[i].content; break;
      }
    }
    return /mcp\s*\(\s*[A-Za-z0-9_-]{2,60}\s*[.:][A-Za-z0-9_.-]{1,80}\s*\)/.test(dernier);
  }
  function estLocalhost() {
    return typeof location !== 'undefined' && /^(localhost|127\.0\.0\.1|\[::1\])$/i.test(location.hostname || '');
  }

  async function gererCompact(bodyStr, signal) {
    var b = {};
    try { b = typeof bodyStr === 'object' ? (bodyStr || {}) : JSON.parse(bodyStr || '{}'); } catch (_) {}
    var msgs = Array.isArray(b.messages) ? b.messages : [];
    var keepRecent = Math.max(2, Math.min(12, Number(b.keep_recent) || 4));
    if (msgs.length <= keepRecent) return json({ ok: false, erreur: 'Historique déjà compact (' + msgs.length + ' messages).' }, 400);
    var anciens = msgs.slice(0, -keepRecent);
    var recents = msgs.slice(-keepRecent);
    var plan = construireChaine(typeof b.model_id === 'string' ? b.model_id : '');
    var entryPref = (plan && plan.chaine && plan.chaine[0]) ? plan.chaine[0] : null;
    var tokAvant = jetonsEstimes(msgs);
    var res = await CMP.resumerHistoriqueReel(anciens, entryPref, b.working_memory || null, signal, compactionDeps());
    if (!res || !res.summary) return json({ ok: false, erreur: 'Impossible de résumer l\'historique.' }, 500);
    var nouveaux = [{ role: 'assistant', content: res.summary, compacted: true }].concat(recents);
    return json({
      ok: true, summary: res.summary, messages: nouveaux, reduced: anciens.length, kept: recents.length,
      tokens_before: tokAvant, tokens_after: jetonsEstimes(nouveaux), model: res.model, llm: res.llm,
    });
  }

  var ROUTES_AGENT_NEXT = {
    '/api/exec': true, '/api/run': true, '/api/folder-pick': true, '/api/kill': true,
    '/api/read': true, '/api/read-raw': true, '/api/list': true, '/api/search-files': true,
    '/api/grep': true, '/api/write': true, '/api/patch': true, '/api/batch': true,
    '/api/browser': true, '/api/health': true, '/api/memory': true,
  };

  async function handleApi(url, input, init) {
    var path = url.split('?')[0];
    var method = String((init && init.method) || (input && input.method) || 'GET').toUpperCase();
    var signal = (init && init.signal) || (input && input.signal) || null;
    var body = (init && init.body != null) ? init.body : null;
    if (body == null && input && typeof input !== 'string' && typeof input.clone === 'function') {
      try { body = await input.clone().text(); } catch (_) { body = null; }
    }

    if (window.AthenaTauri && window.AthenaTauri.canHandle && window.AthenaTauri.canHandle(path)) {
      return window.AthenaTauri.handle(url, method, body);
    }
    if (estLocalhost() && (ROUTES_AGENT_NEXT[path] || path === '/api/runs' || path.startsWith('/api/runs/'))) {
      return realFetch(input || url, init || {});
    }
    if (path === '/api/skills' || path === '/api/mcp') {
      if (await sonderStackReel()) return realFetch(input || url, init || {});
      return path === '/api/skills' ? json({ skills: [], dispo: false }) : json({ serveurs: [], dispo: false });
    }
    if (/^\/api\/runs\/[A-Za-z0-9_.-]+\/cancel$/.test(path)) {
      return json({ ok: true, annulation_demandee: false, statique: true });
    }
    if (path === '/api/chat') {
      if (method === 'GET') return json({ modele_charge: true, version: '11.0.0-modular' });
      if (method === 'POST') {
        if (viseMoteur(body) && (await sonderStackReel())) return realFetch(input || url, init || {});
        return gererChat(body, signal);
      }
      return json({ erreur: 'méthode' }, 405);
    }
    if (path === '/api/exec') {
      if (method === 'POST') return gererExec(body, signal);
      if (method === 'GET') return relaisAgentJson('/sante', 'GET', null, signal, 2000);
      return json({ erreur: 'méthode' }, 405);
    }
    if (path === '/api/kill') {
      if (method === 'POST') {
        try {
          var rK = await fetchLoopback('/kill', initAgent({ method: 'POST' }), 2000);
          return json(await rK.json(), rK.status);
        } catch (_) { return json({ arrets: 0, agent: false }); }
      }
      return json({ erreur: 'méthode' }, 405);
    }
    if (path === '/api/read' || path === '/api/list') {
      if (method !== 'GET') return json({ erreur: 'méthode' }, 405);
      var qL = url.indexOf('?') >= 0 ? url.slice(url.indexOf('?')) : '';
      if (!/[?&]chemin=/.test(qL)) return json({ erreur: 'paramètre chemin requis' }, 400);
      return relaisAgentJson(path.replace('/api', '') + qL, 'GET', null, signal, 25000);
    }
    if (path === '/api/grep') return method === 'POST' ? relaisAgentJson('/grep', 'POST', body, signal, 25000) : json({ erreur: 'méthode' }, 405);
    if (path === '/api/write') return method === 'POST' ? gererWrite(body, signal) : json({ erreur: 'méthode' }, 405);
    if (path === '/api/patch') return method === 'POST' ? gererPatch(body, signal) : json({ erreur: 'méthode' }, 405);
    if (path === '/api/compact') return method === 'POST' ? gererCompact(body, signal) : json({ erreur: 'méthode' }, 405);
    if (path === '/api/batch') return method === 'POST' ? relaisAgentJson('/batch', 'POST', body, signal, 25000) : json({ erreur: 'méthode' }, 405);
    if (path === '/api/memory') {
      if (method === 'GET' || method === 'POST') {
        var qMem = url.indexOf('?') >= 0 ? url.slice(url.indexOf('?')) : '';
        try {
          var rMem = await realFetch(LOCAL_AGENT + '/memory' + qMem, initAgent(method === 'POST' ? { method: 'POST', body: body } : { method: 'GET' }));
          return json(await rMem.json(), rMem.status);
        } catch (_) { return json({ ok: false, existe: false, contenu: '' }); }
      }
      return json({ erreur: 'méthode' }, 405);
    }
    if (path === '/api/health') {
      return method === 'GET'
        ? json({ ok: true, degraded: false, mode: 'pages', latence_ms: 0, services: { chat: { ok: true, mode: 'shim' }, bridge: { ok: true, mode: 'browser-direct' }, agent: { ok: false, mode: 'local-optionnel' } } })
        : json({ erreur: 'méthode' }, 405);
    }
    if (path === '/api/runs' || path.startsWith('/api/runs/')) {
      if (path.endsWith('/cancel') && method === 'POST') return json({ ok: true, mode: 'pages', annulation_demandee: true });
      return json({ erreur: 'Les runs persistants (/api/runs) nécessitent le stack local Athéna (localhost:3000).', mode: 'pages' }, 501);
    }
    if (path === '/api/browser') {
      if (method === 'POST') return gererBrowser(body, signal);
      if (method === 'GET') return relaisAgentJson('/sante', 'GET', null, signal, 2000);
      return json({ erreur: 'méthode' }, 405);
    }
    if (path === '/api/modeles') {
      await refreshDyn(method === 'POST');
      return json({ dispo: true, modeles: catalogue() });
    }
    if (path === '/api/files') {
      if (method === 'POST') {
        var fb = {};
        if (body && typeof body === 'object') fb = body;
        else { try { fb = JSON.parse(body || '{}'); } catch (_) {} }
        return json({ file_id: 'f' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6), filename: fb.filename || 'fichier', status: 'indexed', chunks: 1 });
      }
      if (method === 'DELETE') return json({ ok: true });
      return json({ erreur: 'méthode' }, 405);
    }
    return json({ erreur: 'route inconnue' }, 404);
  }

  window.fetch = function (input, init) {
    var url = typeof input === 'string' ? input : (input && typeof input.url === 'string' ? input.url : '');
    if (url.charAt(0) !== '/' || url.charAt(1) === '/') {
      if (url.indexOf('/api/') === -1 || /^https?:\/\//.test(url)) return realFetch(input, init);
    }
    if (/^\/api\/browser\?/.test(url) && /[?&]flux=/.test(url)) return realFetch(input, init);
    if (/^\/api([\/\?]|$)/.test(url)) return handleApi(url, input, init || {});
    return realFetch(input, init);
  };
})();
