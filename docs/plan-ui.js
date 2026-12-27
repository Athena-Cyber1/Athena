// @ts-check
/* ============================================================================
 * Athéna — Live Plan Checklist UI (docs/plan-ui.js)
 * Reproduit fidèlement le design de la checklist d'étapes :
 * - done        : cercle + coche fine muette + texte muet
 * - in_progress : grille animée 2×2 points + texte blanc gras
 * - pending     : cercle vide fin + texte blanc net
 * ============================================================================ */
(function (root) {
  'use strict';

  /**
   * @typedef {'pending'|'in_progress'|'done'|'skipped'} PlanStepStatus
   * @typedef {{ title: string, status: PlanStepStatus }} PlanStep
   */

  let lastFingerprint = '';

  /**
   * Parse des lignes texte (`[x] ...`, `[-] ...`, `[ ] ...`) ou objets `{title, status}`
   * en tableau normalisé de PlanStep.
   * @param {Array<string | { title?: string, status?: string }>} raw
   * @returns {PlanStep[]}
   */
  function normalizeSteps(raw) {
    if (!Array.isArray(raw)) return [];
    /** @type {PlanStep[]} */
    const out = [];
    for (let i = 0; i < raw.length && out.length < 12; i++) {
      const it = raw[i];
      if (!it) continue;
      if (typeof it === 'object') {
        const title = String(it.title || '').trim();
        if (!title) continue;
        const stRaw = String(it.status || 'pending').toLowerCase();
        /** @type {PlanStepStatus} */
        const status = stRaw === 'done' ? 'done'
          : (stRaw === 'in_progress' ? 'in_progress' : (stRaw === 'skipped' ? 'skipped' : 'pending'));
        out.push({ title, status });
        continue;
      }
      const s = String(it).replace(/^\s*(?:[-*+]|\d+[.)])\s*/, '').trim();
      if (!s) continue;
      const m = s.match(/^\[(x|X|✓|✔|-|~|>|\s?)\]\s*(.+)$/);
      if (m) {
        const mark = m[1];
        const title = m[2].trim();
        if (!title) continue;
        /** @type {PlanStepStatus} */
        const status = (mark === 'x' || mark === 'X' || mark === '✓' || mark === '✔')
          ? 'done'
          : ((mark === '-' || mark === '~' || mark === '>') ? 'in_progress' : 'pending');
        out.push({ title, status });
      } else {
        out.push({ title: s, status: 'pending' });
      }
    }
    return out;
  }

  /**
   * Crée l'icône SVG/DOM correspondant exactement au screen :
   * - done        : cercle fin + coche
   * - in_progress : grille 2×2 points animés
   * - pending     : cercle fin vide
   * @param {PlanStepStatus} status
   * @returns {HTMLElement}
   */
  function createStatusIcon(status) {
    const wrap = document.createElement('span');
    wrap.className = 'athena-plan-ico status-' + status;
    wrap.setAttribute('aria-hidden', 'true');

    if (status === 'in_progress') {
      const grid = document.createElement('span');
      grid.className = 'athena-plan-dots';
      for (let i = 0; i < 4; i++) {
        const dot = document.createElement('span');
        dot.className = 'athena-plan-dot';
        grid.appendChild(dot);
      }
      wrap.appendChild(grid);
      return wrap;
    }

    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('class', 'athena-plan-svg');
    const circle = document.createElementNS(ns, 'circle');
    circle.setAttribute('cx', '8');
    circle.setAttribute('cy', '8');
    circle.setAttribute('r', '6.25');
    svg.appendChild(circle);

    if (status === 'done') {
      const check = document.createElementNS(ns, 'path');
      check.setAttribute('d', 'M5.2 8.2 7.1 10.1 10.9 6.1');
      svg.appendChild(check);
    }
    wrap.appendChild(svg);
    return wrap;
  }

  /**
   * Retourne ou crée la carte Live Plan (#athena-plan-card) ancrée proprement
   * juste au-dessus du composeur (#form).
   * @returns {HTMLElement | null}
   */
  function ensureCard() {
    if (typeof document === 'undefined') return null;
    let card = document.getElementById('athena-plan-card');
    if (card) return card;
    const form = document.getElementById('form');
    if (!form || !form.parentNode) return null;
    card = document.createElement('section');
    card.id = 'athena-plan-card';
    card.className = 'athena-plan-card';
    card.setAttribute('role', 'status');
    card.setAttribute('aria-label', 'Plan en cours');
    card.hidden = true;
    const list = document.createElement('ol');
    list.className = 'athena-plan-list';
    card.appendChild(list);
    form.parentNode.insertBefore(card, form);
    return card;
  }

  /**
   * Met à jour la carte Live Plan sans scintillement (empreinte JSON).
   * @param {Array<string | { title?: string, status?: string }>} rawSteps
   * @returns {PlanStep[]}
   */
  function renderPlan(rawSteps) {
    const steps = normalizeSteps(rawSteps);
    const card = ensureCard();
    if (!card) return steps;
    if (!steps.length) {
      lastFingerprint = '';
      card.hidden = true;
      const listEl = card.querySelector('.athena-plan-list');
      if (listEl) listEl.replaceChildren();
      return steps;
    }
    const fp = steps.map((s) => s.status + ':' + s.title).join('|');
    if (fp === lastFingerprint && !card.hidden) return steps;
    lastFingerprint = fp;

    const listEl = card.querySelector('.athena-plan-list');
    if (!listEl) return steps;
    const frag = document.createDocumentFragment();
    for (let i = 0; i < steps.length; i++) {
      const st = steps[i];
      const li = document.createElement('li');
      li.className = 'athena-plan-step status-' + st.status;
      const ico = createStatusIcon(st.status);
      const lbl = document.createElement('span');
      lbl.className = 'athena-plan-title';
      lbl.textContent = st.title;
      li.append(ico, lbl);
      frag.appendChild(li);
    }
    listEl.replaceChildren(frag);
    card.hidden = false;
    return steps;
  }

  function clearPlan() {
    renderPlan([]);
  }

  /**
   * Convertit des étapes en lignes canoniques `[x]` / `[-]` / `[ ]` pour persistance & prompt.
   * @param {Array<string | { title?: string, status?: string }>} rawSteps
   * @returns {string[]}
   */
  function toPromptLines(rawSteps) {
    return normalizeSteps(rawSteps).map((s) => {
      const mark = s.status === 'done' ? '[x]' : (s.status === 'in_progress' ? '[-]' : '[ ]');
      return mark + ' ' + s.title;
    });
  }

  const api = {
    normalizeSteps,
    renderPlan,
    clearPlan,
    toPromptLines,
  };

  if (typeof window !== 'undefined') /** @type {any} */ (window).AthenaPlanUI = api;
  if (typeof root !== 'undefined' && root && (typeof window === 'undefined' || root !== window)) /** @type {any} */ (root).AthenaPlanUI = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
