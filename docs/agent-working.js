// @ts-check
/* ============================================================================
 * Athéna — Indicateur d'activité BoardUI Agent Thinking ("working")
 * Reproduction fidèle de https://www.boardui.com/components/agent-thinking
 * (variant="wave" : grille 3×3 vague diagonale + label "working" shimmer +
 * chronomètre temps réel 0.0s) qui suit automatiquement le fil de discussion.
 * ============================================================================ */
(function () {
  'use strict';

  var DOTS_GRID = 3;
  var DOTS_TICK_MS = 80;
  var DOTS_TRAIL = 0.3;
  var DOTS_MIN_OPACITY = 0.12;
  var DOTS_PHASE_STEP = 1 / 8;
  var DOTS_SEED = [0.55, 0.3, 0.15, 0.85, 0.55, 0.3, 1, 0.85, 0.55];

  /**
   * @param {number} col
   * @param {number} row
   * @returns {number}
   */
  function dotScalarWave(col, row) {
    var m = DOTS_GRID - 1;
    return ((col + row) / (2 * m)) * (DOTS_GRID / (DOTS_GRID + 1));
  }

  /**
   * @param {number} phase
   * @returns {number[]}
   */
  function dotOpacitiesWave(phase) {
    var out = [];
    for (var i = 0; i < DOTS_GRID * DOTS_GRID; i++) {
      var s = dotScalarWave(i % DOTS_GRID, Math.floor(i / DOTS_GRID));
      var behind = (phase - s + 1) % 1;
      var lit = Math.pow(Math.max(0, 1 - behind / DOTS_TRAIL), 1.5);
      out.push(DOTS_MIN_OPACITY + (1 - DOTS_MIN_OPACITY) * lit);
    }
    return out;
  }

  /** @type {HTMLDivElement | null} */
  var rootEl = null;
  /** @type {HTMLSpanElement[]} */
  var dotEls = [];
  /** @type {HTMLSpanElement | null} */
  var timerEl = null;
  /** @type {ReturnType<typeof setInterval> | null} */
  var waveInterval = null;
  /** @type {ReturnType<typeof setInterval> | null} */
  var timerInterval = null;
  /** @type {MutationObserver | null} */
  var msgsObserver = null;
  var active = false;
  var phase = 0;
  var startedAt = 0;
  var repositioning = false;

  function prefersReducedMotion() {
    try {
      return typeof window !== 'undefined'
        && typeof window.matchMedia === 'function'
        && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    } catch (_) {
      return false;
    }
  }

  function ensureElement() {
    if (rootEl) return rootEl;
    if (typeof document === 'undefined') return null;

    var wrap = document.createElement('div');
    wrap.id = 'athena-agent-working';
    wrap.className = 'bui-agent-thinking';
    wrap.setAttribute('role', 'status');
    wrap.setAttribute('aria-live', 'polite');
    wrap.hidden = true;

    var dots = document.createElement('span');
    dots.className = 'bui-agent-thinking-dots';
    dots.setAttribute('aria-hidden', 'true');
    dotEls = [];
    for (var i = 0; i < DOTS_GRID * DOTS_GRID; i++) {
      var d = document.createElement('span');
      d.className = 'bui-agent-thinking-dot';
      d.style.opacity = String(DOTS_SEED[i]);
      dots.appendChild(d);
      dotEls.push(d);
    }

    var label = document.createElement('span');
    label.className = 'bui-agent-thinking-label';
    label.setAttribute('aria-label', 'working');
    label.textContent = 'working';

    var timer = document.createElement('span');
    timer.className = 'bui-agent-thinking-timer';
    timer.textContent = '0.0s';
    timerEl = timer;

    wrap.append(dots, label, timer);
    rootEl = wrap;
    return rootEl;
  }

  function keepAtBottom() {
    if (!active || repositioning || typeof document === 'undefined') return;
    var msgs = document.getElementById('msgs');
    var el = ensureElement();
    if (!msgs || !el) return;
    if (msgs.lastElementChild !== el) {
      repositioning = true;
      try {
        msgs.appendChild(el);
      } finally {
        repositioning = false;
      }
    }
  }

  function bindMsgsObserver() {
    if (msgsObserver || typeof document === 'undefined' || typeof MutationObserver !== 'function') return;
    var msgs = document.getElementById('msgs');
    if (!msgs) return;
    msgsObserver = new MutationObserver(function () {
      if (active) keepAtBottom();
    });
    msgsObserver.observe(msgs, { childList: true });
  }

  function startLoops() {
    startedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (timerEl) timerEl.textContent = '0.0s';
    if (!timerInterval) {
      timerInterval = setInterval(function () {
        if (!active || !timerEl) return;
        var now = typeof performance !== 'undefined' ? performance.now() : Date.now();
        var sec = Math.max(0, (now - startedAt) / 1000);
        timerEl.textContent = sec.toFixed(1) + 's';
      }, 100);
    }
    if (!waveInterval && !prefersReducedMotion()) {
      phase = 0;
      waveInterval = setInterval(function () {
        if (!active) return;
        phase = (phase + DOTS_PHASE_STEP) % 1;
        var ops = dotOpacitiesWave(phase);
        for (var i = 0; i < dotEls.length; i++) {
          dotEls[i].style.opacity = String(ops[i]);
        }
      }, DOTS_TICK_MS);
    }
  }

  function stopLoops() {
    if (waveInterval) { clearInterval(waveInterval); waveInterval = null; }
    if (timerInterval) { clearInterval(timerInterval); timerInterval = null; }
  }

  /**
   * @param {boolean} on
   */
  function setActive(on) {
    var next = Boolean(on);
    if (next === active) {
      if (next) keepAtBottom();
      return;
    }
    active = next;
    var el = ensureElement();
    if (!el) return;
    if (active) {
      bindMsgsObserver();
      el.hidden = false;
      keepAtBottom();
      startLoops();
    } else {
      stopLoops();
      el.hidden = true;
      if (el.parentNode) el.parentNode.removeChild(el);
    }
  }

  function syncFromBody() {
    if (typeof document === 'undefined' || !document.body) return;
    setActive(document.body.classList.contains('athena-gen-en-cours'));
  }

  function init() {
    if (typeof document === 'undefined' || !document.body) return;
    bindMsgsObserver();
    if (typeof MutationObserver === 'function') {
      new MutationObserver(syncFromBody).observe(document.body, {
        attributes: true,
        attributeFilter: ['class'],
      });
    }
    syncFromBody();
  }

  var api = {
    setActive: setActive,
    isActive: function () { return active; },
    keepAtBottom: keepAtBottom,
  };

  if (typeof window !== 'undefined') {
    /** @type {any} */ (window).AthenaWorking = api;
    if (typeof document !== 'undefined') {
      if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
      } else {
        init();
      }
    }
  }
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})();
