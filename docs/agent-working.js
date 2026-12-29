// @ts-check
/* ============================================================================
 * Athéna — Indicateur d'activité BoardUI Agent Thinking ("working")
 * Reproduction fidèle de https://www.boardui.com/components/agent-thinking
 * (variant="wave" : grille 3×3 vague diagonale + label "working" shimmer,
 * sans chronomètre), aligné dans la colonne du fil et masqué pendant la réflexion.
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
  /** @type {HTMLSpanElement | null} */
  var labelEl = null;
  /** @type {HTMLSpanElement[]} */
  var dotEls = [];
  /** @type {ReturnType<typeof setInterval> | null} */
  var waveInterval = null;
  /** @type {MutationObserver | null} */
  var msgsObserver = null;
  /** @type {ReturnType<typeof setTimeout> | null} */
  var hideTimer = null;
  var active = false;
  var currentLabel = 'working';
  var phase = 0;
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
    label.setAttribute('aria-label', currentLabel);
    label.textContent = currentLabel;
    labelEl = label;

    wrap.append(dots, label);
    rootEl = wrap;
    return rootEl;
  }

  /**
   * Change le libellé affiché ("working" par défaut, "write" lors de l'écriture de fichier).
   * @param {string} txt
   */
  function setLabel(txt) {
    var clean = String(txt || '').trim() === 'write' ? 'write' : 'working';
    currentLabel = clean;
    if (labelEl) {
      labelEl.textContent = clean;
      labelEl.setAttribute('aria-label', clean);
    }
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

  function startLoop() {
    if (!waveInterval && !prefersReducedMotion()) {
      phase = 0;
      waveInterval = setInterval(function () {
        if (!active || (typeof document !== 'undefined' && document.hidden)) return;
        phase = (phase + DOTS_PHASE_STEP) % 1;
        var ops = dotOpacitiesWave(phase);
        for (var i = 0; i < dotEls.length; i++) {
          dotEls[i].style.opacity = String(ops[i]);
        }
      }, DOTS_TICK_MS);
    }
  }

  function stopLoop() {
    if (waveInterval) { clearInterval(waveInterval); waveInterval = null; }
  }

  function isReasoningNow() {
    return typeof document !== 'undefined' && Boolean(document.body && document.body.classList.contains('athena-reflexion-en-cours'));
  }

  /**
   * @param {boolean} on
   * @param {boolean} [immediate]
   */
  function setActive(on, immediate) {
    var next = Boolean(on) && !isReasoningNow();
    if (next) {
      if (hideTimer) { clearTimeout(hideTimer); hideTimer = null; }
      if (active) { keepAtBottom(); return; }
      active = true;
      var elOn = ensureElement();
      if (!elOn) return;
      bindMsgsObserver();
      elOn.hidden = false;
      keepAtBottom();
      startLoop();
      return;
    }

    var doHide = function () {
      hideTimer = null;
      if (!active) return;
      active = false;
      stopLoop();
      var elOff = ensureElement();
      if (elOff) {
        elOff.hidden = true;
        if (elOff.parentNode) elOff.parentNode.removeChild(elOff);
      }
      setLabel('working');
    };

    var genStillRunning = typeof document !== 'undefined'
      && Boolean(document.body && document.body.classList.contains('athena-gen-en-cours'));
    if (immediate || isReasoningNow() || !genStillRunning) {
      if (hideTimer) { clearTimeout(hideTimer); hideTimer = null; }
      doHide();
    } else if (active && !hideTimer) {
      // Anti-scintillement : attend 180 ms avant de masquer uniquement pendant une génération active
      hideTimer = setTimeout(doHide, 180);
    }
  }

  function syncFromBody() {
    if (typeof document === 'undefined' || !document.body) return;
    var enGen = document.body.classList.contains('athena-gen-en-cours');
    var enRefl = document.body.classList.contains('athena-reflexion-en-cours');
    setActive(enGen && !enRefl);
  }

  function init() {
    if (typeof document === 'undefined' || !document.body) return;
    bindMsgsObserver();
    var wAny = typeof window !== 'undefined' ? /** @type {any} */ (window) : null;
    if (wAny && wAny.AthenaStore && typeof wAny.AthenaStore.subscribe === 'function') {
      wAny.AthenaStore.subscribe('phase', function (p) {
        setActive(p !== 'idle' && p !== 'reasoning');
      });
    }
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
    setLabel: setLabel,
    getLabel: function () { return currentLabel; },
    syncFromBody: syncFromBody,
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
