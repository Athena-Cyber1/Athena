/* ============================================================================
 * Athéna — api-model-call.js (Appel LLM SSE / JSON + retry + auto-guérison)
 * Extrait de docs/api-shim.js (~380 lignes).
 * ============================================================================ */
(function (root) {
  'use strict';

  function creerAppelModele(deps) {
    var PROVIDERS = deps.PROVIDERS;
    var keyFor = deps.keyFor;
    var baseFor = deps.baseFor;
    var orModelsBody = deps.orModelsBody;
    var effortsIgnores = deps.effortsIgnores;
    var outilsIgnores = deps.outilsIgnores;
    var effortNvidia = deps.effortNvidia;
    var consigneFin = deps.consigneFin;
    var langueDemande = deps.langueDemande;
    var ajouterOutilsNatives = deps.ajouterOutilsNatives;
    var toolCallsVersBlocs = deps.toolCallsVersBlocs;
    var accumulerToolCalls = deps.accumulerToolCalls;
    var formaterToolCallsNatifs = deps.formaterToolCallsNatifs;
    var TRP = deps.TRP;
    var gestionPauses = deps.gestionPauses;
    var appelBorne = deps.appelBorne;
    var nettoyageCot = deps.nettoyageCot;
    var compterPost = deps.compterPost;
    var scoreModele = deps.scoreModele;
    var realFetch = deps.realFetch;
    var saturation = deps.saturation;
    var delaiBackoff = deps.delaiBackoff;

    function diagWarn(ctx, err) {
      try {
        if (typeof console !== 'undefined' && console.debug) {
          console.debug('[athena:api-model-call] ' + ctx + ':', err && err.message ? err.message : err);
        }
      } catch (_) {}
    }

    function enregistrerTelemetrie(rec) {
      try {
        if (typeof window === 'undefined') return;
        var ring = (window.__athenaTelemetry = Array.isArray(window.__athenaTelemetry) ? window.__athenaTelemetry : []);
        ring.push(rec);
        if (ring.length > 100) ring.splice(0, ring.length - 100);
      } catch (_) {}
    }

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
          c.max_tokens = (profTok && profTok.maxTokens) ? profTok.maxTokens : 8192;
        }
        var estReasoning = Boolean(entry && !entry._effortIgnore && !effortsIgnores[entry.id] && Array.isArray(entry.efforts) && entry.efforts.length > 0);
        if (pk === 'openrouter' && estReasoning) {
          var eOR = effortNvidia(entry, etReq);
          if (!c.reasoning) c.reasoning = { effort: eOR, exclude: false };
          else if (c.reasoning.enabled !== false && typeof c.reasoning.effort !== 'string') {
            c.reasoning.effort = eOR;
            if (c.reasoning.exclude === undefined) c.reasoning.exclude = false;
          }
        } else if ((pk === 'openai' || pk === 'xai' || pk === 'groq' || pk === 'gemini' || pk === 'cerebras' || pk === 'nvidia')
            && estReasoning) {
          if (typeof c.reasoning_effort !== 'string') c.reasoning_effort = effortNvidia(entry, etReq);
        }
        if (window.AthenaProviderAdapters && typeof window.AthenaProviderAdapters.applyPromptCaching === 'function') {
          window.AthenaProviderAdapters.applyPromptCaching(c, entry, pk, etReq && etReq._promptParts ? etReq._promptParts : null);
        } else if (pk === 'openrouter') {
          c.prompt_cache_key = 'athena:' + String(entry.model || entry.id || 'inconnu');
        }
        if (enFlux && !c.stream_options) c.stream_options = { include_usage: true };
        /* Ne retirer temperature que pour les modèles reasoning (§8.6-4) */
        if (estReasoning || (c.reasoning && c.reasoning.enabled !== false) || typeof c.reasoning_effort === 'string') {
          delete c.temperature;
        }
        if (liste) c.models = liste;
        else c.model = entry.model;
        try {
          var ms = (etReq && Array.isArray(etReq._nudgeMessages)) ? etReq._nudgeMessages : messages;
          var der = ms && ms.length ? ms[ms.length - 1] : null;
          if (der && der.role === 'user' && typeof der.content === 'string' && der.content.indexOf('<consigne>') < 0 && !(etReq && etReq._cacheStable)) {
            c.messages = ms.slice(0, -1).concat([{ role: 'user', content: der.content + '\n\n' + consigneFin(langueDemande(ms)) }]);
          } else {
            c.messages = ms;
          }
        } catch (eCons) { diagWarn('consigneFin', eCons); }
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
        if (typeof window !== 'undefined' && window.AthenaApiTools && typeof window.AthenaApiTools.parserToolCallsStructures === 'function' && appelsNT.length) {
          try { entry._structuredToolCalls = window.AthenaApiTools.parserToolCallsStructures(appelsNT); } catch (eSt) { diagWarn('structuredToolCalls', eSt); }
        }
        var blocsNT = toolCallsVersBlocs(appelsNT);
        if (blocsNT) contenu = (contenu ? contenu + '\n\n' : '') + blocsNT;
        var txt = contenu;
        if (!String(txt).trim()) {
          var eVide = new Error(entry.provider + ' : réponse vide' + (String(pensee).trim() ? ' (raisonnement seul, sans réponse)' : ''));
          if (String(pensee).trim()) eVide.raisonnementSeul = true;
          throw eVide;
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
          var ttft = Date.now() - tRequete;
          try { entry._ttfb = ttft; entry._statut = r.status; } catch (_) {}
          if (enFlux && r.ok && r.body) {
            return lireSSE(r, etReq).then(function (out) {
              var u = entry._usage || null;
              enregistrerTelemetrie({
                ts: Date.now(), provider: pk, model: entry._modeleReel || entry.model || entry.id,
                promptTok: (u && (u.prompt_tokens || u.input_tokens)) || 0,
                cachedTok: (u && u.prompt_tokens_details && u.prompt_tokens_details.cached_tokens) || 0,
                ttftMs: ttft, totalMs: Date.now() - tRequete,
                finishReason: entry._fin || null, ok: true,
              });
              return out;
            });
          }
          return r.text().then(function (t) {
            if (!r.ok) throw erreurHttp(r, t);
            var d = null;
            try { d = JSON.parse(t); } catch (eJson) { diagWarn('jsonParse', eJson); d = null; }
            var txt = nettoyageCot(texteDe(d));
            if (txt === null) throw new Error(entry.provider + ' : réponse = raisonnement visible (CoT vomi)');
            if (!txt || !String(txt).trim()) throw new Error(entry.provider + ' : réponse vide');
            var uJ = entry._usage || null;
            enregistrerTelemetrie({
              ts: Date.now(), provider: pk, model: entry._modeleReel || entry.model || entry.id,
              promptTok: (uJ && (uJ.prompt_tokens || uJ.input_tokens)) || 0,
              cachedTok: (uJ && uJ.prompt_tokens_details && uJ.prompt_tokens_details.cached_tokens) || 0,
              ttftMs: ttft, totalMs: Date.now() - tRequete,
              finishReason: entry._fin || null, ok: true,
            });
            return txt;
          });
        }, function (eErr) {
          if (courseTete) clearTimeout(courseTete);
          enregistrerTelemetrie({
            ts: Date.now(), provider: pk, model: entry.model || entry.id,
            promptTok: 0, cachedTok: 0, ttftMs: Date.now() - tRequete, totalMs: Date.now() - tRequete,
            finishReason: null, ok: false, error: String((eErr && eErr.message) || eErr || '').slice(0, 140),
          });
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
          if (err && err.raisonnementSeul && !(etReq && etReq._nudgeRaisonnement) && !(signal && signal.aborted)) {
            var nextEt = Object.assign({}, etReq || {}, {
              _nudgeRaisonnement: true,
              _nudgeMessages: messages.concat([{ role: 'user', content: 'Produis maintenant directement ta réponse finale ou ton appel d’outil.' }]),
            });
            return avecRetry(n + 1, liste, nextEt);
          }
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

    return { callModel: callModel };
  }

  var api = { creerAppelModele: creerAppelModele };
  if (typeof window !== 'undefined') /** @type {any} */ (window).AthenaApiModelCall = api;
  if (typeof root !== 'undefined' && root && (typeof window === 'undefined' || root !== window)) /** @type {any} */ (root).AthenaApiModelCall = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
