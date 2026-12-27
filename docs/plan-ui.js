// @ts-check
/* ============================================================================
 * Athéna — Live Plan Checklist UI (docs/plan-ui.js)
 * - done        : cercle + coche fine muette + texte muet
 * - in_progress : grille animée 2×2 points + texte blanc gras
 * - pending     : cercle vide fin + texte net
 * - Repliable en 1 ligne (étape active + compteur N/M) et auto-sync harnais.
 * ============================================================================ */
(function (root) {
  'use strict';

  /**
   * @typedef {'pending'|'in_progress'|'done'|'skipped'} PlanStepStatus
   * @typedef {{ title: string, status: PlanStepStatus }} PlanStep
   */

  let lastFingerprint = '';
  let collapsed = false;
  /** @type {PlanStep[]} */
  let currentSteps = [];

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

  /** @param {PlanStepStatus} status @returns {HTMLElement} */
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

  /** @returns {HTMLElement | null} */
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

  /** @param {HTMLElement} card */
  function ensureToggle(card) {
    let btn = /** @type {HTMLButtonElement | null} */ (card.querySelector('.athena-plan-toggle'));
    if (!btn) {
      btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'athena-plan-toggle';
      btn.setAttribute('aria-label', 'Replier ou déplier le plan');
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        collapsed = !collapsed;
        lastFingerprint = '';
        renderPlan(currentSteps);
      });
      card.appendChild(btn);
    }
    return btn;
  }

  /**
   * Met à jour la carte Live Plan sans scintillement (empreinte JSON).
   * @param {Array<string | { title?: string, status?: string }>} rawSteps
   * @returns {PlanStep[]}
   */
  function renderPlan(rawSteps) {
    const steps = normalizeSteps(rawSteps);
    currentSteps = steps;
    const card = ensureCard();
    if (!card) return steps;
    if (!steps.length) {
      lastFingerprint = '';
      collapsed = false;
      card.hidden = true;
      card.classList.remove('is-collapsed');
      const listEl = card.querySelector('.athena-plan-list');
      if (listEl) listEl.replaceChildren();
      return steps;
    }
    const fp = (collapsed ? 'C|' : 'E|') + steps.map((s) => s.status + ':' + s.title).join('|');
    if (fp === lastFingerprint && !card.hidden) return steps;
    lastFingerprint = fp;

    const listEl = card.querySelector('.athena-plan-list');
    if (!listEl) return steps;
    const doneCount = steps.filter((s) => s.status === 'done').length;
    const toggleBtn = ensureToggle(card);
    toggleBtn.textContent = doneCount + '/' + steps.length;
    toggleBtn.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
    card.classList.toggle('is-collapsed', collapsed);

    const visibleSteps = collapsed
      ? [steps.find((s) => s.status === 'in_progress') || steps.find((s) => s.status === 'pending') || steps[steps.length - 1]]
      : steps;

    const frag = document.createDocumentFragment();
    for (let i = 0; i < visibleSteps.length; i++) {
      const st = visibleSteps[i];
      if (!st) continue;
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

  /**
   * Auto-sync harnais : fait avancer l'étape `in_progress` → `done` (et active la suivante)
   * si le modèle enchaîne des outils sans ré-émettre un `update_plan` intermédiaire.
   * @returns {string[]}
   */
  function autoAdvance() {
    if (!currentSteps.length) return [];
    const copy = currentSteps.map((s) => ({ title: s.title, status: s.status }));
    const activeIdx = copy.findIndex((s) => s.status === 'in_progress');
    if (activeIdx >= 0) {
      copy[activeIdx].status = 'done';
      const nextIdx = copy.findIndex((s, i) => i > activeIdx && s.status === 'pending');
      if (nextIdx >= 0) copy[nextIdx].status = 'in_progress';
    } else {
      const firstPend = copy.findIndex((s) => s.status === 'pending');
      if (firstPend >= 0) copy[firstPend].status = 'in_progress';
    }
    renderPlan(copy);
    return toPromptLines(copy);
  }

  /**
   * Marque toutes les étapes restantes `done` lorsque le tour final vérifié est terminé.
   * @returns {string[]}
   */
  function markAllDone() {
    if (!currentSteps.length) return [];
    const copy = currentSteps.map((s) => ({ title: s.title, status: /** @type {PlanStepStatus} */ (s.status === 'skipped' ? 'skipped' : 'done') }));
    renderPlan(copy);
    return toPromptLines(copy);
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
    autoAdvance,
    markAllDone,
    clearPlan,
    toPromptLines,
  };

  if (typeof window !== 'undefined') /** @type {any} */ (window).AthenaPlanUI = api;
  if (typeof root !== 'undefined' && root && (typeof window === 'undefined' || root !== window)) /** @type {any} */ (root).AthenaPlanUI = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
