/* ============================================================================
 * Athéna — Git natif (sidebar droite), Mémoire ATHENA.md & Garde Popovers
 * Fonctionne de manière identique en mode Desktop Rust (Tauri) et Web local.
 * ============================================================================ */
(function () {
  'use strict';

  var gitState = { is_repo: false, branch: '', ahead: 0, behind: 0, modified_count: 0, files: [], cwd: '' };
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

  /* ==================== 1. GIT NATIF (DANS SIDEBAR DROITE) ==================== */
  function updateGitButton() {
    var btn = document.getElementById('btn-git-branche');
    var nomEl = document.getElementById('git-branche-nom');
    var badgeEl = document.getElementById('git-branche-badge');
    if (!btn || !nomEl) return;
    if (gitState.is_repo && gitState.branch) {
      nomEl.textContent = 'Git · ' + gitState.branch;
      if (badgeEl) {
        if (gitState.modified_count > 0) {
          badgeEl.textContent = String(gitState.modified_count);
          badgeEl.hidden = false;
        } else {
          badgeEl.hidden = true;
        }
      }
    } else {
      nomEl.textContent = 'Git';
      if (badgeEl) badgeEl.hidden = true;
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
    var vueGit = document.getElementById('rside-git');
    if (vueGit && !vueGit.hidden) renderGitSidebarView();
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
      openInCodeViewer(fichier ? ('diff · ' + fichier) : ('diff · ' + (d.branch || 'HEAD')), txt, 'diff');
    } catch (_) {
      openInCodeViewer('diff · git', 'Impossible de charger le diff Git.', 'text');
    }
  }

  function renderGitSidebarView() {
    var titleEl = document.getElementById('rside-git-title');
    var body = document.getElementById('rside-git-body');
    if (!body) return;
    if (titleEl) {
      var extra = '';
      if (gitState.ahead) extra += ' ↑' + gitState.ahead;
      if (gitState.behind) extra += ' ↓' + gitState.behind;
      titleEl.textContent = gitState.is_repo
        ? ('Git  ›  ' + gitState.branch + extra)
        : 'Git — Aucun dépôt détecté';
    }
    body.replaceChildren();

    if (!gitState.is_repo) {
      var noRepo = document.createElement('div');
      noRepo.className = 'rside-git-empty';
      noRepo.textContent = 'Le dossier actif n’est pas un dépôt Git (ou l’agent local est hors ligne).';
      body.appendChild(noRepo);
      return;
    }

    var summary = document.createElement('div');
    summary.className = 'rside-git-summary';
    var sumTxt = document.createElement('span');
    sumTxt.textContent = gitState.files.length
      ? (gitState.files.length + ' fichier' + (gitState.files.length > 1 ? 's' : '') + ' modifié' + (gitState.files.length > 1 ? 's' : ''))
      : 'Arbre de travail propre';
    summary.appendChild(sumTxt);
    if (gitState.files.length) {
      var btnAll = document.createElement('button');
      btnAll.type = 'button';
      btnAll.className = 'rside-git-diff-btn';
      btnAll.textContent = 'Voir le diff complet';
      btnAll.addEventListener('click', function () { openGitDiff(''); });
      summary.appendChild(btnAll);
    }
    body.appendChild(summary);

    if (!gitState.files.length) return;

    var list = document.createElement('div');
    list.className = 'rside-flat-list rside-git-files';
    for (var i = 0; i < gitState.files.length; i++) {
      (function (f) {
        var row = document.createElement('button');
        row.type = 'button';
        row.className = 'rside-flat-item rside-git-file-row';
        var st = document.createElement('span');
        st.className = 'hud-git-st';
        st.textContent = f.status || 'M';
        var pEl = document.createElement('span');
        pEl.className = 'rside-git-file-path';
        pEl.textContent = f.path;
        row.title = f.path;
        row.append(st, pEl);
        row.addEventListener('click', function () { openGitDiff(f.path); });
        list.appendChild(row);
      })(gitState.files[i]);
    }
    body.appendChild(list);
  }

  function openGitSidebarView() {
    var rside = document.getElementById('sidebar-droite');
    var vueGit = document.getElementById('rside-git');
    if (!rside || !vueGit) return;
    rside.hidden = false;
    var vues = rside.querySelectorAll('.rside-vue');
    for (var i = 0; i < vues.length; i++) vues[i].hidden = true;
    vueGit.hidden = false;
    var btnMenu = document.getElementById('rside-btn-menu');
    if (btnMenu) btnMenu.classList.remove('actif');
    renderGitSidebarView();
    refreshGit();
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
      var k = 'athena_memory_' + (cwd || 'default');
      memState = { existe: false, chemin: 'ATHENA.md', contenu: localStorage.getItem(k) || '', dossier: cwd };
    }
    window.__athenaProjectMemory = memState.contenu;
    var badge = document.getElementById('rside-memory-badge');
    if (badge) badge.textContent = memState.contenu.trim() ? 'Actif' : 'Vide';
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
    btnClose.appendChild(svgEl([['path', { d: 'M18 6 6 18' }], ['path', { d: 'm6 6 12 12' }]]));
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

  /* ==================== 3. ANTI-CHEVAUCHEMENT & CLAMP VIEWPORT ==================== */
  var POPOVERS = ['hud-reglages', 'hud-dossiers', 'hud-contexte', 'menu-compte'];
  var POPOVER_TRIGGERS = {
    'hud-reglages': 'btn-reglages',
    'hud-dossiers': 'btn-dossiers-locaux',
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
      dy = pad - r.top;
      if (r.bottom + dy > vh - pad) {
        el.style.maxHeight = Math.max(200, vh - pad * 2) + 'px';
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

  function refreshAll(force) {
    var cwd = activeCwd();
    if (!force && cwd === lastCwdChecked) return;
    lastCwdChecked = cwd;
    refreshGit();
    refreshMemory();
  }

  function init() {
    setupPopoverGuards();

    var btnGit = document.getElementById('btn-git-branche');
    if (btnGit) {
      btnGit.addEventListener('click', function (e) {
        e.stopPropagation();
        openGitSidebarView();
      });
    }
    var btnGitRef = document.getElementById('rside-git-refresh');
    if (btnGitRef) btnGitRef.addEventListener('click', function () { refreshGit(); });
    var btnGitAll = document.getElementById('rside-git-diff-all');
    if (btnGitAll) btnGitAll.addEventListener('click', function () { openGitDiff(''); });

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
    window.addEventListener('pagehide', function () {
      if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
    });
  }

  window.AthenaGit = { refresh: refreshGit, openDiff: openGitDiff, openView: openGitSidebarView, state: function () { return gitState; } };
  window.AthenaMemory = { refresh: refreshMemory, save: saveMemory, openEditor: openMemoryModal, state: function () { return memState; } };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
