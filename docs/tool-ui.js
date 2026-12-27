// @ts-check
/* ============================================================================
 * Athéna — UI des blocs d'outils groupés & hydratation des sorties shell
 * (docs/tool-ui.js — extrait de chat-demo.js pour modularité & zéro flicker)
 * ============================================================================ */
(function (root) {
  'use strict';

  /** @param {any} el */
  function estElementOutilGroupable(el) {
    if (!el || el.nodeType !== 1 || !el.classList) return false;
    return el.classList.contains('outil-ligne')
      || el.classList.contains('file-bloc')
      || el.classList.contains('patch-bloc')
      || el.classList.contains('exec-bloc')
      || el.classList.contains('read-bloc')
      || el.classList.contains('run-bloc')
      || el.classList.contains('nav-bloc')
      || el.classList.contains('subagent-bloc');
  }

  /** @param {Element[]} items */
  function libelleResumeGroupeOutils(items) {
    const cats = { explore: 0, cmd: 0, edit: 0, web: 0, sub: 0 };
    for (let i = 0; i < items.length; i++) {
      const el = items[i];
      if (!el || !el.classList) continue;
      if (el.classList.contains('subagent-bloc')) cats.sub++;
      else if (el.classList.contains('nav-bloc')) cats.web++;
      else if (el.classList.contains('file-bloc') || el.classList.contains('patch-bloc')) cats.edit++;
      else if (el.classList.contains('read-bloc')) cats.explore++;
      else cats.cmd++;
    }
    const parts = [];
    if (cats.explore > 0) parts.push(cats.explore > 1 ? 'Exploré des fichiers' : 'Exploré un fichier');
    if (cats.cmd > 0) parts.push(cats.cmd > 1 ? 'exécuté des commandes' : 'exécuté une commande');
    if (cats.edit > 0) parts.push(cats.edit > 1 ? 'modifié des fichiers' : 'modifié un fichier');
    if (cats.web > 0) parts.push('consulté le navigateur');
    if (cats.sub > 0) parts.push(cats.sub > 1 ? 'lancé des sous-agents' : 'lancé un sous-agent');
    if (!parts.length) return 'Actions effectuées';
    const phrase = parts.join(', ');
    return phrase.charAt(0).toUpperCase() + phrase.slice(1);
  }

  /** @param {Element | null} detailsEl */
  function majResumeGroupeOutils(detailsEl) {
    if (!detailsEl) return;
    const list = detailsEl.querySelector(':scope > .athena-tool-group-list');
    const txt = detailsEl.querySelector(':scope > summary .athena-tool-group-label');
    if (!list || !txt) return;
    const items = Array.from(list.children).filter(estElementOutilGroupable);
    txt.textContent = libelleResumeGroupeOutils(items);
  }

  function creerChevronSvg() {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', 'ico');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    p.setAttribute('d', 'm9 18 6-6-6-6');
    svg.appendChild(p);
    return svg;
  }

  /**
   * Regroupe les blocs d'outils consécutifs dans un conteneur .md / .diffusion
   * en un bloc <details class="athena-tool-group"> minimaliste sans icônes.
   * @param {Element | null} conteneur
   * @param {(name: string) => SVGElement} [icoFn]
   */
  function regrouperOutilsDansConteneur(conteneur, icoFn) {
    if (!conteneur || !conteneur.childNodes) return;
    const nodes = Array.from(conteneur.childNodes);
    /** @type {Element[]} */
    let run = [];
    /** @param {ChildNode | null} beforeNode */
    const flushRun = (beforeNode) => {
      if (!run.length) return;
      const det = document.createElement('details');
      det.className = 'athena-tool-group';
      const sum = document.createElement('summary');
      sum.className = 'athena-tool-group-summary';
      const lbl = document.createElement('span');
      lbl.className = 'athena-tool-group-label';
      const chev = document.createElement('span');
      chev.className = 'athena-tool-group-chev';
      chev.setAttribute('aria-hidden', 'true');
      chev.appendChild(typeof icoFn === 'function' ? icoFn('chevron') : creerChevronSvg());
      sum.append(lbl, chev);
      const list = document.createElement('div');
      list.className = 'athena-tool-group-list';
      for (let i = 0; i < run.length; i++) list.appendChild(run[i]);
      det.append(sum, list);
      majResumeGroupeOutils(det);
      if (beforeNode && beforeNode.parentNode === conteneur) conteneur.insertBefore(det, beforeNode);
      else conteneur.appendChild(det);
      run = [];
    };
    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i];
      if (n.nodeType === 3 && !String(n.textContent || '').trim()) continue;
      if (estElementOutilGroupable(n)) {
        run.push(/** @type {Element} */ (n));
      } else if (n.nodeType === 1 && /** @type {Element} */ (n).tagName === 'P' && !String(n.textContent || '').trim() && !/** @type {Element} */ (n).children.length) {
        continue;
      } else {
        flushRun(n);
      }
    }
    flushRun(null);
  }

  /**
   * Fusionne deux groupes d'outils adjacents entre deux tours successifs dans .suite.
   * @param {Element | null} suiteBox
   */
  function fusionnerGroupesOutilsSuite(suiteBox) {
    if (!suiteBox) return;
    const mds = Array.from(suiteBox.querySelectorAll(':scope > .md'));
    if (mds.length < 2) return;
    const prevMd = mds[mds.length - 2];
    const curMd = mds[mds.length - 1];
    const prevLast = prevMd.lastElementChild;
    const curFirst = curMd.firstElementChild;
    if (prevLast && prevLast.classList.contains('athena-tool-group')
        && curFirst && curFirst.classList.contains('athena-tool-group')) {
      const targetList = prevLast.querySelector(':scope > .athena-tool-group-list');
      const srcList = curFirst.querySelector(':scope > .athena-tool-group-list');
      if (targetList && srcList) {
        while (srcList.firstChild) targetList.appendChild(srcList.firstChild);
        curFirst.remove();
        majResumeGroupeOutils(prevLast);
        if (!curMd.children.length && !String(curMd.textContent || '').trim()) curMd.remove();
      }
    }
  }

  /**
   * Ré-hydrate les résultats sauvegardés (stdout/stderr) dans les blocs shell/outils
   * après rechargement d'une conversation.
   * @param {Element | null} corps
   * @param {Array<any>} traces
   * @param {(pre: Element) => HTMLElement | null} obtenirZoneSortieFn
   * @param {(txt: string, max: number) => string} couperFn
   */
  function hydraterTracesDansConteneur(corps, traces, obtenirZoneSortieFn, couperFn) {
    if (!corps || !Array.isArray(traces) || !traces.length) return;
    const pres = Array.from(corps.querySelectorAll('pre.outil-ligne:not(.subagent-bloc)'));
    const utilises = new Set();
    for (let i = 0; i < traces.length; i++) {
      const tr = traces[i];
      if (!tr || typeof tr !== 'object') continue;
      const cmdTr = String(tr.commande || '').trim();
      let cible = pres.find((p) => {
        if (utilises.has(p)) return false;
        const cEl = p.querySelector('code');
        const cTxt = String((cEl && cEl.textContent) || '').trim();
        return Boolean(cTxt && (cTxt === cmdTr || cmdTr.includes(cTxt) || cTxt.includes(cmdTr)));
      });
      if (!cible) cible = pres.find((p) => !utilises.has(p));
      if (!cible) continue;
      utilises.add(cible);
      const zone = obtenirZoneSortieFn(cible);
      const ok = tr.ok !== false && (tr.code == null || tr.code === 0);
      const txt = [tr.stdout, tr.stderr].filter(Boolean).join('\n')
        || (ok ? '(sortie vide — code 0)' : '(échec)');
      if (zone) {
        zone.textContent = typeof couperFn === 'function' ? couperFn(txt, 8000) : txt.slice(0, 8000);
        zone.className = 'exec-sortie' + (ok ? '' : ' err');
      }
      if (cible.classList.contains('sh-term') || cible.classList.contains('exec-bloc')) {
        cible.classList.add('deplie');
        const teteC = cible.querySelector(':scope > .code-tete');
        if (teteC) teteC.setAttribute('aria-expanded', 'true');
      }
    }
  }

  const api = {
    estElementOutilGroupable,
    libelleResumeGroupeOutils,
    majResumeGroupeOutils,
    regrouperOutilsDansConteneur,
    fusionnerGroupesOutilsSuite,
    hydraterTracesDansConteneur,
  };

  if (typeof window !== 'undefined') /** @type {any} */ (window).AthenaToolUI = api;
  if (typeof root !== 'undefined' && root && (typeof window === 'undefined' || root !== window)) /** @type {any} */ (root).AthenaToolUI = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
