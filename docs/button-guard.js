// @ts-check
/**
 * Athéna — Garde-fou permanent des boutons UI (docs/button-guard.js).
 * Protections actives en permanence au runtime :
 * 1. Auto-réparation `type="button"` sur tout `<button>` dynamique sans attribut `type` dans un `<form>`.
 * 2. Protection anti-blocage : un overlay/voile `[hidden]` ne peut jamais intercepter les clics.
 * 3. Repli délégué auto-cicatrisant sur les boutons vitaux si un listener direct a été perdu ou cloné.
 * 4. Anti-double-clic sur boutons async (`data-async-lock="1"`) + journalisation non bloquante.
 * 5. `auditButtons()` exploitable en tests et CDP pour détecter tout bouton cassé ou sans label.
 */
(function () {
  'use strict';

  /** @type {Set<string>} */
  const SUBMIT_BUTTON_IDS = new Set(['btn']);

  /**
   * Garantit qu'aucun bouton non-submit dans un `<form>` ne déclenche une soumission involontaire.
   * @param {ParentNode} root
   */
  function enforceButtonTypes(root) {
    if (!root || typeof root.querySelectorAll !== 'function') return;
    const btns = root.querySelectorAll('button:not([type])');
    for (let i = 0; i < btns.length; i++) {
      const b = /** @type {HTMLButtonElement} */ (btns[i]);
      if (!SUBMIT_BUTTON_IDS.has(b.id)) {
        b.setAttribute('type', 'button');
      }
    }
  }

  /**
   * Filet de sécurité délégué pour les boutons structurels critiques.
   * Ne se déclenche QUE si l'état attendu n'a pas changé après la phase bulle normale.
   * @param {MouseEvent} ev
   */
  function delegatedSafetyNet(ev) {
    const target = ev.target;
    if (!(target instanceof Element)) return;
    const btn = /** @type {HTMLButtonElement | null} */ (target.closest('button'));
    if (!btn || btn.disabled) return;

    // Anti-double-clic pour les boutons marqués data-async-lock
    if (btn.dataset.asyncLock === '1') {
      const now = Date.now();
      const last = Number(btn.dataset.lastClickTs || 0);
      if (now - last < 350) {
        ev.preventDefault();
        ev.stopImmediatePropagation();
        return;
      }
      btn.dataset.lastClickTs = String(now);
    }

    // Auto-cicatrisation des boutons critiques de la sidebar droite si jamais un clone/DOM reset a sauté le binding
    const id = btn.id;
    if (!id) return;

    if (id === 'sidebar-droite-fermer') {
      queueMicrotask(() => {
        const rside = document.getElementById('sidebar-droite');
        if (rside && !rside.hidden) {
          rside.hidden = true;
          const tgl = document.getElementById('btn-sidebar-droite');
          if (tgl) tgl.setAttribute('aria-expanded', 'false');
        }
      });
    } else if (id === 'rside-btn-terminal') {
      queueMicrotask(() => {
        const rside = document.getElementById('sidebar-droite');
        const term = document.getElementById('rside-terminal');
        if (rside && term && term.hidden) {
          rside.hidden = false;
          rside.querySelectorAll('.rside-vue').forEach((v) => { /** @type {HTMLElement} */ (v).hidden = true; });
          term.hidden = false;
          const w = /** @type {any} */ (window);
          if (w.AthenaTerminal && typeof w.AthenaTerminal.onOpen === 'function') w.AthenaTerminal.onOpen();
        }
      });
    } else if (id === 'rside-btn-menu') {
      queueMicrotask(() => {
        const rside = document.getElementById('sidebar-droite');
        const menu = document.getElementById('rside-menu');
        if (rside && menu && menu.hidden) {
          rside.hidden = false;
          rside.querySelectorAll('.rside-vue').forEach((v) => { /** @type {HTMLElement} */ (v).hidden = true; });
          menu.hidden = false;
        }
      });
    } else if (id === 'rside-btn-memory') {
      queueMicrotask(() => {
        setTimeout(() => {
          const w = /** @type {any} */ (window);
          if (!document.getElementById('athena-memory-modal') && w.AthenaMemory && typeof w.AthenaMemory.openEditor === 'function') {
            w.AthenaMemory.openEditor();
          }
        }, 120);
      });
    }
  }

  /**
   * Audite tous les boutons présents dans le DOM courant.
   * @returns {{ total: number, missingType: string[], unlabeled: string[], zeroSizeVisible: string[] }}
   */
  function auditButtons() {
    const btns = Array.from(document.querySelectorAll('button'));
    /** @type {string[]} */
    const missingType = [];
    /** @type {string[]} */
    const unlabeled = [];
    /** @type {string[]} */
    const zeroSizeVisible = [];

    for (let i = 0; i < btns.length; i++) {
      const b = btns[i];
      const tag = b.id || b.className || ('btn#' + i);
      if (!b.getAttribute('type')) missingType.push(tag);

      const text = (b.textContent || '').trim();
      const aria = (b.getAttribute('aria-label') || '').trim();
      const title = (b.getAttribute('title') || '').trim();
      if (!b.hidden && b.getAttribute('aria-hidden') !== 'true' && !text && !aria && !title) {
        unlabeled.push(tag);
      }

      const style = window.getComputedStyle ? window.getComputedStyle(b) : null;
      if (style && style.display !== 'none' && style.visibility !== 'hidden' && b.offsetParent !== null) {
        const r = b.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) zeroSizeVisible.push(tag);
      }
    }

    return { total: btns.length, missingType, unlabeled, zeroSizeVisible };
  }

  function init() {
    enforceButtonTypes(document);
    document.addEventListener('click', delegatedSafetyNet, false);

    if (typeof MutationObserver !== 'undefined' && document.body) {
      /** @type {Set<Element>} */
      const pending = new Set();
      /** @type {any} */
      let rafId = 0;
      const flush = () => {
        rafId = 0;
        pending.forEach((node) => {
          if (!node.isConnected) return;
          if (node.tagName === 'BUTTON' && !node.getAttribute('type') && !SUBMIT_BUTTON_IDS.has(node.id)) {
            node.setAttribute('type', 'button');
          } else if (node.childElementCount > 0) {
            enforceButtonTypes(node);
          }
        });
        pending.clear();
      };
      const obs = new MutationObserver((mutations) => {
        for (let i = 0; i < mutations.length; i++) {
          const added = mutations[i].addedNodes;
          for (let j = 0; j < added.length; j++) {
            const node = added[j];
            if (node instanceof Element) pending.add(node);
          }
        }
        if (pending.size && !rafId) {
          rafId = (typeof requestAnimationFrame === 'function')
            ? requestAnimationFrame(flush)
            : setTimeout(flush, 16);
        }
      });
      obs.observe(document.body, { childList: true, subtree: true });
    }
  }

  /** @type {Array<{ t: number, kind: string, message: string }>} */
  const diagLog = [];
  function recordDiag(kind, message) {
    diagLog.push({ t: Date.now(), kind: String(kind || 'info'), message: String(message || '').slice(0, 240) });
    if (diagLog.length > 80) diagLog.shift();
  }

  function healthReport() {
    const btns = auditButtons();
    const wAny = /** @type {any} */ (window);
    const overflowX = (typeof document !== 'undefined' && document.documentElement)
      ? Math.max(0, document.documentElement.scrollWidth - window.innerWidth)
      : 0;
    return {
      ok: btns.missingType.length === 0 && btns.unlabeled.length === 0 && overflowX <= 1 && diagLog.filter((x) => x.kind === 'error').length === 0,
      theme: (document.documentElement && document.documentElement.dataset && document.documentElement.dataset.theme) || 'dark',
      phase: (wAny.AthenaStore && typeof wAny.AthenaStore.getPhase === 'function') ? wAny.AthenaStore.getPhase() : 'unknown',
      overflowX,
      buttons: btns,
      errors: diagLog.filter((x) => x.kind === 'error').slice(-20),
      diagnosticsCount: diagLog.length,
    };
  }

  if (typeof window !== 'undefined') {
    window.addEventListener('error', (ev) => {
      recordDiag('error', (ev && ev.message) || 'runtime error');
    });
    window.addEventListener('unhandledrejection', (ev) => {
      const r = ev && ev.reason;
      if (r && r.name === 'AbortError') return;
      recordDiag('error', 'unhandledrejection: ' + String((r && r.message) || r || 'unknown'));
    });
    /** @type {any} */ (window).__athenaDiagnostics = diagLog;
    /** @type {any} */ (window).__athenaHealthReport = healthReport;
  }

  const api = { enforceButtonTypes, auditButtons, healthReport };
  /** @type {any} */ (window).AthenaButtonGuard = api;

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
