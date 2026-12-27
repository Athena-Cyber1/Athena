// @ts-check
/**
 * Athéna — Assembleur dynamique du prompt système optimisé KV-Cache & économie de tokens
 * (docs/system-prompt-builder.js).
 * - En mode Function Calling natif (`nativeTools: true`), évite la duplication entre la doc
 *   Markdown ```athena-* et le schéma JSON `tools` (-900 à -1 200 tokens par tour).
 * - Garde `staticPrefix` strictement invariant octet pour octet d'un tour à l'autre (règles +
 *   dossier projet + ATHENA.md) et isole le contexte changeant (`repoMap`, `workingMemory`,
 *   `checkpoint`) dans `volatileSuffix`.
 */
(function () {
  'use strict';

  const NATIVE_FC_DIRECTIVE =
    'Tu es Athéna, assistant d\'ingénierie autonome. Utilise tes outils natifs (function calling) directement — '
    + 'lis toujours un fichier (`read_file`) avant de le modifier, préfère `edit_file` à `write_file` sur un fichier existant, '
    + 'regroupe les lectures indépendantes en parallèle, délègue les recherches ou revues complexes via `spawn_subagent`, '
    + 'vérifie toujours tes modifications avant de conclure, et réponds dans la langue de l\'utilisateur de façon complète et vérifiée.';

  /**
   * @typedef {Object} PromptBuildInput
   * @property {string} staticBase
   * @property {boolean} [nativeTools]
   * @property {boolean} [needBrowser]
   * @property {string} [cwd]
   * @property {string} [autoContextPack]
   * @property {string} [relevantFiles]
   * @property {string} [projectLessons]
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
    const o = input || { staticBase: '' };
    let base = String(o.staticBase || '').trim();

    // En mode native tool_calls, remplace la doc verbeuse des fences Markdown par une directive dense
    if (o.nativeTools === true && base.length > 900) {
      base = NATIVE_FC_DIRECTIVE
        + (o.needBrowser ? ' Pour le navigateur (`browser`), utilise `ouvrir`, `snapshot`, `inspect` (vérifie console JS/CSS) et `cliquer`/`taper`.' : '');
    }

    /** @type {string[]} */
    const staticParts = [base];
    const cwd = String(o.cwd || '').trim();
    if (cwd) {
      staticParts.push('PROJET ACTIF : ' + cwd + ' (tous les chemins relatifs opèrent dans ce dossier).');
    }

    const ctxPack = String(o.autoContextPack || '').trim();
    if (ctxPack) {
      staticParts.push(ctxPack.slice(0, 1200));
    }

    const projMem = String(o.projectMemory || '').trim();
    if (projMem) {
      staticParts.push('MÉMOIRE PROJET (ATHENA.md) :\n' + projMem.slice(0, 8000));
    }

    const lessons = String(o.projectLessons || '').trim();
    if (lessons) {
      staticParts.push(lessons.slice(0, 1600));
    }

    const staticPrefix = staticParts.filter(Boolean).join('\n\n');

    /** @type {string[]} */
    const volatileParts = [];
    const relFiles = String(o.relevantFiles || '').trim();
    if (relFiles) {
      volatileParts.push(relFiles.slice(0, 1200));
    }
    const repoMap = String(o.repoMap || '').trim();
    if (repoMap) {
      volatileParts.push(repoMap.slice(0, 2400));
    }
    const wm = String(o.workingMemory || '').trim();
    if (wm) {
      volatileParts.push(wm);
    }
    const cp = String(o.checkpoint || '').trim();
    if (cp) {
      volatileParts.push(cp);
    }

    const volatileSuffix = volatileParts.join('\n\n');
    const full = volatileSuffix ? (staticPrefix + '\n\n' + volatileSuffix) : staticPrefix;
    return { full, staticPrefix, volatileSuffix };
  }

  const api = { buildSystemPrompt, NATIVE_FC_DIRECTIVE };
  if (typeof window !== 'undefined') /** @type {any} */ (window).AthenaPromptBuilder = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
