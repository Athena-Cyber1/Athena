// @ts-check
/**
 * Athéna — Assembleur dynamique du prompt système avec séparation Préfixe Statique / Suffixe Volatil
 * (docs/system-prompt-builder.js).
 * Objectif : maximiser le taux de hit KV-Cache / Prompt Caching sur les tâches multi-tours en
 * gardant un préfixe strictement identique d'un tour à l'autre, et en regroupant tout le contexte
 * changeant (dossier actif, Repo Map, ATHENA.md, WorkingMemory, Checkpoint) en suffixe.
 */
(function () {
  'use strict';

  /**
   * @typedef {Object} PromptBuildInput
   * @property {string} staticBase
   * @property {string} [cwd]
   * @property {string} [repoMap]
   * @property {string} [projectMemory]
   * @property {string} [workingMemory]
   * @property {string} [checkpoint]
   */

  /**
   * @param {PromptBuildInput} input
   * @returns {{ full: string, staticPrefix: string, volatileSuffix: string }}
   */
  function buildSystemPrompt(input) {
    const staticPrefix = String((input && input.staticBase) || '').trim();
    /** @type {string[]} */
    const volatileParts = [];

    const cwd = String((input && input.cwd) || '').trim();
    if (cwd) {
      volatileParts.push(
        'PROJET / DOSSIER LOCAL ACTIF : ' + cwd
        + '\nL\'utilisateur a sélectionné ce dossier comme projet actif. '
        + 'Toutes tes commandes (`athena-exec`), lectures (`athena-read`, `athena-list`, `athena-grep`), '
        + 'écritures/éditions (`athena-file`, `athena-edit`, `athena-patch`) et exécutions (`athena-run`) '
        + 'relatives opèrent DIRECTEMENT dans ce dossier.'
      );
    }

    const repoMap = String((input && input.repoMap) || '').trim();
    if (repoMap) {
      volatileParts.push(repoMap.slice(0, 4200));
    }

    const projMem = String((input && input.projectMemory) || '').trim();
    if (projMem) {
      volatileParts.push('MÉMOIRE PROJET PERSISTANTE (ATHENA.md) :\n' + projMem.slice(0, 12000));
    }

    const wm = String((input && input.workingMemory) || '').trim();
    if (wm) {
      volatileParts.push(wm);
    }

    const cp = String((input && input.checkpoint) || '').trim();
    if (cp) {
      volatileParts.push(cp);
    }

    const volatileSuffix = volatileParts.join('\n\n');
    const full = volatileSuffix ? (staticPrefix + '\n\n' + volatileSuffix) : staticPrefix;
    return { full, staticPrefix, volatileSuffix };
  }

  const api = { buildSystemPrompt };
  if (typeof window !== 'undefined') /** @type {any} */ (window).AthenaPromptBuilder = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
