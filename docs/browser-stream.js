// @ts-check
/**
 * Athéna — Utilitaires Navigateur & Flux Gestes (docs/browser-stream.js).
 * Extrait de docs/chat-demo.js :
 * - Rendu Markdown lecteur Web sécurisé (DOM API pure, zéro innerHTML).
 * - Conversion coordonnées écran -> page pour rejeu d'événements.
 * - Normalisation des raccourcis clavier vers le format Playwright.
 */
(function () {
  'use strict';

  /**
   * Rend un document Markdown en lecteur Web sobre, avec clic de lien délégué.
   * @param {string} md
   * @param {string} baseUrl
   * @param {(url: string) => void} [onNavigate]
   * @returns {HTMLDivElement}
   */
  function rendreMarkdownLecteur(md, baseUrl, onNavigate) {
    const cont = document.createElement('div');
    cont.className = 'hnav-reader-body';
    const lignes = String(md || '').replace(/\r\n?/g, '\n').split('\n');
    let dansCode = false;
    /** @type {string[]} */
    let bufCode = [];

    /** @param {string} href */
    const resoudreLien = (href) => {
      try { return new URL(href, baseUrl || undefined).href; } catch { return href; }
    };

    /** @param {HTMLElement} el @param {string} txt */
    const peuplerInline = (el, txt) => {
      const re = /\[([^\]]+)\]\((https?:\/\/[^)\s]+|\/[^)\s]*)\)/g;
      let last = 0;
      let m;
      while ((m = re.exec(txt)) !== null) {
        if (m.index > last) el.appendChild(document.createTextNode(txt.slice(last, m.index)));
        const a = document.createElement('a');
        const cible = resoudreLien(m[2]);
        a.textContent = m[1];
        a.href = cible;
        a.title = cible;
        a.addEventListener('click', (ev) => {
          ev.preventDefault();
          if (typeof onNavigate === 'function') onNavigate(cible);
        });
        el.appendChild(a);
        last = m.index + m[0].length;
      }
      if (last < txt.length) el.appendChild(document.createTextNode(txt.slice(last)));
    };

    for (const raw of lignes) {
      if (/^```/.test(raw.trim())) {
        if (dansCode) {
          const pre = document.createElement('pre');
          pre.textContent = bufCode.join('\n');
          cont.appendChild(pre);
          bufCode = [];
          dansCode = false;
        } else {
          dansCode = true;
        }
        continue;
      }
      if (dansCode) { bufCode.push(raw); continue; }
      const t = raw.trim();
      if (!t || /^!\[/.test(t)) continue;
      const mh = /^(#{1,3})\s+(.+)$/.exec(t);
      if (mh) {
        const h = document.createElement('h' + mh[1].length);
        peuplerInline(h, mh[2]);
        cont.appendChild(h);
      } else {
        const p = document.createElement('p');
        peuplerInline(p, t);
        cont.appendChild(p);
      }
    }
    return cont;
  }

  /**
   * Convertit un événement souris/pointeur sur l'image du panneau en coordonnées réelles de page.
   * @param {HTMLElement | null} panneau
   * @param {{ clientX: number, clientY: number }} ev
   * @returns {{ x: number, y: number } | null}
   */
  function versCoordonneesPage(panneau, ev) {
    if (!panneau) return null;
    const img = /** @type {HTMLImageElement | null} */ (panneau.querySelector(':scope > img.hnav-img'));
    if (!img || !img.naturalWidth || !img.complete) return null;
    const r = img.getBoundingClientRect();
    if (!r.width || !r.height) return null;
    const kx = r.width / img.naturalWidth;
    const ky = r.height / img.naturalHeight;
    const x = Math.round((ev.clientX - r.left) / kx);
    const y = Math.round((ev.clientY - r.top) / ky);
    if (x < 0 || y < 0 || x > img.naturalWidth || y > img.naturalHeight) return null;
    return { x, y };
  }

  /**
   * Normalise un KeyboardEvent en nom de touche Playwright.
   * @param {{ key?: string, ctrlKey?: boolean, altKey?: boolean, metaKey?: boolean, shiftKey?: boolean }} e
   * @returns {string | null}
   */
  function nomTouchePlaywright(e) {
    const k = e && e.key;
    if (!k || k === 'Dead' || k === 'Unidentified') return null;
    if (k === 'Shift' || k === 'Control' || k === 'Alt' || k === 'Meta' || k === 'CapsLock'
      || k === 'AltGraph' || k === 'OS') return null;
    let s = '';
    if (e.ctrlKey) s += 'Control+';
    if (e.altKey) s += 'Alt+';
    if (e.metaKey) s += 'Meta+';
    if (e.shiftKey && k.length > 1) s += 'Shift+';
    s += k;
    return s.length <= 40 ? s : null;
  }

  const api = {
    rendreMarkdownLecteur,
    versCoordonneesPage,
    nomTouchePlaywright,
  };

  if (typeof window !== 'undefined') /** @type {any} */ (window).AthenaBrowserStream = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
