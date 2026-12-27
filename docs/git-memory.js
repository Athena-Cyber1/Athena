// @ts-check
/**
 * Athéna — Mémoire projet persistante (ATHENA.md) & Garde anti-chevauchement des popovers
 * (docs/git-memory.js — module Git retiré à la demande de l'utilisateur).
 */
(function () {
  'use strict';

  let memState = { existe: false, chemin: '', contenu: '', dossier: '' };
  /** @type {string | null} */
  let lastCwdChecked = null;

  function activeCwd() {
    try {
      const w = /** @type {any} */ (window);
      if (typeof w.athenaDossierActif === 'function') return String(w.athenaDossierActif() || '');
    } catch {}
    try {
      const rec = JSON.parse(localStorage.getItem('athena_recent_folders') || '[]');
      if (Array.isArray(rec) && rec[0]) return String(rec[0]);
    } catch {}
    return '';
  }

  /** @param {Array<[string, Record<string, string>]>} paths */
  function svgEl(paths) {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('class', 'ico');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    for (let i = 0; i < paths.length; i++) {
      const item = paths[i];
      const el = document.createElementNS(ns, item[0]);
      const attrs = item[1];
      for (const k in attrs) el.setAttribute(k, attrs[k]);
      svg.appendChild(el);
    }
    return svg;
  }

  /* ==================== 1. MÉMOIRE PROJET (ATHENA.md) ==================== */
  async function refreshMemory() {
    const cwd = activeCwd();
    try {
      const q = cwd ? ('?cwd=' + encodeURIComponent(cwd)) : '';
      const r = await fetch('/api/memory' + q, { cache: 'no-store' });
      if (r.ok) {
        const d = await r.json();
        memState = {
          existe: !!d.existe,
          chemin: d.chemin || '',
          contenu: String(d.contenu || ''),
          dossier: d.dossier || cwd,
        };
      }
    } catch {
      const k = 'athena_memory_' + (cwd || 'default');
      memState = { existe: false, chemin: 'ATHENA.md', contenu: localStorage.getItem(k) || '', dossier: cwd };
    }
    /** @type {any} */ (window).__athenaProjectMemory = memState.contenu;
    const badge = document.getElementById('rside-memory-badge');
    if (badge) badge.textContent = memState.contenu.trim() ? 'Actif' : 'Vide';
    return memState;
  }

  /** @param {string} contenu */
  async function saveMemory(contenu) {
    const cwd = activeCwd();
    const text = String(contenu || '');
    /** @type {any} */ (window).__athenaProjectMemory = text;
    try { localStorage.setItem('athena_memory_' + (cwd || 'default'), text); } catch {}
    try {
      const r = await fetch('/api/memory', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cwd: cwd || undefined, contenu: text }),
      });
      if (r.ok) {
        memState.contenu = text;
        memState.existe = true;
        const badge = document.getElementById('rside-memory-badge');
        if (badge) badge.textContent = text.trim() ? 'Actif' : 'Vide';
        return true;
      }
    } catch {}
    return false;
  }

  function openMemoryModal() {
    const body = document.getElementById('rside-code-body');
    const crumb = document.getElementById('rside-code-crumb');
    const w = /** @type {any} */ (window);
    if (body && typeof w.ouvrirSidebarDroite === 'function') {
      w.ouvrirSidebarDroite('code:ATHENA.md');
      if (crumb) { crumb.textContent = 'Mémoire projet  ›  ATHENA.md'; crumb.title = memState.chemin || 'ATHENA.md'; }
      ['rside-code-find-btn', 'rside-code-dl', 'rside-code-preview', 'rside-code-copy', 'rside-code-pick', 'rside-code-revert', 'rside-code-comment'].forEach((id) => {
        const el = document.getElementById(id);
        if (el) el.hidden = true;
      });
      body.classList.remove('is-md-preview');
      body.replaceChildren();

      const wrap = document.createElement('div');
      wrap.className = 'rside-memory-editor';

      const hint = document.createElement('p');
      hint.className = 'athena-modal-hint';
      hint.textContent = 'Règles & conventions injectées automatiquement dans le contexte des modèles pour ce projet.';

      const presets = document.createElement('div');
      presets.className = 'rside-memory-presets';
      [
        ['+ Stack', '\n## Stack\n- Langage / framework :\n- Commandes build/test :\n'],
        ['+ Conventions', '\n## Conventions\n- Style de code :\n- Fichiers clés :\n'],
        ['+ Règles', '\n## Règles strictes\n- Toujours vérifier avant de conclure\n'],
      ].forEach(([lbl, tpl]) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'ui-button';
        b.dataset.variant = 'ghost';
        b.dataset.size = 'sm';
        b.textContent = lbl;
        b.addEventListener('click', () => { ta.value = (ta.value.trimEnd() + '\n' + tpl.trim() + '\n').trimStart(); ta.focus(); });
        presets.appendChild(b);
      });

      const ta = document.createElement('textarea');
      ta.className = 'rside-memory-ta';
      ta.spellcheck = false;
      ta.placeholder = '# ATHENA.md — Instructions projet\n- Architecture :\n- Conventions :\n- Tests :';
      ta.value = memState.contenu || '';

      const foot = document.createElement('div');
      foot.className = 'rside-memory-foot';
      const status = document.createElement('span');
      status.className = 'athena-modal-status';
      status.textContent = memState.chemin || 'ATHENA.md';
      const btnSave = document.createElement('button');
      btnSave.type = 'button';
      btnSave.className = 'ui-button';
      btnSave.dataset.variant = 'primary';
      btnSave.dataset.size = 'sm';
      btnSave.textContent = 'Enregistrer ATHENA.md';
      btnSave.addEventListener('click', async () => {
        btnSave.disabled = true;
        btnSave.textContent = 'Enregistrement…';
        const ok = await saveMemory(ta.value);
        btnSave.disabled = false;
        btnSave.textContent = ok ? 'Enregistré' : 'Sauvé (local)';
        setTimeout(() => { btnSave.textContent = 'Enregistrer ATHENA.md'; }, 1400);
      });
      foot.append(status, btnSave);
      wrap.append(hint, presets, ta, foot);
      body.appendChild(wrap);
      setTimeout(() => { try { ta.focus(); } catch (_) {} }, 20);
      return;
    }

    const existing = document.getElementById('athena-memory-modal');
    if (existing) existing.remove();

    const overlay = document.createElement('div');
    overlay.id = 'athena-memory-modal';
    overlay.className = 'athena-modal-overlay';

    const card = document.createElement('div');
    card.className = 'athena-modal-card';
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-label', 'Mémoire projet ATHENA.md');

    const head = document.createElement('div');
    head.className = 'athena-modal-head';
    const hTitle = document.createElement('span');
    hTitle.className = 'athena-modal-title';
    hTitle.textContent = 'Mémoire projet · ATHENA.md';
    const btnClose = document.createElement('button');
    btnClose.type = 'button';
    btnClose.className = 'rside-ico-btn';
    btnClose.setAttribute('aria-label', 'Fermer');
    btnClose.appendChild(svgEl([['path', { d: 'M18 6 6 18' }], ['path', { d: 'm6 6 12 12' }]]));
    btnClose.addEventListener('click', () => overlay.remove());
    head.append(hTitle, btnClose);

    const hint = document.createElement('p');
    hint.className = 'athena-modal-hint';
    hint.textContent = 'Injecté automatiquement dans le contexte des modèles pour ce dossier (conventions, architecture, décisions).';

    const ta = document.createElement('textarea');
    ta.className = 'athena-modal-ta';
    ta.rows = 12;
    ta.spellcheck = false;
    ta.placeholder = '# Contexte du projet\n- Langage / Stack :\n- Règles importantes :\n- Commandes de test :';
    ta.value = memState.contenu || '';

    const foot = document.createElement('div');
    foot.className = 'athena-modal-foot';
    const status = document.createElement('span');
    status.className = 'athena-modal-status';
    status.textContent = memState.chemin || 'ATHENA.md';
    const btnSave = document.createElement('button');
    btnSave.type = 'button';
    btnSave.className = 'ui-button athena-modal-save';
    btnSave.dataset.variant = 'primary';
    btnSave.dataset.size = 'sm';
    btnSave.textContent = 'Enregistrer ATHENA.md';
    btnSave.addEventListener('click', async () => {
      btnSave.disabled = true;
      btnSave.textContent = 'Enregistrement…';
      const ok = await saveMemory(ta.value);
      btnSave.disabled = false;
      btnSave.textContent = ok ? 'Enregistré' : 'Enregistré (local)';
      setTimeout(() => overlay.remove(), 450);
    });
    foot.append(status, btnSave);

    card.append(head, hint, ta, foot);
    overlay.appendChild(card);
    overlay.addEventListener('click', (e) => { if (e.target === overlay) overlay.remove(); });
    document.body.appendChild(overlay);
    ta.focus();
  }

  /* ==================== 2. ANTI-CHEVAUCHEMENT & CLAMP VIEWPORT ==================== */
  const POPOVERS = ['hud-reglages', 'hud-dossiers', 'hud-contexte', 'menu-compte'];
  /** @type {Record<string, string>} */
  const POPOVER_TRIGGERS = {
    'hud-reglages': 'btn-reglages',
    'hud-dossiers': 'btn-dossiers-locaux',
    'hud-contexte': 'btn-contexte',
    'menu-compte': 'ouvrir-compte',
  };

  /** @param {HTMLElement} el */
  function clampPopoverToViewport(el) {
    if (!el || el.hidden) return;
    el.style.transform = '';
    el.style.maxHeight = '';
    const r = el.getBoundingClientRect();
    const vw = window.innerWidth || 1280;
    const vh = window.innerHeight || 800;
    const pad = 10;
    let dx = 0;
    let dy = 0;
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
    POPOVERS.forEach((id) => {
      const el = document.getElementById(id);
      if (!el) return;
      const obs = new MutationObserver(() => {
        if (!el.hidden) {
          POPOVERS.forEach((otherId) => {
            if (otherId === id) return;
            const other = document.getElementById(otherId);
            if (other && !other.hidden) {
              other.hidden = true;
              const trig = document.getElementById(POPOVER_TRIGGERS[otherId]);
              if (trig) trig.setAttribute('aria-expanded', 'false');
            }
          });
          requestAnimationFrame(() => clampPopoverToViewport(el));
        } else {
          el.style.transform = '';
        }
      });
      obs.observe(el, { attributes: true, attributeFilter: ['hidden'] });
    });
    window.addEventListener('resize', () => {
      POPOVERS.forEach((id) => {
        const el = document.getElementById(id);
        if (el && !el.hidden) clampPopoverToViewport(el);
      });
    });
  }

  /** @param {boolean} [force] */
  function refreshAll(force) {
    const cwd = activeCwd();
    if (!force && cwd === lastCwdChecked) return;
    lastCwdChecked = cwd;
    refreshMemory();
  }

  function init() {
    setupPopoverGuards();

    const btnMem = document.getElementById('rside-btn-memory');
    if (btnMem) {
      btnMem.addEventListener('click', (e) => {
        e.stopPropagation();
        refreshMemory().then(openMemoryModal);
      });
    }

    window.addEventListener('athena:folder-changed', () => refreshAll(true));
    setTimeout(() => refreshAll(true), 350);
  }

  /** @type {any} */ (window).AthenaMemory = {
    refresh: refreshMemory,
    save: saveMemory,
    openEditor: openMemoryModal,
    state: () => memState,
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
