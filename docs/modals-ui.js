// @ts-check
/**
 * Athéna — Utilitaires UI sobres (copie presse-papiers, modale à promesse,
 * toast avec action, téléchargement de fichiers).
 * Extrait de docs/chat-demo.js pour découpler le cœur de conversation de l'UI modale.
 */
(function () {
  'use strict';

  /** @type {HTMLElement | null} */
  let toastActif = null;

  /**
   * Repli synchrone execCommand('copy') garanti sans fuite DOM.
   * @param {string} texte
   * @param {() => void} fini
   */
  function copierTexteRepli(texte, fini) {
    const z = document.createElement('textarea');
    z.value = String(texte ?? '');
    z.setAttribute('readonly', '');
    z.style.position = 'fixed';
    z.style.opacity = '0';
    document.body.appendChild(z);
    try {
      z.select();
      document.execCommand('copy');
      if (typeof fini === 'function') fini();
    } catch { /* copie impossible */ }
    finally { z.remove(); }
  }

  /**
   * Copie un texte et anime brièvement l'icône du bouton en coche.
   * @param {string} texte
   * @param {HTMLElement | null} bouton
   * @param {(nom: string) => Node} [icoSvg]
   */
  function copierTexte(texte, bouton, icoSvg) {
    const spanOrig = bouton && bouton.querySelector ? bouton.querySelector('span') : null;
    const labelOrig = spanOrig ? spanOrig.textContent : '';
    const creerIco = typeof icoSvg === 'function'
      ? icoSvg
      : (nom) => {
          const s = document.createElement('span');
          s.textContent = nom === 'check' ? '✓' : '';
          return s;
        };
    const fini = () => {
      if (!bouton) return;
      if (labelOrig) {
        const spOk = document.createElement('span');
        spOk.textContent = 'Copié';
        bouton.replaceChildren(creerIco('check'), spOk);
      } else {
        bouton.replaceChildren(creerIco('check'));
      }
      bouton.classList.add('copie-ok');
      setTimeout(() => {
        if (!bouton.isConnected) return;
        if (labelOrig) {
          const sp = document.createElement('span');
          sp.textContent = labelOrig;
          bouton.replaceChildren(creerIco('copy'), sp);
        } else {
          bouton.replaceChildren(creerIco('copy'));
        }
        bouton.classList.remove('copie-ok');
      }, 1200);
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(String(texte ?? '')).then(fini).catch(() => copierTexteRepli(texte, fini));
    } else {
      copierTexteRepli(texte, fini);
    }
  }

  /**
   * Modale sobre à promesse (pile Escape, restauration focus, support champ texte).
   * @param {{ titre: string, message: string, champ?: string | null, labelOk?: string, labelAnnuler?: string, danger?: boolean, info?: boolean }} opts
   * @returns {Promise<string | boolean | null>}
   */
  function boiteModale({ titre, message, champ = null, labelOk = 'Confirmer', labelAnnuler = 'Annuler', danger = false, info = false }) {
    return new Promise((resoudre) => {
      const w = /** @type {any} */ (window);
      if (!Array.isArray(w.__modalesAthena)) w.__modalesAthena = [];
      const precedentFocus = /** @type {HTMLElement | null} */ (document.activeElement);
      const voile = document.createElement('div');
      voile.className = 'voile-modale';
      voile.setAttribute('role', 'dialog');
      voile.setAttribute('aria-modal', 'true');
      voile.setAttribute('aria-label', titre);

      const boite = document.createElement('div');
      boite.className = 'modale';
      const h = document.createElement('h3');
      h.textContent = titre;
      const p = document.createElement('div');
      p.className = 'modale-message';
      p.textContent = message;
      boite.append(h, p);

      /** @type {HTMLInputElement | null} */
      let input = null;
      if (champ !== null) {
        input = document.createElement('input');
        input.className = 'modale-champ';
        input.value = champ;
        input.maxLength = 60;
        input.setAttribute('aria-label', titre);
        boite.appendChild(input);
      }

      const actions = document.createElement('div');
      actions.className = 'modale-actions';

      /** @param {boolean} ok */
      const fermer = (ok) => {
        document.removeEventListener('keydown', surTouche);
        const pile = w.__modalesAthena || [];
        const idx = pile.indexOf(voile);
        if (idx >= 0) pile.splice(idx, 1);
        voile.remove();
        try {
          if (precedentFocus && precedentFocus.isConnected && typeof precedentFocus.focus === 'function') {
            precedentFocus.focus();
          }
        } catch { /* focus optionnel */ }
        resoudre(ok ? (input !== null ? (input.value.trim() || null) : true) : null);
      };

      if (!info) {
        const annuler = document.createElement('button');
        annuler.type = 'button';
        annuler.textContent = labelAnnuler;
        annuler.addEventListener('click', () => fermer(false));
        actions.appendChild(annuler);
      }
      const confirmer = document.createElement('button');
      confirmer.type = 'button';
      confirmer.className = danger ? 'modale-danger' : 'modale-ok';
      confirmer.textContent = labelOk;
      confirmer.addEventListener('click', () => fermer(true));
      actions.appendChild(confirmer);
      boite.appendChild(actions);
      voile.appendChild(boite);

      /** @param {KeyboardEvent} e */
      const surTouche = (e) => {
        const pile = w.__modalesAthena || [];
        if (pile.length && pile[pile.length - 1] !== voile) return;
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); fermer(false); }
        else if (e.key === 'Enter' && (!input || document.activeElement === input)) {
          e.preventDefault();
          fermer(true);
        } else if (e.key === 'Tab') {
          const focusables = /** @type {HTMLElement[]} */ ([...boite.querySelectorAll('input, button')]);
          if (focusables.length < 2) return;
          const idx = focusables.indexOf(/** @type {HTMLElement} */ (document.activeElement));
          const suivant = e.shiftKey
            ? (idx <= 0 ? focusables.length - 1 : idx - 1)
            : (idx === focusables.length - 1 ? 0 : idx + 1);
          e.preventDefault();
          focusables[suivant].focus();
        }
      };

      voile.addEventListener('click', (e) => { if (e.target === voile) fermer(false); });
      document.addEventListener('keydown', surTouche);
      w.__modalesAthena.push(voile);
      document.body.appendChild(voile);
      if (input) { input.focus(); input.select(); } else { confirmer.focus(); }
    });
  }

  /**
   * Toast actionnable discret (les toasts purement informatifs sans action sont ignorés).
   * @param {string} message
   * @param {{ label?: string, action: () => void } | null} [action]
   */
  function notifier(message, action) {
    if (toastActif) toastActif.remove();
    if (!action) return;
    const shellEl = document.querySelector('.chat-shell');
    if (!shellEl) return;
    const t = document.createElement('div');
    t.className = 'toast-notice';
    t.setAttribute('role', 'status');
    const span = document.createElement('span');
    span.className = 'toast-message';
    span.textContent = message;
    t.appendChild(span);
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'toast-action';
    b.textContent = action.label || 'Ouvrir';
    b.addEventListener('click', () => {
      t.remove();
      if (toastActif === t) toastActif = null;
      action.action();
    });
    t.appendChild(b);
    shellEl.appendChild(t);
    toastActif = t;
    setTimeout(() => {
      if (!t.isConnected) return;
      t.classList.add('part');
      setTimeout(() => {
        t.remove();
        if (toastActif === t) toastActif = null;
      }, 260);
    }, 6000);
  }

  /**
   * Télécharge un texte localement sous forme de fichier.
   * @param {string} chemin
   * @param {string} texte
   * @param {HTMLElement | null} [bouton]
   * @param {(c: string) => string} [nomBaseFn]
   */
  function telechargerFichier(chemin, texte, bouton, nomBaseFn) {
    try {
      const url = URL.createObjectURL(new Blob([String(texte)], { type: 'text/plain;charset=utf-8' }));
      const a = document.createElement('a');
      a.href = url;
      const base = typeof nomBaseFn === 'function'
        ? nomBaseFn(chemin)
        : String(chemin || '').replace(/\\/g, '/').split('/').pop();
      a.download = base || 'fichier.txt';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    } catch {
      if (bouton) bouton.textContent = 'Échec';
    }
  }

  /** @type {any} */ (window).AthenaModals = {
    copierTexteRepli,
    copierTexte,
    boiteModale,
    notifier,
    telechargerFichier,
  };
})();
