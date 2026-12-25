/* ============================================================================
 * Athéna — ux-plus.js (Lot 3 : Ctrl+K, composeur respirant, paste image,
 * drag&drop global, rappel bas de fil, erreurs actionnables, diff inline,
 * santé stack /api/health, et client runs reprenables /api/runs + HITL).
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

  /* ---- 3. Palette de commandes globale (Ctrl+K / Cmd+K) ------------------ */
  var paletteEl = null;
  var paletteInput = null;
  var paletteListe = null;
  var paletteItems = [];
  var paletteIndex = 0;
  var skillsCache = null;

  async function chargerSkillsPalette() {
    if (skillsCache !== null) return skillsCache;
    try {
      var r = await fetch('/api/skills');
      if (!r.ok) { skillsCache = []; return skillsCache; }
      var d = await r.json();
      skillsCache = Array.isArray(d && d.skills) ? d.skills : [];
    } catch (_) {
      skillsCache = [];
    }
    return skillsCache;
  }

  function ouvrirHudJournal() {
    var hud = document.getElementById('hud-journal');
    if (!hud) return;
    if (hud.parentNode !== document.body) {
      try { document.body.appendChild(hud); } catch (_) {}
    }
    if (typeof window.__athenaRendreJournal === 'function') {
      try { window.__athenaRendreJournal(); } catch (_) {}
    }
    if (!hud.children.length) {
      var dbg = window.__athenaDebug || { traces: [], journal: [] };
      var head = el('div', 'journal-vide-tete');
      head.appendChild(el('span', '', 'Journal des requêtes'));
      var closeBtn = el('button', 'err-btn', '×');
      closeBtn.type = 'button';
      closeBtn.setAttribute('aria-label', 'Fermer le journal');
      closeBtn.addEventListener('click', function () { hud.hidden = true; hud.classList.remove('ouvert'); });
      head.appendChild(closeBtn);
      hud.appendChild(head);
      var nb = (dbg.traces ? dbg.traces.length : 0) + (dbg.journal ? dbg.journal.length : 0);
      hud.appendChild(el('div', 'journal-vide-msg', nb ? (nb + ' entrée(s) enregistrée(s).') : 'Aucune requête enregistrée dans cette session.'));
    }
    hud.hidden = false;
    hud.classList.add('ouvert');
    var btn = hud.querySelector('button, [tabindex]');
    if (btn) try { btn.focus(); } catch (_) {}
  }

  function basculerTheme() {
    var cur = document.documentElement.dataset.theme === 'light' ? 'light' : 'dark';
    var next = cur === 'light' ? 'dark' : 'light';
    document.documentElement.dataset.theme = next;
    try {
      var p = JSON.parse(localStorage.getItem('chat-preferences') || '{}');
      p.theme = next;
      localStorage.setItem('chat-preferences', JSON.stringify(p));
    } catch (_) {}
    /* Synchronise les boutons Clair/Sombre si la vue Paramètres est ouverte. */
    var btns = document.querySelectorAll('.settings-view button, .hud-parametres button');
    for (var i = 0; i < btns.length; i++) {
      var txt = norm(btns[i].textContent).trim();
      if (txt === 'clair' || txt === 'sombre') {
        var actif = (txt === 'clair' && next === 'light') || (txt === 'sombre' && next === 'dark');
        btns[i].classList.toggle('actif', actif);
        btns[i].classList.toggle('active', actif);
        btns[i].setAttribute('aria-pressed', actif ? 'true' : 'false');
      }
    }
  }

  function cliquerSiPresent(id) {
    var n = document.getElementById(id);
    if (n && typeof n.click === 'function') n.click();
  }

  function collecterCommandes() {
    var actions = [
      { groupe: 'Actions', titre: 'Nouvelle discussion', raccourci: '', run: function () { cliquerSiPresent('nouvelle-discussion'); } },
      { groupe: 'Actions', titre: 'Ouvrir le journal des requêtes', raccourci: 'HUD', run: ouvrirHudJournal },
      { groupe: 'Actions', titre: 'Basculer thème clair / sombre', raccourci: '', run: basculerTheme },
      { groupe: 'Actions', titre: 'Ouvrir les réglages', raccourci: '', run: function () { cliquerSiPresent('nav-personnaliser'); } },
      { groupe: 'Actions', titre: 'Ouvrir les projets', raccourci: '', run: function () { cliquerSiPresent('nav-projets'); } },
      { groupe: 'Actions', titre: 'Joindre un fichier', raccourci: 'Alt+A', run: function () { cliquerSiPresent('attacher'); } },
      { groupe: 'Actions', titre: 'Afficher / masquer la barre latérale', raccourci: 'Ctrl+B', run: function () { cliquerSiPresent('bascule-sidebar'); } },
      { groupe: 'Actions', titre: 'Actualiser la santé du stack', raccourci: '/api/health', run: function () { actualiserSanteStack(true); } },
    ];

    var convs = document.querySelectorAll('#liste-conversations .convo-ligne');
    for (var i = 0; i < convs.length && i < 40; i++) {
      (function (ligne) {
        var titreEl = ligne.querySelector('.convo-titre, span') || ligne;
        var t = (titreEl.textContent || '').trim();
        if (!t) return;
        actions.push({
          groupe: 'Discussions',
          titre: t,
          raccourci: '',
          run: function () { ligne.click(); },
        });
      })(convs[i]);
    }

    if (Array.isArray(skillsCache)) {
      for (var k = 0; k < skillsCache.length; k++) {
        (function (sk) {
          var id = sk.id || sk.nom || '';
          if (!id) return;
          actions.push({
            groupe: 'Skills',
            titre: '/' + id + (sk.description ? ' — ' + sk.description : ''),
            raccourci: 'Skill',
            run: function () {
              var s = document.getElementById('saisie');
              if (s) {
                s.value = '/' + id + ' ' + (s.value || '');
                s.dispatchEvent(new Event('input', { bubbles: true }));
                s.focus();
              }
            },
          });
        })(skillsCache[k]);
      }
    }
    return actions;
  }

  function rendreListePalette(filtre) {
    if (!paletteListe) return;
    var q = norm(filtre).trim();
    var tous = collecterCommandes();
    paletteItems = q ? tous.filter(function (it) {
      return norm(it.titre + ' ' + it.groupe).indexOf(q) >= 0;
    }) : tous;
    paletteIndex = 0;
    paletteListe.textContent = '';
    if (!paletteItems.length) {
      paletteListe.appendChild(el('div', 'palette-vide', 'Aucun résultat'));
      return;
    }
    for (var i = 0; i < paletteItems.length && i < 30; i++) {
      (function (idx, item) {
        var row = el('button', 'palette-item' + (idx === 0 ? ' actif' : ''));
        row.type = 'button';
        row.setAttribute('role', 'option');
        row.setAttribute('aria-selected', idx === 0 ? 'true' : 'false');
        row.appendChild(el('span', 'palette-grp', item.groupe));
        row.appendChild(el('span', 'palette-lbl', item.titre));
        if (item.raccourci) row.appendChild(el('kbd', 'palette-kbd', item.raccourci));
        row.addEventListener('click', function () {
          fermerPalette();
          try { item.run(); } catch (_) {}
        });
        paletteListe.appendChild(row);
      })(i, paletteItems[i]);
    }
  }

  function majSelectionPalette(delta) {
    var nodes = paletteListe ? paletteListe.querySelectorAll('.palette-item') : [];
    if (!nodes.length) return;
    paletteIndex = (paletteIndex + delta + nodes.length) % nodes.length;
    for (var i = 0; i < nodes.length; i++) {
      var actif = i === paletteIndex;
      nodes[i].classList.toggle('actif', actif);
      nodes[i].setAttribute('aria-selected', actif ? 'true' : 'false');
      if (actif && typeof nodes[i].scrollIntoView === 'function') {
        nodes[i].scrollIntoView({ block: 'nearest' });
      }
    }
  }

  function creerPalette() {
    if (paletteEl) return paletteEl;
    var voile = el('div', 'palette-voile');
    voile.id = 'palette-cmd';
    voile.hidden = true;
    voile.setAttribute('role', 'dialog');
    voile.setAttribute('aria-modal', 'true');
    voile.setAttribute('aria-label', 'Palette de commandes');

    var boite = el('div', 'palette-boite');
    paletteInput = el('input', 'palette-saisie');
    paletteInput.type = 'search';
    paletteInput.placeholder = 'Rechercher une discussion, une action, un skill…';
    paletteInput.setAttribute('aria-label', 'Rechercher dans la palette de commandes');
    paletteInput.autocomplete = 'off';

    paletteListe = el('div', 'palette-liste');
    paletteListe.setAttribute('role', 'listbox');

    var pied = el('div', 'palette-pied', '↑↓ naviguer · Entrée exécuter · Échap fermer');

    boite.appendChild(paletteInput);
    boite.appendChild(paletteListe);
    boite.appendChild(pied);
    voile.appendChild(boite);
    document.body.appendChild(voile);

    voile.addEventListener('click', function (e) {
      if (e.target === voile) fermerPalette();
    });
    paletteInput.addEventListener('input', function () {
      rendreListePalette(paletteInput.value);
    });
    paletteInput.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') { e.preventDefault(); fermerPalette(); }
      else if (e.key === 'ArrowDown') { e.preventDefault(); majSelectionPalette(1); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); majSelectionPalette(-1); }
      else if (e.key === 'Enter') {
        e.preventDefault();
        var item = paletteItems[paletteIndex];
        if (item) { fermerPalette(); try { item.run(); } catch (_) {} }
      }
    });

    paletteEl = voile;
    return voile;
  }

  function ouvrirPalette() {
    creerPalette();
    paletteEl.hidden = false;
    paletteInput.value = '';
    rendreListePalette('');
    try { paletteInput.focus(); } catch (_) {}
    chargerSkillsPalette().then(function () {
      if (paletteEl && !paletteEl.hidden) rendreListePalette(paletteInput.value);
    });
  }

  function fermerPalette() {
    if (paletteEl) paletteEl.hidden = true;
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
    document.body.appendChild(btnBas);

    function majBtnBas() {
      var cible = conteneur.scrollHeight > conteneur.clientHeight + 20 ? conteneur : msgs;
      var distance = cible.scrollHeight - cible.scrollTop - cible.clientHeight;
      btnBas.hidden = !(distance > 180);
    }
    conteneur.addEventListener('scroll', majBtnBas, { passive: true });
    msgs.addEventListener('scroll', majBtnBas, { passive: true });

    /* Enrichit les bulles d'erreur avec Réessayer + Copier diagnostic. */
    function enrichirErreurs() {
      var bulles = msgs.querySelectorAll('.row.bot .bubble');
      for (var i = 0; i < bulles.length; i++) {
        var b = bulles[i];
        if (b.dataset.errEnrichi) continue;
        var txt = (b.textContent || '').trim();
        var estErreur = b.classList.contains('erreur') || /^Échec des modèles|^Erreur\s*:|indisponible\.\s*$/i.test(txt);
        if (!estErreur) continue;
        b.dataset.errEnrichi = '1';
        var barre = el('div', 'err-actions');
        var btnRe = el('button', 'err-btn', 'Réessayer');
        btnRe.type = 'button';
        btnRe.addEventListener('click', function () {
          var users = msgs.querySelectorAll('.row.user .bubble');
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
      var obs = new MutationObserver(function () {
        enrichirErreurs();
        majBtnBas();
      });
      obs.observe(msgs, { childList: true, subtree: true });
    }
  }

  /* ---- 6. Indicateur santé stack (/api/health) + Reprise Run ------------- */
  var badgeStack = null;

  async function actualiserSanteStack(forcer) {
    if (!EST_STACK_LOCAL && !forcer) return null;
    try {
      var r = await fetch('/api/health', { cache: 'no-store' });
      if (!r.ok) return null;
      var d = await r.json();
      if (!badgeStack) {
        var tete = document.getElementById('chat-tete') || document.querySelector('.chat-tete');
        if (tete) {
          badgeStack = el('button', 'stack-badge');
          badgeStack.type = 'button';
          badgeStack.title = 'Santé du stack local (cliquer pour rafraîchir · Ctrl+K)';
          badgeStack.addEventListener('click', function () { actualiserSanteStack(true); });
          tete.appendChild(badgeStack);
        }
      }
      if (badgeStack && d && d.services) {
        var s = d.services;
        var label = d.ok ? ('Stack OK · ' + (d.latence_ms || 0) + ' ms') : 'Stack dégradé';
        badgeStack.textContent = label;
        badgeStack.dataset.etat = d.ok ? 'ok' : 'ko';
        badgeStack.title = 'chat:' + (s.chat && s.chat.ok ? 'OK' : 'KO')
          + ' · bridge:' + (s.bridge && s.bridge.ok ? 'OK' : 'KO')
          + ' · agent:' + (s.agent && s.agent.ok ? 'OK' : 'KO');
      }
      return d;
    } catch (_) {
      return null;
    }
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

  /* ---- 7. Pilule Ctrl+K + Menu Outils + Hero Empty State + Escape -------- */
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
    var btnJournal = document.getElementById('btn-journal-outil');
    if (btnJournal) {
      btnJournal.addEventListener('click', function () {
        fermerMenu();
        ouvrirHudJournal();
      });
    }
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

  function monterPilulePalette() {
    var cibleTete = document.querySelector('.tete-droite') || document.getElementById('chat-tete') || document.querySelector('.chat-tete');
    if (cibleTete && !document.getElementById('btn-palette-pill')) {
      var btn = el('button', 'btn-palette-pill');
      btn.id = 'btn-palette-pill';
      btn.type = 'button';
      btn.setAttribute('aria-label', 'Ouvrir la palette de commandes (Ctrl+K)');
      btn.title = 'Palette de commandes (Ctrl+K)';
      btn.appendChild(el('span', 'palette-pill-txt', 'Commandes'));
      btn.appendChild(el('kbd', '', 'Ctrl+K'));
      btn.addEventListener('click', function () { ouvrirPalette(); });
      cibleTete.appendChild(btn);
    }
    /* Bouton de fermeture dans la sidebar pour les écrans mobiles/tablettes */
    var brand = document.querySelector('#sidebar .side-brand');
    if (brand && !document.getElementById('btn-fermer-sidebar-mobile')) {
      var closeSb = el('button', 'btn-fermer-sidebar-mobile', '×');
      closeSb.id = 'btn-fermer-sidebar-mobile';
      closeSb.type = 'button';
      closeSb.setAttribute('aria-label', 'Fermer la barre latérale');
      closeSb.addEventListener('click', function () { cliquerSiPresent('bascule-sidebar'); });
      brand.appendChild(closeSb);
    }
    /* Rendre #titre-conversation réactif au clic (ouvre la palette rapide) */
    var titreConv = document.getElementById('titre-conversation');
    if (titreConv && !titreConv.dataset.uxWired) {
      titreConv.dataset.uxWired = '1';
      titreConv.style.cursor = 'pointer';
      titreConv.addEventListener('click', function () { ouvrirPalette(); });
    }
  }

  function fermerPanneauActif() {
    if (paletteEl && !paletteEl.hidden) { fermerPalette(); return true; }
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
    var navHud = document.getElementById('hud-navigateur');
    if (navHud && !navHud.hidden) {
      var navClose = navHud.querySelector('#nav-fermer, .hnav-fermer, button[aria-label*="Fermer"]');
      if (navClose) navClose.click();
      else { navHud.hidden = true; navHud.classList.remove('ouvert'); }
      return true;
    }
    var ids = ['hud-journal', 'hud-fichier', 'interpreteur'];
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
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && String(e.key || '').toLowerCase() === 'k') {
      e.preventDefault();
      if (paletteEl && !paletteEl.hidden) fermerPalette();
      else ouvrirPalette();
    } else if (e.key === 'Escape') {
      fermerPanneauActif();
    }
  });

  window.AthenaUX = {
    ouvrirPalette: ouvrirPalette,
    fermerPalette: fermerPalette,
    ouvrirHudJournal: ouvrirHudJournal,
    fermerPanneauActif: fermerPanneauActif,
    rendreDiff: rendreDiff,
    actualiserSanteStack: actualiserSanteStack,
  };

  var initFait = false;
  function init() {
    if (initFait) return;
    initFait = true;
    monterPilulePalette();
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
