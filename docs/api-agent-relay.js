/* ============================================================================
 * Athéna — api-agent-relay.js (Relais Agent Local :3020 — mode Pages statique)
 * Extrait de docs/api-shim.js : jeton, en-têtes, loopback, /exec, /browser,
 * /patch et /write.
 * ============================================================================ */
(function (root) {
  'use strict';

  function creerRelaisAgent(deps) {
    var realFetch = deps.realFetch;
    var appelBorne = deps.appelBorne;
    var json = deps.json;
    var keyFor = deps.keyFor;
    var LOCAL_AGENT = (typeof window !== 'undefined' && typeof window.ATHENA_LOCAL_AGENT === 'string' && window.ATHENA_LOCAL_AGENT.trim()
      ? window.ATHENA_LOCAL_AGENT.trim().replace(/\/+$/, '')
      : 'http://127.0.0.1:3020');
    var MSG_AGENT_ABSENT = 'Agent local injoignable ou Local Network bloqué — démarrez node mini-services/local-agent/index.js, puis autorisez le site (⋮ → Local Network → Allow).';

    function jetonAgent() {
      var t = (typeof window !== 'undefined' && typeof window.ATHENA_AGENT_TOKEN === 'string' && window.ATHENA_AGENT_TOKEN) || keyFor('agent') || '';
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

    return {
      LOCAL_AGENT: LOCAL_AGENT,
      MSG_AGENT_ABSENT: MSG_AGENT_ABSENT,
      jetonAgent: jetonAgent,
      entetesAgent: entetesAgent,
      initAgent: initAgent,
      fetchLoopback: fetchLoopback,
      relaisAgentJson: relaisAgentJson,
      gererExec: gererExec,
      gererBrowser: gererBrowser,
      gererPatch: gererPatch,
      gererWrite: gererWrite,
    };
  }

  var api = { creerRelaisAgent: creerRelaisAgent };
  if (typeof window !== 'undefined') /** @type {any} */ (window).AthenaApiAgentRelay = api;
  if (typeof root !== 'undefined' && root && (typeof window === 'undefined' || root !== window)) /** @type {any} */ (root).AthenaApiAgentRelay = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
