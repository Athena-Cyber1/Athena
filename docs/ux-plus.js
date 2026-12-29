/* ============================================================================
 * Athéna — ux-plus.js (composeur respirant, paste image, drag&drop global,
 * rappel bas de fil, erreurs actionnables, diff inline, santé stack
 * /api/health, menu Outils, accueil Hero, et client runs /api/runs + HITL).
 *
 * Zéro dépendance externe, 100 % DOM sûr (textContent uniquement, zéro XSS),
 * compatible GitHub Pages, stack local Next et tests jsdom.
 * ========================================================================== */
(function () {
  'use strict';
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  if (window.__athenaUxPlusInit) return;
  window.__athenaUxPlusInit = true;

  var CLE_RUN_ACTIF = 'athena_active_run';
  var EST_STACK_LOCAL = /^(localhost|127\.0\.0\.1)$/i.test(location.hostname) && location.port === '3000';

  function el(tag, cls, txt) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (txt != null) n.textContent = String(txt);
    return n;
  }

  function norm(s) {
    return String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  }

  /* ---- 1. Rendu Diff unifié sûr (zéro innerHTML) ------------------------- */
  function rendreDiff(diffTexte, titre) {
    var wrap = el('div', 'diff-bloc');
    if (titre) {
      var head = el('div', 'diff-tete', titre);
      wrap.appendChild(head);
    }
    var pre = el('pre', 'diff-corps');
    var lignes = String(diffTexte || '').split(/\r?\n/);
    for (var i = 0; i < lignes.length; i++) {
      var l = lignes[i];
      var cls = 'diff-ligne';
      if (l.startsWith('+++') || l.startsWith('---') || l.startsWith('@@')) cls += ' diff-meta';
      else if (l.startsWith('+')) cls += ' diff-ajout';
      else if (l.startsWith('-')) cls += ' diff-supp';
      pre.appendChild(el('span', cls, l + '\n'));
    }
    wrap.appendChild(pre);
    return wrap;
  }

  /* ---- 2. Client /api/runs reprenable + /api/patch ----------------------- */
  function lireRunActif() {
    try {
      var raw = sessionStorage.getItem(CLE_RUN_ACTIF);
      return raw ? JSON.parse(raw) : null;
    } catch (_) { return null; }
  }
  function sauverRunActif(obj) {
    try {
      if (!obj) sessionStorage.removeItem(CLE_RUN_ACTIF);
      else sessionStorage.setItem(CLE_RUN_ACTIF, JSON.stringify(obj));
    } catch (_) {}
  }

  async function demarrerRun(payload) {
    var r = await fetch('/api/runs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload || {}),
    });
    var data = await r.json().catch(function () { return {}; });
    if (r.ok && data.run_id) {
      sauverRunActif({ run_id: data.run_id, fil_id: data.fil_id || '', seq: 0, ts: Date.now() });
    }
    return { ok: r.ok, status: r.status, data: data };
  }

  async function annulerRun(runId) {
    if (!runId) return { ok: false, status: 400 };
    var r = await fetch('/api/runs/' + encodeURIComponent(runId) + '/cancel', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
    });
    var data = await r.json().catch(function () { return {}; });
    if (r.ok) sauverRunActif(null);
    return { ok: r.ok, status: r.status, data: data };
  }

  async function approuverRun(runId, approvalId, decision, payload) {
    var r = await fetch('/api/runs/' + encodeURIComponent(runId) + '/approve', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ approval_id: approvalId, decision: decision, payload: payload || undefined }),
    });
    var data = await r.json().catch(function () { return {}; });
    return { ok: r.ok, status: r.status, data: data };
  }

  async function reprendreRun(runId, afterSeq, handlers, signal) {
    var seq = Number(afterSeq || 0);
    var url = '/api/runs/' + encodeURIComponent(runId) + '/events?after=' + seq;
    var r = await fetch(url, {
      method: 'GET',
      headers: seq > 0 ? { 'Last-Event-ID': String(seq) } : {},
      signal: signal,
    });
    if (!r.ok || !r.body) return { ok: false, status: r.status };
    var reader = r.body.getReader();
    var dec = new TextDecoder();
    var buf = '';
    var evtType = 'message';
    var evtId = seq;
    for (;;) {
      var step = await reader.read();
      if (step.done) break;
      buf += dec.decode(step.value, { stream: true });
      var blocs = buf.split('\n\n');
      buf = blocs.pop() || '';
      for (var i = 0; i < blocs.length; i++) {
        var lines = blocs[i].split(/\r?\n/);
        var dataLines = [];
        evtType = 'message';
        for (var j = 0; j < lines.length; j++) {
          var line = lines[j];
          if (line.startsWith('id:')) {
            var n = parseInt(line.slice(3).trim(), 10);
            if (!isNaN(n)) evtId = n;
          } else if (line.startsWith('event:')) {
            evtType = line.slice(6).trim();
          } else if (line.startsWith('data:')) {
            dataLines.push(line.slice(5).trim());
          }
        }
        if (!dataLines.length) continue;
        var parsed = null;
        try { parsed = JSON.parse(dataLines.join('\n')); } catch (_) { continue; }
        var actif = lireRunActif();
        if (actif && actif.run_id === runId) {
          actif.seq = evtId;
          sauverRunActif(actif);
        }
        if (handlers && typeof handlers.onEvent === 'function') handlers.onEvent(evtType, parsed, evtId);
        if (evtType === 'token' && handlers && typeof handlers.onToken === 'function') handlers.onToken(parsed.texte || '', parsed);
        if (evtType === 'approval.required' && handlers && typeof handlers.onApproval === 'function') handlers.onApproval(parsed);
        if (evtType === 'final' || evtType === 'error' || evtType === 'cancelled') {
          sauverRunActif(null);
          if (handlers && typeof handlers.onEnd === 'function') handlers.onEnd(evtType, parsed);
        }
      }
    }
    return { ok: true, status: 200, lastSeq: evtId };
  }

  async function appliquerPatch(payload) {
    var body = Object.assign({}, payload || {});
    var r = await fetch('/api/patch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    var data = await r.json().catch(function () { return {}; });
    return { ok: r.ok, status: r.status, data: data };
  }

  async function batchLecture(requetes) {
    var r = await fetch('/api/batch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ requetes: Array.isArray(requetes) ? requetes : [] }),
    });
    var data = await r.json().catch(function () { return {}; });
    return { ok: r.ok, status: r.status, data: data };
  }

  window.AthenaRuns = {
    demarrerRun: demarrerRun,
    reprendreRun: reprendreRun,
    annulerRun: annulerRun,
    approuverRun: approuverRun,
    appliquerPatch: appliquerPatch,
    batchLecture: batchLecture,
    lireRunActif: lireRunActif,
  };

  function cliquerSiPresent(id) {
    var n = document.getElementById(id);
    if (n && typeof n.click === 'function') n.click();
  }

  /* ---- 4. Composeur respirant + Paste image + Drag & Drop global --------- */
  function brancherComposeur() {
    var saisie = document.getElementById('saisie');
    if (!saisie) return;

    function ajusterHauteur() {
      if (saisie.tagName !== 'TEXTAREA') return;
      saisie.style.height = 'auto';
      var maxH = 220;
      var h = Math.min(maxH, Math.max(24, saisie.scrollHeight || 24));
      saisie.style.height = h + 'px';
      saisie.style.overflowY = (saisie.scrollHeight || 0) > maxH ? 'auto' : 'hidden';
    }
    saisie.addEventListener('input', ajusterHauteur);
    ajusterHauteur();

    /* Coller une image depuis le presse-papiers → pipeline pièces jointes. */
    saisie.addEventListener('paste', function (e) {
      var items = e.clipboardData && e.clipboardData.items;
      if (!items) return;
      var fichiers = [];
      for (var i = 0; i < items.length; i++) {
        if (items[i].kind === 'file' && /^image\//i.test(items[i].type)) {
          var f = items[i].getAsFile();
          if (f) fichiers.push(f);
        }
      }
      if (!fichiers.length) return;
      injecterFichiers(fichiers);
    });

    /* Drag & Drop pleine fenêtre. */
    var voileDrop = el('div', 'drop-voile');
    voileDrop.hidden = true;
    voileDrop.appendChild(el('div', 'drop-carte', 'Déposez vos fichiers pour les joindre à la discussion'));
    document.body.appendChild(voileDrop);

    var dragProfondeur = 0;
    window.addEventListener('dragenter', function (e) {
      if (!e.dataTransfer || !e.dataTransfer.types || Array.prototype.indexOf.call(e.dataTransfer.types, 'Files') < 0) return;
      dragProfondeur += 1;
      voileDrop.hidden = false;
    });
    window.addEventListener('dragover', function (e) {
      if (!voileDrop.hidden) e.preventDefault();
    });
    window.addEventListener('dragleave', function () {
      dragProfondeur = Math.max(0, dragProfondeur - 1);
      if (dragProfondeur === 0) voileDrop.hidden = true;
    });
    window.addEventListener('drop', function (e) {
      if (voileDrop.hidden) return;
      e.preventDefault();
      dragProfondeur = 0;
      voileDrop.hidden = true;
      var files = e.dataTransfer && e.dataTransfer.files;
      if (files && files.length) injecterFichiers(Array.prototype.slice.call(files));
    });
  }

  function injecterFichiers(liste) {
    var input = document.getElementById('fichier-input') || document.querySelector('input[type="file"]');
    if (!input || typeof DataTransfer === 'undefined') return;
    try {
      var dt = new DataTransfer();
      for (var i = 0; i < liste.length; i++) dt.items.add(liste[i]);
      input.files = dt.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
    } catch (_) {}
  }

  /* ---- 5. Rappel « ↓ Retour en bas » + Erreurs actionnables -------------- */
  function brancherFil() {
    var msgs = document.getElementById('msgs');
    if (!msgs) return;
    var conteneur = msgs.parentElement || msgs;

    var btnBas = el('button', 'btn-bas-fil', '↓ Retour en bas');
    btnBas.id = 'btn-bas-fil';
    btnBas.type = 'button';
    btnBas.hidden = true;
    btnBas.setAttribute('aria-label', 'Revenir en bas de la discussion');
    btnBas.addEventListener('click', function () {
      conteneur.scrollTop = conteneur.scrollHeight;
      msgs.scrollTop = msgs.scrollHeight;
      btnBas.hidden = true;
    });
    var hostBas = document.querySelector('main.chat-shell') || document.body;
    hostBas.appendChild(btnBas);

    var rafBas = 0;
    function planifierMajBas() {
      if (rafBas) return;
      rafBas = requestAnimationFrame(function () {
        rafBas = 0;
        var cible = conteneur.scrollHeight > conteneur.clientHeight + 20 ? conteneur : msgs;
        var distance = cible.scrollHeight - cible.scrollTop - cible.clientHeight;
        btnBas.hidden = !(distance > 180);
      });
    }
    conteneur.addEventListener('scroll', planifierMajBas, { passive: true });
    msgs.addEventListener('scroll', planifierMajBas, { passive: true });

    /* Enrichit les bulles d'erreur avec Configurer clé API (si 401), Réessayer + Copier diagnostic. */
    function enrichirErreurs() {
      var bulles = msgs.querySelectorAll('.row.bot .bubble, .row.bot .bulle, .row.assistant .bubble, .row.assistant .bulle');
      for (var i = 0; i < bulles.length; i++) {
        var b = bulles[i];
        if (b.dataset.errEnrichi) continue;
        var txt = (b.textContent || '').trim();
        var estErreur = b.classList.contains('erreur') || /^Échec (?:du modèle|des modèles)|^Erreur\s*:|indisponible\.\s*$/i.test(txt);
        if (!estErreur) continue;
        b.dataset.errEnrichi = '1';
        var barre = el('div', 'err-actions');
        if (/401|403|unauthorized|clé api|api key|auth/i.test(txt)) {
          var btnCle = el('button', 'err-btn err-btn-primary', 'Configurer la clé API');
          btnCle.type = 'button';
          btnCle.addEventListener('click', function () {
            if (typeof window.afficherParametres === 'function') {
              window.afficherParametres('Clés API');
            } else {
              var openCompte = document.getElementById('ouvrir-compte');
              if (openCompte) openCompte.click();
              setTimeout(function () {
                var pref = document.getElementById('preferences-compte');
                if (pref) pref.click();
                setTimeout(function () {
                  var tab = document.querySelector('.bui-nav-item[data-tab="Clés API"]');
                  if (tab) tab.click();
                }, 60);
              }, 40);
            }
          });
          barre.appendChild(btnCle);
        }
        var btnRe = el('button', 'err-btn', 'Réessayer');
        btnRe.type = 'button';
        btnRe.addEventListener('click', function () {
          var users = msgs.querySelectorAll('.row.user .bubble, .row.user .bulle');
          var dernier = users.length ? (users[users.length - 1].textContent || '').trim() : '';
          var s = document.getElementById('saisie');
          var form = document.getElementById('form');
          if (dernier && s && form) {
            s.value = dernier;
            s.dispatchEvent(new Event('input', { bubbles: true }));
            form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
          }
        });
        var btnDiag = el('button', 'err-btn', 'Copier diagnostic');
        btnDiag.type = 'button';
        btnDiag.addEventListener('click', (function (texteErr, bouton) {
          return function () {
            var diag = JSON.stringify({
              date: new Date().toISOString(),
              url: location.pathname,
              erreur: texteErr.slice(0, 600),
            }, null, 2);
            if (navigator.clipboard && navigator.clipboard.writeText) {
              navigator.clipboard.writeText(diag).then(function () {
                bouton.textContent = 'Copié';
                setTimeout(function () { bouton.textContent = 'Copier diagnostic'; }, 1500);
              }).catch(function () {});
            }
          };
        })(txt, btnDiag));
        barre.appendChild(btnRe);
        barre.appendChild(btnDiag);
        b.appendChild(barre);
      }
    }

    if (typeof MutationObserver !== 'undefined') {
      var rafObs = 0;
      var obs = new MutationObserver(function () {
        if (rafObs) return;
        rafObs = requestAnimationFrame(function () {
          rafObs = 0;
          enrichirErreurs();
          planifierMajBas();
        });
      });
      /* childList sans subtree : évite 1 reflow complet par jeton SSE */
      obs.observe(msgs, { childList: true });
    }
  }

  /* ---- 6. Reprise Run (badge Stack OK retiré pour garder l'en-tête épuré) - */
  async function actualiserSanteStack() {
    return null;
  }

  async function verifierRunEnCours() {
    if (!EST_STACK_LOCAL) return;
    var actif = lireRunActif();
    if (!actif || !actif.run_id) return;
    try {
      var r = await fetch('/api/runs/' + encodeURIComponent(actif.run_id), { cache: 'no-store' });
      if (!r.ok) { sauverRunActif(null); return; }
      var etat = await r.json();
      if (!etat || !['queued', 'running', 'waiting_approval'].includes(etat.statut)) {
        sauverRunActif(null);
        return;
      }
      var bandeau = el('div', 'run-bandeau');
      bandeau.appendChild(el('span', 'run-bandeau-txt', 'Run ' + actif.run_id + ' (' + etat.statut + ')'));
      if (etat.statut === 'waiting_approval' && Array.isArray(etat.approvals_en_attente) && etat.approvals_en_attente.length) {
        var apr = etat.approvals_en_attente[0];
        if (apr.diff) bandeau.appendChild(rendreDiff(apr.diff, apr.outil || 'Approbation'));
        var bOk = el('button', 'err-btn', 'Autoriser');
        bOk.type = 'button';
        bOk.addEventListener('click', function () {
          approuverRun(actif.run_id, apr.approval_id, 'allow').then(function () { bandeau.remove(); });
        });
        var bNo = el('button', 'err-btn', 'Refuser');
        bNo.type = 'button';
        bNo.addEventListener('click', function () {
          approuverRun(actif.run_id, apr.approval_id, 'deny').then(function () { bandeau.remove(); });
        });
        bandeau.appendChild(bOk);
        bandeau.appendChild(bNo);
      } else {
        var bCancel = el('button', 'err-btn', 'Annuler le run');
        bCancel.type = 'button';
        bCancel.addEventListener('click', function () {
          annulerRun(actif.run_id).then(function () { bandeau.remove(); });
        });
        bandeau.appendChild(bCancel);
      }
      document.body.appendChild(bandeau);
    } catch (_) {}
  }

  /* ---- 7. Menu Outils + Hero Empty State + Sidebar mobile + Escape ------- */
  function brancherMenuOutils() {
    var btn = document.getElementById('btn-outils-menu');
    var pop = document.getElementById('menu-outils-pop');
    if (!btn || !pop || btn.dataset.uxWired) return;
    btn.dataset.uxWired = '1';
    function fermerMenu() {
      pop.hidden = true;
      btn.setAttribute('aria-expanded', 'false');
    }
    btn.addEventListener('click', function (e) {
      e.stopPropagation();
      var ouvre = pop.hidden;
      pop.hidden = !ouvre;
      btn.setAttribute('aria-expanded', ouvre ? 'true' : 'false');
    });
    document.addEventListener('click', function (e) {
      if (!pop.hidden && !pop.contains(e.target) && e.target !== btn && !btn.contains(e.target)) {
        fermerMenu();
      }
    });
    var btnNav = document.getElementById('btn-navigateur');
    if (btnNav) {
      btnNav.addEventListener('click', function () { fermerMenu(); });
    }
  }

  function brancherHeroAccueil() {
    var shell = document.querySelector('.chat-shell');
    var msgs = document.getElementById('msgs');
    if (!shell || !msgs) return;
    function majVide() {
      var aMessages = Boolean(msgs.querySelector('.row, .workspace-view'));
      shell.classList.toggle('est-vide', !aMessages);
    }
    majVide();
    if (typeof MutationObserver !== 'undefined') {
      new MutationObserver(majVide).observe(msgs, { childList: true, subtree: false });
    }
    var cartes = document.querySelectorAll('.hero-carte[data-prompt]');
    for (var i = 0; i < cartes.length; i++) {
      (function (carte) {
        if (carte.dataset.uxWired) return;
        carte.dataset.uxWired = '1';
        carte.addEventListener('click', function () {
          var s = document.getElementById('saisie');
          if (!s) return;
          s.value = carte.getAttribute('data-prompt') || '';
          s.dispatchEvent(new Event('input', { bubbles: true }));
          s.focus();
          try { s.setSelectionRange(s.value.length, s.value.length); } catch (_) {}
        });
      })(cartes[i]);
    }
  }

  function monterBoutonSidebarMobile() {
    var brand = document.querySelector('#sidebar .side-brand');
    if (brand && !document.getElementById('btn-fermer-sidebar-mobile')) {
      var closeSb = el('button', 'btn-fermer-sidebar-mobile', '×');
      closeSb.id = 'btn-fermer-sidebar-mobile';
      closeSb.type = 'button';
      closeSb.setAttribute('aria-label', 'Fermer la barre latérale');
      closeSb.addEventListener('click', function () { cliquerSiPresent('bascule-sidebar'); });
      brand.appendChild(closeSb);
    }
  }

  function fermerPanneauActif() {
    var buiModal = document.querySelector('.bui-settings-backdrop');
    if (buiModal) {
      var buiClose = buiModal.querySelector('.bui-close, .hud-croix');
      if (buiClose) buiClose.click();
      else buiModal.remove();
      return true;
    }
    var popOutils = document.getElementById('menu-outils-pop');
    if (popOutils && !popOutils.hidden) {
      popOutils.hidden = true;
      var btnO = document.getElementById('btn-outils-menu');
      if (btnO) btnO.setAttribute('aria-expanded', 'false');
      return true;
    }
    var menuCompte = document.getElementById('menu-compte');
    if (menuCompte && !menuCompte.hidden) {
      menuCompte.hidden = true;
      return true;
    }
    var rside = document.getElementById('sidebar-droite');
    if (rside && !rside.hidden) {
      var rsideClose = document.getElementById('sidebar-droite-fermer');
      if (rsideClose) rsideClose.click();
      else { rside.hidden = true; }
      return true;
    }
    var navHud = document.getElementById('hud-navigateur');
    if (navHud && !navHud.hidden) {
      var navClose = navHud.querySelector('#nav-fermer, .hnav-fermer, button[aria-label*="Fermer"]');
      if (navClose) navClose.click();
      else { navHud.hidden = true; navHud.classList.remove('ouvert'); }
      return true;
    }
    var ids = ['hud-fichier', 'interpreteur'];
    for (var i = 0; i < ids.length; i++) {
      var p = document.getElementById(ids[i]);
      if (p && !p.hidden && (p.classList.contains('ouvert') || p.style.display !== 'none')) {
        p.hidden = true;
        p.classList.remove('ouvert');
        return true;
      }
    }
    /* Fermer vue Projets / Paramètres si ouverte */
    var croix = document.querySelector('.hud-parametres .hud-croix, .workspace-view .hud-croix, .workspace-view button[aria-label*="Fermer"]');
    if (croix) { croix.click(); return true; }
    var vueProjets = document.querySelector('.workspace-view:not([hidden])');
    if (vueProjets) {
      var retour = document.getElementById('nouvelle-discussion') || document.querySelector('#liste-conversations .convo-ligne.active');
      if (retour) retour.click();
      else vueProjets.remove();
      return true;
    }
    return false;
  }

  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') {
      fermerPanneauActif();
    }
  });

  window.AthenaUX = {
    fermerPanneauActif: fermerPanneauActif,
    rendreDiff: rendreDiff,
    actualiserSanteStack: actualiserSanteStack,
  };

  var initFait = false;
  function init() {
    if (initFait) return;
    initFait = true;
    monterBoutonSidebarMobile();
    brancherMenuOutils();
    brancherHeroAccueil();
    brancherComposeur();
    brancherFil();
    actualiserSanteStack(false);
    verifierRunEnCours();
  }

  if (document.readyState !== 'loading' || document.getElementById('chat-tete') || document.getElementById('msgs')) {
    init();
  } else {
    document.addEventListener('DOMContentLoaded', init);
  }
})();
