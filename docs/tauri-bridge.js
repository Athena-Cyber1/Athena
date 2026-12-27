/* ============================================================================
 * Athéna — Pont natif Rust / Tauri v2 (docs/tauri-bridge.js)
 * Détecte automatiquement le runtime desktop Tauri v2 et route les appels
 * /api/* locaux vers les commandes Rust IPC (zéro latence, zéro serveur Node).
 * ============================================================================ */
(function () {
  'use strict';

  function getTauriCore() {
    if (typeof window === 'undefined') return null;
    if (window.__TAURI__ && window.__TAURI__.core && typeof window.__TAURI__.core.invoke === 'function') {
      return window.__TAURI__.core;
    }
    if (window.__TAURI_INTERNALS__ && typeof window.__TAURI_INTERNALS__.invoke === 'function') {
      return { invoke: window.__TAURI_INTERNALS__.invoke.bind(window.__TAURI_INTERNALS__) };
    }
    return null;
  }

  function getTauriEvent() {
    if (typeof window === 'undefined') return null;
    if (window.__TAURI__ && window.__TAURI__.event && typeof window.__TAURI__.event.listen === 'function') {
      return window.__TAURI__.event;
    }
    return null;
  }

  var core = getTauriCore();
  var enabled = !!core;

  function jsonResp(data, status) {
    return new Response(JSON.stringify(data), {
      status: status || 200,
      headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
    });
  }

  function parseBody(body) {
    if (!body) return {};
    if (typeof body === 'object') return body;
    try { return JSON.parse(String(body)); } catch (_) { return {}; }
  }

  function parseQuery(url) {
    var q = {};
    var idx = url.indexOf('?');
    if (idx < 0) return q;
    var sp = new URLSearchParams(url.slice(idx + 1));
    sp.forEach(function (v, k) { q[k] = v; });
    return q;
  }

  async function invoke(cmd, args) {
    var c = getTauriCore();
    if (!c) throw new Error('Tauri runtime non disponible');
    return c.invoke(cmd, args || {});
  }

  async function listen(eventName, handler) {
    var ev = getTauriEvent();
    if (!ev) return function () {};
    return ev.listen(eventName, function (e) {
      try { handler(e && e.payload); } catch (_) {}
    });
  }

  var HANDLED = {
    '/api/health': true,
    '/api/exec': true,
    '/api/run': true,
    '/api/kill': true,
    '/api/read': true,
    '/api/read-raw': true,
    '/api/list': true,
    '/api/search-files': true,
    '/api/outline': true,
    '/api/multi-edit': true,
    '/api/repo-map': true,
    '/api/checkpoint-revert': true,
    '/api/write': true,
    '/api/patch': true,
    '/api/grep': true,
    '/api/folder-pick': true,
    '/api/memory': true,
    '/api/mcp': true,
    '/api/browser': true,
    '/api/storage-search': true,
  };

  function canHandle(path) {
    return enabled && !!HANDLED[path];
  }

  async function handle(url, method, rawBody) {
    var path = String(url || '').split('?')[0];
    var m = String(method || 'GET').toUpperCase();
    var q = parseQuery(url);
    var b = parseBody(rawBody);
    try {
      if (path === '/api/health') {
        var h = await invoke('athena_health');
        return jsonResp(Object.assign({
          degraded: false,
          latence_ms: 0,
          services: {
            chat: { ok: true, mode: 'tauri-rust' },
            agent: { ok: true, mode: 'tauri-rust' },
          },
        }, h));
      }
      if (path === '/api/exec' && m === 'POST') {
        var cmdTxt = String(b.commande || b.cmd || '');
        if (b.flux === true && getTauriEvent() && typeof ReadableStream !== 'undefined') {
          var sid = 'sh_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7);
          var enc = new TextEncoder();
          var stream = new ReadableStream({
            start: function (controller) {
              var unlisten = null;
              var closed = false;
              var pushLine = function (obj) {
                if (closed) return;
                try { controller.enqueue(enc.encode(JSON.stringify(obj) + '\n')); } catch (_) {}
              };
              var finish = function () {
                if (closed) return;
                closed = true;
                if (typeof unlisten === 'function') { try { unlisten(); } catch (_) {} }
                try { controller.close(); } catch (_) {}
              };
              listen('athena:shell-chunk', function (p) {
                if (!p || p.id !== sid) return;
                pushLine({ type: 'sortie', canal: p.canal === 'stderr' ? 'stderr' : 'stdout', texte: String(p.texte || '') });
              }).then(function (u) {
                unlisten = u;
                return invoke('athena_exec', {
                  commande: cmdTxt,
                  cwd: b.cwd || null,
                  timeoutMs: b.timeout_ms || null,
                  streamId: sid,
                });
              }).then(function (res) {
                pushLine(Object.assign({ type: 'fin', commande: cmdTxt }, res));
                finish();
              }).catch(function (err) {
                pushLine({
                  type: 'fin',
                  commande: cmdTxt,
                  ok: false,
                  code: 1,
                  stdout: '',
                  stderr: String(err && err.message || err),
                  duree_ms: 0,
                });
                finish();
              });
            },
          });
          return new Response(stream, {
            status: 200,
            headers: { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store' },
          });
        }
        var rExec = await invoke('athena_exec', {
          commande: cmdTxt,
          cwd: b.cwd || null,
          timeoutMs: b.timeout_ms || null,
          streamId: null,
        });
        return jsonResp(rExec);
      }
      if (path === '/api/run' && m === 'POST') {
        var rRun = await invoke('athena_run_file', {
          chemin: String(b.chemin || b.path || b.file || ''),
          test: b.test === true,
          cwd: b.cwd || null,
          timeoutMs: b.timeout_ms || null,
        });
        return jsonResp(rRun);
      }
      if (path === '/api/kill' && m === 'POST') {
        return jsonResp(await invoke('athena_kill'));
      }
      if (path === '/api/read' && m === 'GET') {
        return jsonResp(await invoke('athena_read', {
          chemin: q.chemin || '',
          debut: q.debut ? parseInt(q.debut, 10) : null,
          fin: q.fin ? parseInt(q.fin, 10) : null,
          cwd: q.cwd || null,
        }));
      }
      if (path === '/api/read-raw' && m === 'GET') {
        return jsonResp(await invoke('athena_read_binary', {
          chemin: q.chemin || '',
          cwd: q.cwd || null,
          maxBytes: q.max ? parseInt(q.max, 10) : null,
        }));
      }
      if (path === '/api/list' && m === 'GET') {
        return jsonResp(await invoke('athena_list', {
          chemin: q.chemin || '.',
          cwd: q.cwd || null,
        }));
      }
      if (path === '/api/search-files' && m === 'GET') {
        var hits = await invoke('athena_search_files', {
          query: q.q || q.query || '',
          cwd: q.cwd || null,
          limit: q.limit ? parseInt(q.limit, 10) : 60,
        });
        return jsonResp({ ok: true, entrees: hits });
      }
      if (path === '/api/outline' && m === 'GET') {
        return jsonResp(await invoke('athena_outline', {
          chemin: q.chemin || q.path || '',
          cwd: q.cwd || null,
        }));
      }
      if (path === '/api/multi-edit' && m === 'POST') {
        return jsonResp(await invoke('athena_multi_edit', {
          chemin: String(b.chemin || b.path || ''),
          edits: Array.isArray(b.edits) ? b.edits : [],
          cwd: b.cwd || null,
        }));
      }
      if (path === '/api/repo-map' && m === 'GET') {
        return jsonResp(await invoke('athena_repo_map', {
          cwd: q.cwd || null,
          force: q.force === '1' || q.force === 'true',
        }));
      }
      if (path === '/api/checkpoint-revert' && m === 'POST') {
        return jsonResp(await invoke('athena_checkpoint_revert', {
          chemin: String(b.chemin || b.path || ''),
          cwd: b.cwd || null,
        }));
      }
      if (path === '/api/storage-search' && m === 'GET') {
        var hitsS = await invoke('storage_search_conversations', {
          query: q.q || q.query || '',
          limit: q.limit ? parseInt(q.limit, 10) : 15,
        });
        return jsonResp({ ok: true, resultats: hitsS });
      }
      if (path === '/api/mcp') {
        if (m === 'GET') {
          var srv = q.server || q.serveur || '';
          if (srv) {
            var toolsRes = await invoke('mcp_list_tools', { server: srv, cwd: q.cwd || null });
            return jsonResp({ ok: true, server: srv, result: toolsRes });
          }
          var servers = await invoke('mcp_list_servers', { cwd: q.cwd || null });
          return jsonResp({ ok: true, serveurs: servers });
        }
        if (m === 'POST') {
          var callRes = await invoke('mcp_call_tool', {
            server: String(b.server || b.serveur || ''),
            tool: String(b.tool || b.outil || ''),
            arguments: b.arguments || b.args || {},
            cwd: b.cwd || null,
          });
          return jsonResp({ ok: true, result: callRes });
        }
      }
      if (path === '/api/write' && m === 'POST') {
        return jsonResp(await invoke('athena_write', {
          chemin: String(b.chemin || b.path || ''),
          contenu: String(b.contenu != null ? b.contenu : (b.content || '')),
          dossier: b.dossier || b.cwd || null,
        }));
      }
      if (path === '/api/patch' && m === 'POST') {
        return jsonResp(await invoke('athena_patch', {
          chemin: String(b.chemin || b.path || ''),
          blocs: Array.isArray(b.blocs) ? b.blocs : null,
          ancien: b.ancien != null ? b.ancien : (b.old != null ? b.old : (b.recherche != null ? b.recherche : null)),
          nouveau: b.nouveau != null ? b.nouveau : (b.new != null ? b.new : (b.remplacement != null ? b.remplacement : null)),
          dossier: b.dossier || b.cwd || null,
        }));
      }
      if (path === '/api/grep' && m === 'POST') {
        return jsonResp(await invoke('athena_grep', {
          motif: String(b.motif || b.pattern || ''),
          chemin: b.chemin || '.',
          cwd: b.cwd || null,
          maxOccurrences: b.max_occurrences ? parseInt(b.max_occurrences, 10) : null,
        }));
      }
      if (path === '/api/folder-pick' && m === 'POST') {
        return jsonResp(await invoke('athena_pick_folder', {
          action: b.action || null,
          dossier: b.dossier || null,
        }));
      }
      if (path === '/api/browser') {
        if (m === 'GET') {
          return jsonResp({
            ok: true,
            navigateur: 'pret',
            nav_moteur: 'WebView2',
            nav_version: 'natif',
            nav_pret: true,
          });
        }
        if (m === 'POST') {
          var act = String(b.action || '').trim();
          var arg = String(b.arg || '').trim();
          if (act === 'ouvrir' && arg) {
            await ensureBrowserTabVisible();
            var rectA = getBrowserRect();
            var cwdNav = (typeof window !== 'undefined' && typeof window.athenaDossierActif === 'function')
              ? (window.athenaDossierActif() || null) : null;
            var resOpen = await invoke('browser_open', {
              url: arg,
              x: rectA ? rectA.x : 0,
              y: rectA ? rectA.y : 0,
              w: rectA ? rectA.w : 0,
              h: rectA ? rectA.h : 0,
              visible: Boolean(rectA && isBrowserPanelVisible()),
              cwd: cwdNav,
            });
            browserActive = true;
            bindBrowserSync();
            setTimeout(syncEmbeddedBrowser, 80);
            /* Render-Check léger : installe le capteur d'erreurs JS et renvoie titre + erreurs éventuelles en 1 tour */
            var rcInfo = '';
            try {
              await new Promise(function (r) { setTimeout(r, 450); });
              var rcScript = '(function(){'
                + 'if(!window.__athenaConsoleErrs){window.__athenaConsoleErrs=[];'
                + '  var oe=console.error;console.error=function(){try{window.__athenaConsoleErrs.push(Array.from(arguments).map(String).join(" ").slice(0,200));}catch(_){}return oe.apply(console,arguments);};'
                + '  window.addEventListener("error",function(e){window.__athenaConsoleErrs.push("Uncaught: "+(e.message||"error"));});'
                + '  window.addEventListener("unhandledrejection",function(e){window.__athenaConsoleErrs.push("Promise: "+String(e.reason||"rejection"));});'
                + '}'
                + 'return {titre:document.title||"",url:location.href,erreurs:(window.__athenaConsoleErrs||[]).slice(-6),canvas:document.querySelectorAll("canvas").length};'
                + '})()';
              var rc = await invoke('browser_eval_json', { script: rcScript }).catch(function () { return null; });
              if (rc && typeof rc === 'object') {
                rcInfo = 'Page ouverte : ' + (rc.url || (resOpen && resOpen.url) || arg)
                  + (rc.titre ? (' · Titre : ' + rc.titre) : '')
                  + (rc.canvas ? (' · Canvas : ' + rc.canvas) : '')
                  + (rc.erreurs && rc.erreurs.length ? ('\nErreurs console détectées :\n- ' + rc.erreurs.join('\n- ')) : ' · Console JS : 0 erreur');
              }
            } catch (_) {}
            return jsonResp(Object.assign({ navigateur: 'pret', action: 'ouvrir', sortie: rcInfo || undefined }, resOpen));
          }
          if (act === 'snapshot') {
            var snapScript = '(function(){'
              + 'var els=Array.from(document.querySelectorAll("a[href],button,input,textarea,select,[role=button],[role=link],h1,h2,h3"));'
              + 'var lines=[];var idx=0;'
              + 'for(var i=0;i<els.length&&idx<140;i++){'
              + '  var el=els[i];var r=el.getBoundingClientRect();'
              + '  if(r.width<2||r.height<2) continue;'
              + '  var tag=el.tagName.toLowerCase();'
              + '  var txt=(el.innerText||el.value||el.getAttribute("aria-label")||el.getAttribute("placeholder")||el.getAttribute("title")||"").replace(/\\s+/g," ").trim().slice(0,120);'
              + '  if(!txt&&tag!=="input"&&tag!=="textarea"&&tag!=="select") continue;'
              + '  idx++;var ref="e"+idx;el.setAttribute("data-athena-ref",ref);'
              + '  var extra=tag==="a"&&el.href?(" -> "+el.href.slice(0,120)):"";'
              + '  lines.push("["+ref+"] <"+tag+"> "+txt+extra);'
              + '}'
              + 'var rawTxt=(document.body&&(document.body.innerText||document.body.textContent))||"";'
              + 'var bodyTxt=rawTxt.replace(/\\n{3,}/g,"\\n\\n").trim().slice(0,8000);'
              + 'return {ready:document.readyState,url:location.href,titre:document.title||"",elements:lines.join("\\n"),texte:bodyTxt};'
              + '})()';
            var snap = null;
            for (var sTry = 0; sTry < 16; sTry++) {
              snap = await invoke('browser_eval_json', { script: snapScript });
              if (snap && typeof snap === 'object' && (snap.elements || snap.texte) && (snap.ready === 'complete' || sTry >= 3)) break;
              await new Promise(function (r) { setTimeout(r, 350); });
            }
            var snapTxt = (snap && typeof snap === 'object')
              ? ('URL: ' + (snap.url || '') + '\nTitre: ' + (snap.titre || '')
                + (snap.elements ? '\n\nÉléments interactifs :\n' + snap.elements : '')
                + (snap.texte ? '\n\nTexte visible :\n' + snap.texte : ''))
              : String(snap || '');
            return jsonResp({
              ok: true,
              navigateur: 'pret',
              action: 'snapshot',
              url: snap && snap.url ? snap.url : '',
              titre: snap && snap.titre ? snap.titre : '',
              snapshot: snapTxt || '(page vide ou encore en chargement)',
            });
          }
          if (act === 'texte') {
            var txtScript = '(function(){var t=(document.body&&(document.body.innerText||document.body.textContent))||"";return {ready:document.readyState,url:location.href,titre:document.title||"",texte:t.replace(/\\n{3,}/g,"\\n\\n").trim().slice(0,24000)};})()';
            var txtRes = null;
            for (var tTry = 0; tTry < 16; tTry++) {
              txtRes = await invoke('browser_eval_json', { script: txtScript });
              if (txtRes && typeof txtRes === 'object' && txtRes.texte && (txtRes.ready === 'complete' || tTry >= 3)) break;
              await new Promise(function (r) { setTimeout(r, 350); });
            }
            return jsonResp({
              ok: true,
              navigateur: 'pret',
              action: 'texte',
              url: txtRes && txtRes.url ? txtRes.url : '',
              titre: txtRes && txtRes.titre ? txtRes.titre : '',
              texte: (txtRes && txtRes.texte) ? txtRes.texte : '(aucun texte visible sur la page)',
            });
          }
          if (act === 'html') {
            var htmlScript = '(function(){return {url:location.href,titre:document.title||"",html:(document.documentElement?document.documentElement.outerHTML:"").slice(0,32000)};})()';
            var htmlRes = await invoke('browser_eval_json', { script: htmlScript });
            return jsonResp({
              ok: true,
              navigateur: 'pret',
              action: 'html',
              url: htmlRes && htmlRes.url ? htmlRes.url : '',
              titre: htmlRes && htmlRes.titre ? htmlRes.titre : '',
              html: (htmlRes && htmlRes.html) ? htmlRes.html : '',
            });
          }
          if (act === 'cliquer' && arg) {
            var clkScript = '(function(a){'
              + 'var el=document.querySelector("[data-athena-ref="+JSON.stringify(a)+"]")||document.querySelector(a);'
              + 'if(!el){var all=Array.from(document.querySelectorAll("a,button,[role=button]"));el=all.find(function(x){return (x.innerText||"").toLowerCase().indexOf(a.toLowerCase())>=0;});}'
              + 'if(!el) return {ok:false,erreur:"Élément introuvable : "+a};'
              + 'el.scrollIntoView({block:"center"});el.click();'
              + 'return {ok:true,sortie:"Cliqué sur "+(el.innerText||el.tagName).trim().slice(0,80),url:location.href};'
              + '})(' + JSON.stringify(arg) + ')';
            var clkRes = await invoke('browser_eval_json', { script: clkScript });
            return jsonResp(Object.assign({ ok: true, navigateur: 'pret', action: 'cliquer' }, clkRes || {}));
          }
          if (act === 'taper' && arg) {
            var spIdx = arg.indexOf(' ');
            var refT = spIdx > 0 ? arg.slice(0, spIdx).trim() : '';
            var valT = spIdx > 0 ? arg.slice(spIdx + 1) : arg;
            var tapScript = '(function(ref,val){'
              + 'var el=(ref?document.querySelector("[data-athena-ref="+JSON.stringify(ref)+"]"):null)||document.activeElement||document.querySelector("input,textarea");'
              + 'if(!el) return {ok:false,erreur:"Champ de saisie introuvable"};'
              + 'el.focus();if("value" in el){el.value=val;el.dispatchEvent(new Event("input",{bubbles:true}));el.dispatchEvent(new Event("change",{bubbles:true}));}'
              + 'return {ok:true,sortie:"Saisi dans "+(el.name||el.id||el.tagName)};'
              + '})(' + JSON.stringify(refT) + ',' + JSON.stringify(valT) + ')';
            var tapRes = await invoke('browser_eval_json', { script: tapScript });
            return jsonResp(Object.assign({ ok: true, navigateur: 'pret', action: 'taper' }, tapRes || {}));
          }
          if (act === 'defiler' || act === 'scroller') {
            var partsD = String(arg || '0,600').split(/[,\s]+/);
            var dx = parseInt(partsD[0], 10) || 0;
            var dy = parseInt(partsD[1], 10) || 600;
            var scrRes = await invoke('browser_eval_json', {
              script: '(function(){window.scrollBy(' + dx + ',' + dy + ');return {ok:true,sortie:"Défilé ("+Math.round(window.scrollX)+","+Math.round(window.scrollY)+")"};})()',
            });
            return jsonResp(Object.assign({ ok: true, navigateur: 'pret', action: act }, scrRes || {}));
          }
          if (act === 'capture' || act === 'capturer') {
            var capRes = await invoke('browser_capture');
            return jsonResp(Object.assign({ ok: true, navigateur: 'pret', action: 'capture' }, capRes || {}));
          }
          if (act === 'inspect' || act === 'inspecter') {
            var inspScript = '(function(){'
              + 'if(!window.__athenaConsoleErrs){window.__athenaConsoleErrs=[];'
              + '  var origErr=console.error;console.error=function(){try{window.__athenaConsoleErrs.push(Array.from(arguments).map(String).join(" ").slice(0,220));}catch(_){}return origErr.apply(console,arguments);};'
              + '  window.addEventListener("error",function(e){window.__athenaConsoleErrs.push("Uncaught: "+(e.message||"error"));});'
              + '  window.addEventListener("unhandledrejection",function(e){window.__athenaConsoleErrs.push("Promise: "+String(e.reason||"rejection"));});'
              + '}'
              + 'var ovX=document.documentElement.scrollWidth>window.innerWidth+2;'
              + 'var bodyTxt=(document.body&&(document.body.innerText||"")).replace(/\\s+/g," ").trim().slice(0,3000);'
              + 'return {url:location.href,titre:document.title||"",viewport:window.innerWidth+"x"+window.innerHeight,overflow_x:ovX,erreurs_console:(window.__athenaConsoleErrs||[]).slice(-15),texte:bodyTxt};'
              + '})()';
            var inspDom = await invoke('browser_eval_json', { script: inspScript }).catch(function () { return {}; });
            var inspCap = await invoke('browser_capture').catch(function () { return null; });
            var resume = 'URL: ' + (inspDom.url || '') + '\nTitre: ' + (inspDom.titre || '')
              + '\nViewport: ' + (inspDom.viewport || '') + (inspDom.overflow_x ? ' (ATTENTION: débordement horizontal CSS détecté)' : ' (pas de débordement X)')
              + (inspDom.erreurs_console && inspDom.erreurs_console.length ? ('\nErreurs console:\n- ' + inspDom.erreurs_console.join('\n- ')) : '\nErreurs console: aucune')
              + (inspDom.texte ? ('\n\nExtrait texte:\n' + inspDom.texte) : '');
            return jsonResp({
              ok: true,
              navigateur: 'pret',
              action: 'inspect',
              url: inspDom.url || '',
              titre: inspDom.titre || '',
              snapshot: resume,
              image_data_url: inspCap && inspCap.image_data_url ? inspCap.image_data_url : null,
            });
          }
          if (act === 'retour' || act === 'suivant' || act === 'recharger') {
            await invoke('browser_nav', { action: act });
            return jsonResp({ ok: true, navigateur: 'pret', action: act, sortie: 'Action ' + act + ' effectuée' });
          }
          if (act === 'fermer') {
            await invoke('browser_close');
            return jsonResp({ ok: true, navigateur: 'inactif', action: 'fermer', sortie: 'Navigateur fermé' });
          }
          if (act === 'js' && arg) {
            var jsRes = await invoke('browser_eval_json', { script: arg });
            return jsonResp({
              ok: true,
              navigateur: 'pret',
              action: 'js',
              sortie: typeof jsRes === 'string' ? jsRes : JSON.stringify(jsRes),
            });
          }
          return jsonResp({ ok: true, navigateur: 'pret', action: act, sortie: 'Action ' + act + ' exécutée' });
        }
      }
      if (path === '/api/memory') {
        if (m === 'GET') {
          return jsonResp(await invoke('memory_read', { cwd: q.cwd || null }));
        }
        if (m === 'POST') {
          return jsonResp(await invoke('memory_write', {
            cwd: b.cwd || null,
            contenu: String(b.contenu != null ? b.contenu : ''),
          }));
        }
      }
      return jsonResp({ ok: false, erreur: 'Route Tauri non gérée' }, 404);
    } catch (err) {
      return jsonResp({ ok: false, erreur: String(err && err.message ? err.message : err) }, 500);
    }
  }

  var browserActive = false;
  var browserSyncBound = false;
  var browserDragging = false;

  function getBrowserRect() {
    var rside = document.getElementById('sidebar-droite');
    var nav = document.getElementById('hud-navigateur');
    var el = document.getElementById('navigateur-corps');
    if (!el || !rside || rside.hidden || !nav || nav.hidden) return null;
    var r = el.getBoundingClientRect();
    /* Jamais de coordonnées factices à (0, 0) si le conteneur est masqué ou non encore layouté. */
    if (!r || r.width < 90 || r.height < 90) return null;
    /* Laisse 8 px libres sur le bord gauche pour que la poignée de redimensionnement
       #navigateur-bord reste TOUJOURS cliquable dans le HWND principal (hors SetWindowRgn). */
    var insetLeft = 8;
    return {
      x: Math.max(0, Math.round(r.left + insetLeft)),
      y: Math.max(0, Math.round(r.top)),
      w: Math.max(80, Math.round(r.width - insetLeft)),
      h: Math.max(80, Math.round(r.height)),
    };
  }

  function isBrowserPanelVisible() {
    if (browserDragging) return false;
    var rside = document.getElementById('sidebar-droite');
    var nav = document.getElementById('hud-navigateur');
    var hasModal = !!document.querySelector('.bui-settings-backdrop, .athena-modal-overlay, #panneau-fichiers:not([hidden])');
    if (!rside || rside.hidden || !nav || nav.hidden || hasModal) return false;
    var el = document.getElementById('navigateur-corps');
    if (!el) return false;
    var r = el.getBoundingClientRect();
    return Boolean(r && r.width >= 90 && r.height >= 90);
  }

  async function ensureBrowserTabVisible() {
    if (isBrowserPanelVisible()) return true;
    try {
      var btnNav = document.getElementById('btn-navigateur');
      if (btnNav) btnNav.click();
    } catch (_) {}
    /* Laisse le navigateur calculer le layout CSS de la sidebar droite (2 frames). */
    await new Promise(function (res) {
      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(function () { requestAnimationFrame(res); });
      } else {
        setTimeout(res, 40);
      }
    });
    return isBrowserPanelVisible();
  }

  function syncEmbeddedBrowser() {
    if (!enabled || !browserActive) return;
    var rect = getBrowserRect();
    var vis = Boolean(rect && isBrowserPanelVisible());
    if (vis && rect) {
      invoke('browser_set_bounds', rect).catch(function () {});
      invoke('browser_set_visible', { visible: true }).catch(function () {});
    } else {
      invoke('browser_set_visible', { visible: false }).catch(function () {});
    }
  }

  function bindBrowserSync() {
    if (!enabled || browserSyncBound || typeof document === 'undefined') return;
    browserSyncBound = true;
    var corps = document.getElementById('navigateur-corps');
    if (corps && typeof ResizeObserver === 'function') {
      new ResizeObserver(function () { syncEmbeddedBrowser(); }).observe(corps);
    }
    window.addEventListener('resize', syncEmbeddedBrowser);
    var rside = document.getElementById('sidebar-droite');
    var nav = document.getElementById('hud-navigateur');
    var fexp = document.getElementById('panneau-fichiers');
    var obs = new MutationObserver(function () { syncEmbeddedBrowser(); });
    [rside, nav, fexp].forEach(function (el) {
      if (el) obs.observe(el, { attributes: true, attributeFilter: ['hidden', 'class', 'style'] });
    });
    if (document.body) {
      new MutationObserver(function () { syncEmbeddedBrowser(); }).observe(document.body, { childList: true });
    }
    listen('athena:browser-url', function (payload) {
      if (!payload || !payload.url) return;
      var inp = document.getElementById('navigateur-url');
      if (inp && document.activeElement !== inp) inp.value = payload.url;
    });
  }

  window.AthenaTauri = {
    enabled: enabled,
    invoke: invoke,
    listen: listen,
    canHandle: canHandle,
    handle: handle,
    openNativeBrowser: async function (url) {
      bindBrowserSync();
      await ensureBrowserTabVisible();
      var rect = getBrowserRect();
      var cwdNav = (typeof window !== 'undefined' && typeof window.athenaDossierActif === 'function')
        ? (window.athenaDossierActif() || null) : null;
      browserActive = true;
      var res = await invoke('browser_open', {
        url: String(url || ''),
        x: rect ? rect.x : 0,
        y: rect ? rect.y : 0,
        w: rect ? rect.w : 0,
        h: rect ? rect.h : 0,
        visible: Boolean(rect && isBrowserPanelVisible()),
        cwd: cwdNav,
      });
      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(function () { syncEmbeddedBrowser(); });
      }
      setTimeout(syncEmbeddedBrowser, 120);
      return res;
    },
    setBrowserVisible: function (visible) {
      if (!browserActive) return Promise.resolve(false);
      return invoke('browser_set_visible', { visible: !!visible });
    },
    navBrowser: function (action) {
      return invoke('browser_nav', { action: String(action || '') });
    },
    closeNativeBrowser: function () {
      browserActive = false;
      return invoke('browser_close');
    },
    setBrowserDragging: function (dragging) {
      browserDragging = !!dragging;
      syncEmbeddedBrowser();
    },
    syncBrowserBounds: syncEmbeddedBrowser,
    isBrowserActive: function () { return browserActive; },
    storage: {
      saveConversations: function (payload) {
        return invoke('storage_save_conversations', { payload: String(payload || '') });
      },
      loadConversations: function () {
        return invoke('storage_load_conversations');
      },
      searchConversations: function (query, limit) {
        return invoke('storage_search_conversations', { query: String(query || ''), limit: limit || 15 });
      },
      saveAttachment: function (fileId, contenu) {
        return invoke('storage_save_attachment', { fileId: String(fileId || ''), contenu: String(contenu || '') });
      },
      loadAttachment: function (fileId) {
        return invoke('storage_load_attachment', { fileId: String(fileId || '') });
      },
    },
    mcp: {
      listServers: function (cwd) { return invoke('mcp_list_servers', { cwd: cwd || null }); },
      listTools: function (server, cwd) { return invoke('mcp_list_tools', { server: String(server || ''), cwd: cwd || null }); },
      callTool: function (server, tool, args, cwd) {
        return invoke('mcp_call_tool', { server: String(server || ''), tool: String(tool || ''), arguments: args || {}, cwd: cwd || null });
      },
    },
    pty: {
      spawn: function (cwd, cols, rows) {
        return invoke('pty_spawn', { cwd: cwd || null, cols: cols || 100, rows: rows || 28 });
      },
      write: function (id, data) {
        return invoke('pty_write', { id: id, data: String(data || '') });
      },
      resize: function (id, cols, rows) {
        return invoke('pty_resize', { id: id, cols: cols, rows: rows });
      },
      kill: function (id) {
        return invoke('pty_kill', { id: id });
      },
      onData: function (cb) { return listen('athena:pty-data', cb); },
      onExit: function (cb) { return listen('athena:pty-exit', cb); },
    },
    bg: {
      spawn: function (label, commande, cwd, timeoutMs) {
        return invoke('bg_spawn', {
          label: label || null,
          commande: String(commande || ''),
          cwd: cwd || null,
          timeoutMs: timeoutMs || null,
        });
      },
      list: function () { return invoke('bg_list'); },
      cancel: function (id) { return invoke('bg_cancel', { id: id }); },
      onUpdate: function (cb) { return listen('athena:task-update', cb); },
    },
  };

  if (enabled && typeof document !== 'undefined') {
    document.documentElement.dataset.runtime = 'tauri-rust';
  }
})();
