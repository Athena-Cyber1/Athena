// @ts-check
/* ============================================================================
 * Athéna — Commentaires sur Code, Aperçu HTML & Navigateur (docs/comments-ui.js)
 * Permet d'annoter une ligne/sélection du visualiseur de code, un aperçu HTML
 * ou une page du navigateur, puis d'injecter proprement ces commentaires dans
 * la requête envoyée au modèle.
 * ============================================================================ */
(function (root) {
  'use strict';

  /**
   * @typedef {{ id: string, source: 'code'|'preview'|'browser', target: string, excerpt?: string, text: string }} AthenaComment
   */

  /** @type {AthenaComment[]} */
  let comments = [];
  /** @type {HTMLElement | null} */
  let activePopover = null;

  function closePopover() {
    if (activePopover) {
      activePopover.remove();
      activePopover = null;
    }
  }

  function renderBar() {
    if (typeof document === 'undefined') return;
    const bar = document.getElementById('athena-comments-bar');
    if (!bar) return;
    if (!comments.length) {
      bar.hidden = true;
      bar.replaceChildren();
      return;
    }
    const frag = document.createDocumentFragment();
    for (let i = 0; i < comments.length; i++) {
      const c = comments[i];
      const chip = document.createElement('div');
      chip.className = 'athena-comment-chip';
      const meta = document.createElement('span');
      meta.className = 'athena-comment-meta';
      meta.textContent = c.target;
      meta.title = c.excerpt ? (c.target + ' — ' + c.excerpt) : c.target;
      const txt = document.createElement('span');
      txt.className = 'athena-comment-text';
      txt.textContent = c.text;
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'athena-comment-del';
      del.setAttribute('aria-label', 'Supprimer ce commentaire');
      del.textContent = '×';
      del.addEventListener('click', () => removeComment(c.id));
      chip.append(meta, txt, del);
      frag.appendChild(chip);
    }
    bar.replaceChildren(frag);
    bar.hidden = false;
  }

  /**
   * @param {{ source: 'code'|'preview'|'browser', target: string, excerpt?: string, text: string }} item
   */
  function addComment(item) {
    const text = String(item && item.text || '').trim();
    if (!text) return null;
    /** @type {AthenaComment} */
    const c = {
      id: 'c_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6),
      source: item.source || 'code',
      target: String(item.target || 'Élément').trim().slice(0, 120),
      excerpt: item.excerpt ? String(item.excerpt).trim().slice(0, 240) : '',
      text: text.slice(0, 1000),
    };
    comments.push(c);
    renderBar();
    const saisie = /** @type {HTMLTextAreaElement | null} */ (document.getElementById('saisie'));
    if (saisie) {
      saisie.dispatchEvent(new Event('input', { bubbles: true }));
      try { saisie.focus(); } catch (_) {}
    }
    return c;
  }

  /** @param {string} id */
  function removeComment(id) {
    comments = comments.filter((c) => c.id !== id);
    renderBar();
  }

  function clearComments() {
    comments = [];
    renderBar();
  }

  /**
   * Consomme et formate les commentaires en attente pour les préfixer au prompt envoyé au modèle.
   * @returns {string}
   */
  function consumeFormatted() {
    if (!comments.length) return '';
    const lines = comments.map((c) => {
      const kind = c.source === 'browser' ? 'Navigateur' : (c.source === 'preview' ? 'Interpréteur HTML' : 'Code');
      const ex = c.excerpt ? ('\n> Extrait : `' + c.excerpt.replace(/\s+/g, ' ').slice(0, 180) + '`') : '';
      return '- [' + kind + ' · ' + c.target + '] ' + c.text + ex;
    });
    clearComments();
    return 'Commentaires joints :\n' + lines.join('\n');
  }

  function count() {
    return comments.length;
  }

  /**
   * Ouvre un popover compact pour ajouter un commentaire sur la cible courante.
   * @param {{ anchor?: HTMLElement | null, source: 'code'|'preview'|'browser', target: string, excerpt?: string }} opts
   */
  function openCommentModal(opts) {
    if (typeof document === 'undefined') return;
    closePopover();
    const pop = document.createElement('div');
    pop.className = 'athena-comment-pop';
    pop.setAttribute('role', 'dialog');
    pop.setAttribute('aria-label', 'Ajouter un commentaire');

    const head = document.createElement('div');
    head.className = 'athena-comment-pop-head';
    const lbl = document.createElement('span');
    lbl.className = 'athena-comment-pop-target';
    lbl.textContent = opts.target || 'Commentaire';
    const btnClose = document.createElement('button');
    btnClose.type = 'button';
    btnClose.className = 'rside-ico-btn';
    btnClose.setAttribute('aria-label', 'Fermer');
    btnClose.textContent = '×';
    btnClose.addEventListener('click', closePopover);
    head.append(lbl, btnClose);

    const ta = document.createElement('textarea');
    ta.className = 'athena-comment-pop-input';
    ta.rows = 3;
    ta.placeholder = 'Écrire un commentaire pour Athéna… (Entrée pour ajouter)';
    ta.setAttribute('aria-label', 'Texte du commentaire');

    const foot = document.createElement('div');
    foot.className = 'athena-comment-pop-foot';
    const btnCancel = document.createElement('button');
    btnCancel.type = 'button';
    btnCancel.className = 'ui-button';
    btnCancel.dataset.variant = 'ghost';
    btnCancel.dataset.size = 'sm';
    btnCancel.textContent = 'Annuler';
    btnCancel.addEventListener('click', closePopover);

    const btnSave = document.createElement('button');
    btnSave.type = 'button';
    btnSave.className = 'ui-button';
    btnSave.dataset.variant = 'primary';
    btnSave.dataset.size = 'sm';
    btnSave.textContent = 'Ajouter';
    const valider = () => {
      const val = ta.value.trim();
      if (!val) return;
      addComment({ source: opts.source, target: opts.target, excerpt: opts.excerpt, text: val });
      closePopover();
    };
    btnSave.addEventListener('click', valider);
    ta.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); valider(); }
      else if (e.key === 'Escape') { e.preventDefault(); closePopover(); }
    });
    foot.append(btnCancel, btnSave);
    pop.append(head, ta, foot);

    document.body.appendChild(pop);
    activePopover = pop;

    if (opts.anchor && typeof opts.anchor.getBoundingClientRect === 'function') {
      const r = opts.anchor.getBoundingClientRect();
      const top = Math.min(window.innerHeight - 190, Math.max(12, r.bottom + 8));
      const left = Math.min(window.innerWidth - 336, Math.max(12, r.right - 320));
      pop.style.top = top + 'px';
      pop.style.left = left + 'px';
    } else {
      pop.style.top = '64px';
      pop.style.right = '24px';
    }
    setTimeout(() => { try { ta.focus(); } catch (_) {} }, 10);
  }

  function initWire() {
    if (typeof document === 'undefined') return;
    const btnNav = document.getElementById('navigateur-comment');
    if (btnNav && btnNav.dataset.commentBound !== '1') {
      btnNav.dataset.commentBound = '1';
      btnNav.addEventListener('click', () => {
        const urlIn = /** @type {HTMLInputElement | null} */ (document.getElementById('navigateur-url'));
        const url = (urlIn && urlIn.value.trim()) || 'Navigateur';
        openCommentModal({ anchor: btnNav, source: 'browser', target: url });
      });
    }
    document.addEventListener('mousedown', (ev) => {
      if (!activePopover) return;
      const t = /** @type {Node | null} */ (ev.target);
      if (t && !activePopover.contains(t)) closePopover();
    });
  }

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initWire);
    else initWire();
  }

  const api = {
    addComment,
    removeComment,
    clearComments,
    consumeFormatted,
    count,
    openCommentModal,
    list: () => comments.slice(),
  };

  if (typeof window !== 'undefined') /** @type {any} */ (window).AthenaComments = api;
  if (typeof root !== 'undefined' && root && (typeof window === 'undefined' || root !== window)) /** @type {any} */ (root).AthenaComments = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
