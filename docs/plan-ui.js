// @ts-check
/* ============================================================================
 * Athéna — Live Plan Checklist UI (docs/plan-ui.js)
 * - done        : pastille émeraude + coche animée
 * - in_progress : grille 2×2 bleue pulsante + halo doux + progression fluide
 * - pending     : cercle net lisible
 * - En-tête spacieux (titre + badge % + toggle 32px) & barre de progression
 *   GPU (scaleX) + transition fluide repli/dépli + auto-sync harnais.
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
  /** @type {Map<string, PlanStepStatus>} */
  let prevStatusByTitle = new Map();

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
    svg.setAttribute('viewBox', '0 0 18 18');
    svg.setAttribute('class', 'athena-plan-svg');
    const circle = document.createElementNS(ns, 'circle');
    circle.setAttribute('cx', '9');
    circle.setAttribute('cy', '9');
    circle.setAttribute('r', '7');
    svg.appendChild(circle);

    if (status === 'done') {
      const check = document.createElementNS(ns, 'path');
      check.setAttribute('class', 'athena-plan-check');
      check.setAttribute('d', 'M5.6 9.3 7.9 11.6 12.6 6.7');
      svg.appendChild(check);
    }
    wrap.appendChild(svg);
    return wrap;
  }

  /** @returns {HTMLElement} */
  function createChevron() {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('class', 'athena-plan-chev');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(ns, 'path');
    path.setAttribute('d', 'm4 6 4 4 4-4');
    svg.appendChild(path);
    return /** @type {any} */ (svg);
  }

  /** @returns {HTMLElement | null} */
  function ensureCard() {
    if (typeof document === 'undefined') return null;
    let card = document.getElementById('athena-plan-card');
    if (!card) {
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
    }

    let listEl = card.querySelector('.athena-plan-list');
    if (!listEl) {
      listEl = document.createElement('ol');
      listEl.className = 'athena-plan-list';
      card.appendChild(listEl);
    }

    if (!card.querySelector('.athena-plan-head')) {
      const head = document.createElement('div');
      head.className = 'athena-plan-head';

      const headLeft = document.createElement('div');
      headLeft.className = 'athena-plan-head-left';

      const pulse = document.createElement('span');
      pulse.className = 'athena-plan-live-dot';
      pulse.setAttribute('aria-hidden', 'true');

      const title = document.createElement('span');
      title.className = 'athena-plan-heading';
      title.textContent = 'Plan';

      const pct = document.createElement('span');
      pct.className = 'athena-plan-pct';
      pct.textContent = '0%';

      headLeft.append(pulse, title, pct);

      const toggle = document.createElement('button');
      toggle.type = 'button';
      toggle.className = 'athena-plan-toggle';
      toggle.setAttribute('aria-label', 'Replier ou déplier le plan');
      const countSpan = document.createElement('span');
      countSpan.className = 'athena-plan-count';
      countSpan.textContent = '0/0';
      toggle.append(countSpan, createChevron());
      toggle.addEventListener('click', (e) => {
        e.stopPropagation();
        collapsed = !collapsed;
        lastFingerprint = '';
        renderPlan(currentSteps);
      });

      head.append(headLeft, toggle);
      head.addEventListener('click', () => {
        collapsed = !collapsed;
        lastFingerprint = '';
        renderPlan(currentSteps);
      });
      card.insertBefore(head, listEl);
    }

    if (!card.querySelector('.athena-plan-progress')) {
      const progress = document.createElement('div');
      progress.className = 'athena-plan-progress';
      progress.setAttribute('aria-hidden', 'true');
      const fill = document.createElement('div');
      fill.className = 'athena-plan-progress-fill';
      progress.appendChild(fill);
      card.insertBefore(progress, listEl);
    }

    return card;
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
      prevStatusByTitle = new Map();
      card.hidden = true;
      card.classList.remove('is-collapsed', 'is-complete', 'is-active');
      const listEl = card.querySelector('.athena-plan-list');
      if (listEl) listEl.replaceChildren();
      return steps;
    }
    const fp = (collapsed ? 'C|' : 'E|') + steps.map((s) => s.status + ':' + s.title).join('|');
    if (fp === lastFingerprint && !card.hidden) return steps;
    lastFingerprint = fp;

    const listEl = card.querySelector('.athena-plan-list');
    if (!listEl) return steps;

    const doneCount = steps.filter((s) => s.status === 'done' || s.status === 'skipped').length;
    const ratio = steps.length ? Math.max(0, Math.min(1, doneCount / steps.length)) : 0;
    const pctNum = Math.round(ratio * 100);
    const hasActive = steps.some((s) => s.status === 'in_progress');
    const isComplete = steps.length > 0 && doneCount === steps.length;

    card.classList.toggle('is-collapsed', collapsed);
    card.classList.toggle('is-complete', isComplete);
    card.classList.toggle('is-active', hasActive && !isComplete);

    const headingEl = card.querySelector('.athena-plan-heading');
    if (headingEl) headingEl.textContent = isComplete ? 'Plan terminé' : (hasActive ? 'Plan en cours' : 'Plan');

    const pctEl = card.querySelector('.athena-plan-pct');
    if (pctEl) pctEl.textContent = pctNum + '%';

    const countEl = card.querySelector('.athena-plan-count');
    if (countEl) countEl.textContent = doneCount + '/' + steps.length;

    const toggleBtn = card.querySelector('.athena-plan-toggle');
    if (toggleBtn) toggleBtn.setAttribute('aria-expanded', collapsed ? 'false' : 'true');

    const fillEl = /** @type {HTMLElement | null} */ (card.querySelector('.athena-plan-progress-fill'));
    if (fillEl) {
      fillEl.style.transform = `scaleX(${ratio.toFixed(4)})`;
    }

    const visibleSteps = collapsed
      ? [steps.find((s) => s.status === 'in_progress') || steps.find((s) => s.status === 'pending') || steps[steps.length - 1]]
      : steps;

    const frag = document.createDocumentFragment();
    for (let i = 0; i < visibleSteps.length; i++) {
      const st = visibleSteps[i];
      if (!st) continue;
      const li = document.createElement('li');
      const prevSt = prevStatusByTitle.get(st.title);
      const justDone = st.status === 'done' && prevSt && prevSt !== 'done';
      li.className = 'athena-plan-step status-' + st.status + (justDone ? ' just-done' : '');
      li.style.setProperty('--step-i', String(i));
      const ico = createStatusIcon(st.status);
      const lbl = document.createElement('span');
      lbl.className = 'athena-plan-title';
      lbl.textContent = st.title;
      li.append(ico, lbl);
      frag.appendChild(li);
    }
    listEl.replaceChildren(frag);
    prevStatusByTitle = new Map(steps.map((s) => [s.title, s.status]));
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
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
