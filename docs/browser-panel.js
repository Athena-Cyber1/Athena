// @ts-check
/* ============================================================================
 * Athéna — Contrôleur Redimensionnement Sidebar Droite & Navigateur
 * (docs/browser-panel.js)
 * Garantit un glisser-déposer 144 FPS sur #navigateur-bord MÊME lorsque la
 * WebView2 enfant (athena-browser) ou un iframe est actif dans la sidebar.
 * ============================================================================ */
(function () {
  'use strict';

  function initResizerSidebarDroite() {
    var bord = document.getElementById('navigateur-bord');
    var rside = document.getElementById('sidebar-droite');
    if (!bord || !rside || bord.dataset.athenaResizeBound === '1') return;
    bord.dataset.athenaResizeBound = '1';

    var glisse = false;
    var overlay = null;

    function creerVoileDrag() {
      if (overlay) return;
      overlay = document.createElement('div');
      overlay.style.cssText = 'position:fixed;inset:0;z-index:9999;cursor:col-resize;background:transparent;';
      document.body.appendChild(overlay);
    }

    function retirerVoileDrag() {
      if (overlay) { overlay.remove(); overlay = null; }
    }

    function appliquerLargeur(px) {
      var min = 260;
      var max = Math.max(360, Math.round(window.innerWidth) - 260);
      var clamped = Math.round(Math.min(Math.max(px, min), max));
      document.documentElement.style.setProperty('--hud-largeur', clamped + 'px');
      return clamped;
    }

    bord.addEventListener('pointerdown', function (e) {
      glisse = true;
      bord.classList.add('drague');
      rside.classList.add('resizing');
      creerVoileDrag();
      /* Masque temporairement la WebView2 enfant pendant le glisser pour éviter
         que le HWND frère n'intercepte WM_MOUSEMOVE quand on élargit/rétrécit. */
      var wTauri = /** @type {any} */ (window).AthenaTauri;
      if (wTauri && typeof wTauri.setBrowserDragging === 'function') {
        wTauri.setBrowserDragging(true);
      }
      try { bord.setPointerCapture(e.pointerId); } catch (_) {}
      e.preventDefault();
      e.stopPropagation();
    }, true);

    window.addEventListener('pointermove', function (e) {
      if (!glisse) return;
      appliquerLargeur(window.innerWidth - e.clientX);
    });

    function finGlisse() {
      if (!glisse) return;
      glisse = false;
      bord.classList.remove('drague');
      rside.classList.remove('resizing');
      retirerVoileDrag();
      var w = Math.round(rside.getBoundingClientRect().width);
      if (w >= 260) {
        try { localStorage.setItem('athena_largeur_hud', String(w)); } catch (_) {}
      }
      var wTauri2 = /** @type {any} */ (window).AthenaTauri;
      if (wTauri2 && typeof wTauri2.setBrowserDragging === 'function') {
        wTauri2.setBrowserDragging(false);
      }
      try { window.dispatchEvent(new Event('resize')); } catch (_) {}
    }

    window.addEventListener('pointerup', finGlisse);
    window.addEventListener('pointercancel', finGlisse);
  }

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', initResizerSidebarDroite);
    } else {
      initResizerSidebarDroite();
    }
  }
})();
