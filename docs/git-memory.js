/* ============================================================================
 * Athéna — Intégration Git native & Mémoire Projet persistante (ATHENA.md)
 * Fonctionne de manière identique en mode Desktop Rust (Tauri) et Web local.
 * ============================================================================ */
(function () {
  'use strict';

  var gitState = { is_repo: false, branch: '', modified_count: 0, files: [], cwd: '' };
  var memState = { existe: false, chemin: '', contenu: '', dossier: '' };
  var lastCwdChecked = null;
  var pollTimer = null;

  function activeCwd() {
    try {
      if (typeof window.athenaDossierActif === 'function') return window.athenaDossierActif() || '';
    } catch (_) {}
    try {
      var rec = JSON.parse(localStorage.getItem('athena_recent_folders') || '[]');
      if (Array.isArray(rec) && rec[0]) return String(rec[0]);
    } catch (_) {}
    return '';
  }

  function svgEl(paths) {
    var ns = 'http://www.w3.org/2000/svg';
    var svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('class', 'ico');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    for (var i = 0; i < paths.length; i++) {
      var item = paths[i];
      var el = document.createElementNS(ns, item[0]);
      var attrs = item[1];
      for (var k in attrs) el.setAttribute(k, attrs[k]);
      svg.appendChild(el);
    }
    return svg;
  }

  function openInCodeViewer(titre, contenu, lang) {
    if (typeof window.athenaOuvrirCode === 'function') {
      window.athenaOuvrirCode({ nom: titre, chemin: titre, contenu: contenu, langage: lang || 'diff' });
      return;
    }
    var rside = document.getElementById('sidebar-droite');
    var vueCode = document.getElementById('rside-code');
    var crumb = document.getElementById('rside-code-crumb');
    var body = document.getElementById('rside-code-body');
    if (!rside || !vueCode || !body) return;
    var vues = rside.querySelectorAll('.rside-vue');
    for (var i = 0; i < vues.length; i++) vues[i].hidden = true;
    rside.hidden = false;
    vueCode.hidden = false;
    if (crumb) crumb.textContent = titre;
    body.replaceChildren();
    var pre = document.createElement('pre');
    pre.className = 'rside-diff-pre';
    pre.textContent = contenu || '(aucune modification)';
    body.appendChild(pre);
  }

  /* ==================== 1. GIT NATIF ==================== */
  function updateGitButton() {
    var btn = document.getElementById('btn-git-branche');
    var nomEl = document.getElementById('git-branche-nom');
    var badgeEl = document.getElementById('git-branche-badge');
    if (!btn || !nomEl) return;
    if (!gitState.is_repo || !gitState.branch) {
      btn.hidden = true;
      return;
    }
    btn.hidden = false;
    nomEl.textContent = gitState.branch;
    if (badgeEl) {
      if (gitState.modified_count > 0) {
        badgeEl.textContent = String(gitState.modified_count);
        badgeEl.hidden = false;
      } else {
        badgeEl.hidden = true;
      }
    }
  }

  async function refreshGit() {
    var cwd = activeCwd();
    try {
      var q = cwd ? ('?cwd=' + encodeURIComponent(cwd)) : '';
      var r = await fetch('/api/git' + q, { cache: 'no-store' });
      if (!r.ok) {
        gitState.is_repo = false;
        updateGitButton();
        return gitState;
      }
      var d = await r.json();
      if (d && d.ok && d.is_repo) {
        gitState = {
          is_repo: true,
          branch: d.branch || 'main',
          ahead: d.ahead || 0,
          behind: d.behind || 0,
          modified_count: d.modified_count || 0,
          files: Array.isArray(d.files) ? d.files : [],
          cwd: d.cwd || cwd,
        };
      } else {
        gitState.is_repo = false;
      }
    } catch (_) {
      gitState.is_repo = false;
    }
    updateGitButton();
    return gitState;
  }

  async function openGitDiff(fichier) {
    var cwd = activeCwd();
    var qs = '?diff=1' + (cwd ? '&cwd=' + encodeURIComponent(cwd) : '')
      + (fichier ? '&fichier=' + encodeURIComponent(fichier) : '');
    try {
      var r = await fetch('/api/git' + qs, { cache: 'no-store' });
      var d = await r.json();
      var txt = '';
      if (d.stat) txt += d.stat.trim() + '\n\n';
      txt += (d.diff && d.diff.trim()) ? d.diff : 'Aucune différence non commitée par rapport à HEAD.';
      openInCodeViewer(fichier ? ('git diff — ' + fichier) : ('git diff (' + (d.branch || 'HEAD') + ')'), txt, 'diff');
    } catch (_) {
      openInCodeViewer('git diff', 'Impossible de charger le diff Git.', 'text');
    }
  }

  function renderGitPopover() {
    var pan = document.getElementById('hud-git');
    if (!pan) return;
    pan.replaceChildren();

    var header = document.createElement('div');
    header.className = 'hud-dossiers-titre hud-git-head';
    var titleSpan = document.createElement('span');
    titleSpan.textContent = 'Git · ' + (gitState.branch || 'main');
    header.appendChild(titleSpan);

    var btnRefresh = document.createElement('button');
    btnRefresh.type = 'button';
    btnRefresh.className = 'rside-ico-btn';
    btnRefresh.title = 'Actualiser Git';
    btnRefresh.setAttribute('aria-label', 'Actualiser Git');
    btnRefresh.appendChild(svgEl([
      ['path', { d: 'M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8' }],
      ['path', { d: 'M21 3v5h-5' }],
    ]));
    btnRefresh.addEventListener('click', function (e) {
      e.stopPropagation();
      refreshGit().then(renderGitPopover);
    });
    header.appendChild(btnRefresh);
    pan.appendChild(header);

    if (!gitState.files.length) {
      var clean = document.createElement('div');
      clean.className = 'hud-git-empty';
      clean.textContent = 'Arbre de travail propre';
      pan.appendChild(clean);
    } else {
      var list = document.createElement('div');
      list.className = 'hud-git-list';
      for (var i = 0; i < Math.min(gitState.files.length, 30); i++) {
        (function (f) {
          var row = document.createElement('button');
          row.type = 'button';
          row.className = 'hud-dossier-item hud-git-file';
          var st = document.createElement('span');
          st.className = 'hud-git-st';
          st.textContent = f.status || 'M';
          var pathEl = document.createElement('span');
          pathEl.className = 'hud-dossier-nom';
          pathEl.textContent = f.path;
          row.append(st, pathEl);
          row.addEventListener('click', function () {
            pan.hidden = true;
            var b = document.getElementById('btn-git-branche');
            if (b) b.setAttribute('aria-expanded', 'false');
            openGitDiff(f.path);
          });
          list.appendChild(row);
        })(gitState.files[i]);
      }
      pan.appendChild(list);
    }

    var sep = document.createElement('div');
    sep.className = 'hud-dossier-sep';
    pan.appendChild(sep);

    var btnDiffAll = document.createElement('button');
    btnDiffAll.type = 'button';
    btnDiffAll.className = 'hud-dossier-item';
    btnDiffAll.appendChild(svgEl([
      ['path', { d: 'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z' }],
      ['polyline', { points: '14 2 14 8 20 8' }],
    ]));
    var sp = document.createElement('span');
    sp.className = 'hud-dossier-nom';
    sp.textContent = 'Voir le diff complet';
    btnDiffAll.appendChild(sp);
    btnDiffAll.addEventListener('click', function () {
      pan.hidden = true;
      var b = document.getElementById('btn-git-branche');
      if (b) b.setAttribute('aria-expanded', 'false');
      openGitDiff('');
    });
    pan.appendChild(btnDiffAll);
  }

  /* ==================== 2. MÉMOIRE PROJET (ATHENA.md) ==================== */
  async function refreshMemory() {
    var cwd = activeCwd();
    try {
      var q = cwd ? ('?cwd=' + encodeURIComponent(cwd)) : '';
      var r = await fetch('/api/memory' + q, { cache: 'no-store' });
      if (r.ok) {
        var d = await r.json();
        memState = {
          existe: !!d.existe,
          chemin: d.chemin || '',
          contenu: String(d.contenu || ''),
          dossier: d.dossier || cwd,
        };
      }
    } catch (_) {
      /* repli localStorage si hors-ligne */
      var k = 'athena_memory_' + (cwd || 'default');
      memState = { existe: false, chemin: 'ATHENA.md', contenu: localStorage.getItem(k) || '', dossier: cwd };
    }
    window.__athenaProjectMemory = memState.contenu;
    var badge = document.getElementById('rside-memory-badge');
    if (badge) {
      badge.textContent = memState.contenu.trim() ? 'Actif' : 'Vide';
    }
    return memState;
  }

  async function saveMemory(contenu) {
    var cwd = activeCwd();
    var text = String(contenu || '');
    window.__athenaProjectMemory = text;
    try { localStorage.setItem('athena_memory_' + (cwd || 'default'), text); } catch (_) {}
    try {
      var r = await fetch('/api/memory', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cwd: cwd || undefined, contenu: text }),
      });
      if (r.ok) {
        memState.contenu = text;
        memState.existe = true;
        var badge = document.getElementById('rside-memory-badge');
        if (badge) badge.textContent = text.trim() ? 'Actif' : 'Vide';
        return true;
      }
    } catch (_) {}
    return false;
  }

  function openMemoryModal() {
    var existing = document.getElementById('athena-memory-modal');
    if (existing) existing.remove();

    var overlay = document.createElement('div');
    overlay.id = 'athena-memory-modal';
    overlay.className = 'athena-modal-overlay';

    var card = document.createElement('div');
    card.className = 'athena-modal-card';
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-label', 'Mémoire projet ATHENA.md');

    var head = document.createElement('div');
    head.className = 'athena-modal-head';
    var hTitle = document.createElement('span');
    hTitle.className = 'athena-modal-title';
    hTitle.textContent = 'Mémoire projet · ATHENA.md';
    var btnClose = document.createElement('button');
    btnClose.type = 'button';
    btnClose.className = 'rside-ico-btn';
    btnClose.setAttribute('aria-label', 'Fermer');
    btnClose.appendChild(svgEl([
      ['path', { d: 'M18 6 6 18' }],
      ['path', { d: 'm6 6 12 12' }],
    ]));
    btnClose.addEventListener('click', function () { overlay.remove(); });
    head.append(hTitle, btnClose);

    var hint = document.createElement('p');
    hint.className = 'athena-modal-hint';
    hint.textContent = 'Injecté automatiquement dans le contexte des modèles pour ce dossier (conventions, architecture, décisions).';

    var ta = document.createElement('textarea');
    ta.className = 'athena-modal-ta';
    ta.rows = 12;
    ta.spellcheck = false;
    ta.placeholder = '# Contexte du projet\n- Langage / Stack :\n- Règles importantes :\n- Commandes de test :';
    ta.value = memState.contenu || '';

    var foot = document.createElement('div');
    foot.className = 'athena-modal-foot';
    var status = document.createElement('span');
    status.className = 'athena-modal-status';
    status.textContent = memState.chemin || 'ATHENA.md';
    var btnSave = document.createElement('button');
    btnSave.type = 'button';
    btnSave.className = 'ui-button athena-modal-save';
    btnSave.dataset.variant = 'primary';
    btnSave.dataset.size = 'sm';
    btnSave.textContent = 'Enregistrer ATHENA.md';
    btnSave.addEventListener('click', async function () {
      btnSave.disabled = true;
      btnSave.textContent = 'Enregistrement…';
      var ok = await saveMemory(ta.value);
      btnSave.disabled = false;
      btnSave.textContent = ok ? 'Enregistré' : 'Enregistré (local)';
      setTimeout(function () { overlay.remove(); }, 450);
    });
    foot.append(status, btnSave);

    card.append(head, hint, ta, foot);
    overlay.appendChild(card);
    overlay.addEventListener('click', function (e) { if (e.target === overlay) overlay.remove(); });
    document.body.appendChild(overlay);
    ta.focus();
  }

  function refreshAll(force) {
    var cwd = activeCwd();
    if (!force && cwd === lastCwdChecked) return;
    lastCwdChecked = cwd;
    refreshGit();
    refreshMemory();
  }

  /* ==================== 3. ANTI-CHEVAUCHEMENT & CLAMP VIEWPORT ==================== */
  var POPOVERS = ['hud-reglages', 'hud-dossiers', 'hud-git', 'hud-contexte', 'menu-compte'];
  var POPOVER_TRIGGERS = {
    'hud-reglages': 'btn-reglages',
    'hud-dossiers': 'btn-dossiers-locaux',
    'hud-git': 'btn-git-branche',
    'hud-contexte': 'btn-contexte',
    'menu-compte': 'ouvrir-compte',
  };

  function clampPopoverToViewport(el) {
    if (!el || el.hidden) return;
    el.style.transform = '';
    el.style.maxHeight = '';
    var r = el.getBoundingClientRect();
    var vw = window.innerWidth || 1280;
    var vh = window.innerHeight || 800;
    var pad = 10;
    var dx = 0;
    var dy = 0;
    if (r.right > vw - pad) dx = (vw - pad) - r.right;
    if (r.left + dx < pad) dx = pad - r.left;
    if (r.top < pad) {
      /* Pas assez de place au-dessus : ajuster maxHeight + décalage vers le bas */
      var overflowTop = pad - r.top;
      dy = overflowTop;
      if (r.bottom + dy > vh - pad) {
        var avail = Math.max(200, vh - pad * 2);
        el.style.maxHeight = avail + 'px';
        dy = pad - r.top;
      }
    } else if (r.bottom > vh - pad) {
      dy = (vh - pad) - r.bottom;
    }
    if (dx || dy) {
      el.style.transform = 'translate(' + Math.round(dx) + 'px, ' + Math.round(dy) + 'px)';
    }
  }

  function setupPopoverGuards() {
    POPOVERS.forEach(function (id) {
      var el = document.getElementById(id);
      if (!el) return;
      var obs = new MutationObserver(function () {
        if (!el.hidden) {
          /* Fermer les autres popovers pour éviter tout chevauchement */
          POPOVERS.forEach(function (otherId) {
            if (otherId === id) return;
            var other = document.getElementById(otherId);
            if (other && !other.hidden) {
              other.hidden = true;
              var trig = document.getElementById(POPOVER_TRIGGERS[otherId]);
              if (trig) trig.setAttribute('aria-expanded', 'false');
            }
          });
          requestAnimationFrame(function () { clampPopoverToViewport(el); });
        } else {
          el.style.transform = '';
        }
      });
      obs.observe(el, { attributes: true, attributeFilter: ['hidden'] });
    });
    window.addEventListener('resize', function () {
      POPOVERS.forEach(function (id) {
        var el = document.getElementById(id);
        if (el && !el.hidden) clampPopoverToViewport(el);
      });
    });
  }

  function init() {
    setupPopoverGuards();
    var btnGit = document.getElementById('btn-git-branche');
    var panGit = document.getElementById('hud-git');
    if (btnGit && panGit) {
      btnGit.addEventListener('click', function (e) {
        e.stopPropagation();
        var open = panGit.hidden;
        panGit.hidden = !open;
        btnGit.setAttribute('aria-expanded', open ? 'true' : 'false');
        if (open) refreshGit().then(renderGitPopover);
      });
      document.addEventListener('click', function (e) {
        if (!panGit.hidden && !panGit.contains(e.target) && !btnGit.contains(e.target)) {
          panGit.hidden = true;
          btnGit.setAttribute('aria-expanded', 'false');
        }
      });
    }

    var btnMem = document.getElementById('rside-btn-memory');
    if (btnMem) {
      btnMem.addEventListener('click', function (e) {
        e.stopPropagation();
        refreshMemory().then(openMemoryModal);
      });
    }

    window.addEventListener('athena:folder-changed', function () { refreshAll(true); });
    setTimeout(function () { refreshAll(true); }, 350);
    pollTimer = setInterval(function () {
      if (document.visibilityState === 'visible') refreshGit();
    }, 20000);
  }

  window.AthenaGit = { refresh: refreshGit, openDiff: openGitDiff, state: function () { return gitState; } };
  window.AthenaMemory = { refresh: refreshMemory, save: saveMemory, openEditor: openMemoryModal, state: function () { return memState; } };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
