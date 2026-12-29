// @ts-check
/**
 * Athéna — Contrôleur Harnais pur (docs/agent-loop.js)
 * 1. Exécution parallèle des outils en lecture seule (`Promise.allSettled`) + séquentielle pour les mutations.
 * 2. Self-Verify Gate : relance ciblée (max 1 fois par cycle) si du code a été modifié sans vérification.
 * 3. Compaction sémantique progressive (Checkpoint de contexte à >= 75 % de la fenêtre modèle).
 */
(function () {
  'use strict';

  const READ_ONLY_KINDS = new Set([
    'read', 'athena-read', 'read_file',
    'grep', 'athena-grep',
    'list', 'athena-list', 'list_dir',
    'outline', 'athena-outline', 'outline_file',
    'search_files', 'athena-search-files',
    'research', 'athena-research', 'delegate_research',
    'subagent', 'athena-subagent', 'spawn_subagent',
    'athena-subagent-check', 'check_subagent',
  ]);

  const FILE_MUTATION_KINDS = new Set([
    'write', 'athena-file', 'write_file',
    'patch', 'athena-patch', 'patch_file',
    'edit', 'athena-edit', 'edit_file',
  ]);

  /**
   * Normalise un chemin cible d'outil pour détecter les mutations disjointes.
   * @param {any} item
   * @returns {string}
   */
  function targetPathOf(item) {
    if (!item || typeof item !== 'object') return '';
    const raw = item.path || item.chemin || item.fichier || item.file || (item.args && (item.args.path || item.args.chemin || item.args.fichier));
    return raw ? String(raw).trim().replace(/\\/g, '/').toLowerCase() : '';
  }

  /**
   * @param {string} kind
   * @returns {boolean}
   */
  function isFileMutationTool(kind) {
    return FILE_MUTATION_KINDS.has(String(kind || '').trim().toLowerCase());
  }

  const CODE_EXT_RE = /\.(?:js|cjs|mjs|ts|tsx|jsx|rs|py|go|html|htm|css|scss|json|sql|sh|ps1)$/i;

  /** @type {Record<string, { nudged: boolean, verifiedAtEditCount: number }>} */
  const verifyState = {};

  /**
   * Détermine si une action outil est en lecture seule (parallélisable sans risque de course).
   * @param {string} kind
   * @returns {boolean}
   */
  function isReadOnlyTool(kind) {
    return READ_ONLY_KINDS.has(String(kind || '').trim().toLowerCase());
  }

  /**
   * Réordonne en sécurité les lectures pures indépendantes avant les mutations disjointes :
   * `[read(A), write(B), read(C)]` devient `[read(A), read(C), write(B)]`.
   * Une lecture qui cible le même chemin qu'une mutation précédente n'est PAS déplacée.
   * @template T
   * @param {Array<T & { kind: string }>} items
   * @returns {Array<T & { kind: string }>}
   */
  function reorderIndependentReads(items) {
    if (!Array.isArray(items) || items.length < 3) return items || [];
    /** @type {Array<T & { kind: string }>} */
    const reads = [];
    /** @type {Array<T & { kind: string }>} */
    const rest = [];
    /** @type {Set<string>} */
    const mutatedPaths = new Set();
    let seenNonFileMutation = false;

    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      if (!it) continue;
      if (isReadOnlyTool(it.kind)) {
        const p = targetPathOf(it);
        if (!seenNonFileMutation && (!p || !mutatedPaths.has(p))) {
          reads.push(it);
        } else {
          rest.push(it);
        }
      } else if (isFileMutationTool(it.kind)) {
        const p = targetPathOf(it);
        if (p) mutatedPaths.add(p);
        else seenNonFileMutation = true;
        rest.push(it);
      } else {
        seenNonFileMutation = true;
        rest.push(it);
      }
    }
    return reads.concat(rest);
  }

  /**
   * Regroupe une séquence d'actions en vagues :
   * - Les actions lecture seule consécutives forment un lot parallèle (`parallel: true`).
   * - Chaque action mutatrice (écriture, patch, edit, shell, run, navigateur) reste séquentielle (`parallel: false`).
   * @template T
   * @param {Array<T & { kind: string }>} items
   * @returns {Array<{ parallel: boolean, items: Array<T & { kind: string }> }>}
   */
  function planToolBatches(items) {
    if (!Array.isArray(items) || items.length === 0) return [];
    const ordered = reorderIndependentReads(items);
    /** @type {Array<{ parallel: boolean, items: Array<T & { kind: string }>, paths?: Set<string> }>} */
    const batches = [];
    for (let i = 0; i < ordered.length; i++) {
      const it = ordered[i];
      if (!it) continue;
      if (isReadOnlyTool(it.kind)) {
        const last = batches[batches.length - 1];
        if (last && last.parallel && !last.paths) {
          last.items.push(it);
        } else {
          batches.push({ parallel: true, items: [it] });
        }
      } else if (isFileMutationTool(it.kind)) {
        const p = targetPathOf(it);
        const last = batches[batches.length - 1];
        if (p && last && last.parallel && last.paths && !last.paths.has(p)) {
          last.items.push(it);
          last.paths.add(p);
        } else if (p) {
          batches.push({ parallel: true, items: [it], paths: new Set([p]) });
        } else {
          batches.push({ parallel: false, items: [it] });
        }
      } else {
        batches.push({ parallel: false, items: [it] });
      }
    }
    return batches.map((b) => ({ parallel: b.parallel, items: b.items }));
  }

  /**
   * Exécute les vagues d'outils en préservant l'ordre exact des résultats.
   * Les lots parallèles respectent `maxConcurrency` (défaut 4) pour éviter de saturer local-agent.
   * En cas d'échec, retourne un objet structuré `{ ok: false, tool, code, error, retryable }`
   * au lieu d'un `null` silencieux.
   * @template T, R
   * @param {Array<T & { kind: string }>} items
   * @param {(item: T & { kind: string }, index: number) => Promise<R>} runner
   * @param {{ maxConcurrency?: number }} [opts]
   * @returns {Promise<Array<R | { ok: false, tool: string, code: string, error: string, retryable: boolean }>>}
   */
  async function executeToolBatches(items, runner, opts) {
    const maxC = Math.max(1, Math.min(12, (opts && opts.maxConcurrency) || 4));
    const batches = planToolBatches(items);
    /** @type {Array<R | { ok: false, tool: string, code: string, error: string, retryable: boolean }>} */
    const results = [];
    let globalIdx = 0;

    const toErr = (it, err) => ({
      ok: /** @type {false} */ (false),
      tool: String((it && it.kind) || 'unknown'),
      code: 'tool_error',
      error: String((err && err.message) || err || 'Erreur outil inconnue'),
      retryable: false,
    });

    for (let b = 0; b < batches.length; b++) {
      const batch = batches[b];
      if (batch.parallel && batch.items.length > 1) {
        for (let off = 0; off < batch.items.length; off += maxC) {
          const chunk = batch.items.slice(off, off + maxC);
          const startIdx = globalIdx;
          const settled = await Promise.allSettled(
            chunk.map((item, k) => runner(item, startIdx + k))
          );
          globalIdx += chunk.length;
          for (let s = 0; s < settled.length; s++) {
            const entry = settled[s];
            results.push(entry.status === 'fulfilled' ? entry.value : toErr(chunk[s], entry.reason));
          }
        }
      } else {
        for (let k = 0; k < batch.items.length; k++) {
          const it = batch.items[k];
          try {
            results.push(await runner(it, globalIdx++));
          } catch (err) {
            results.push(toErr(it, err));
          }
        }
      }
    }
    return results;
  }

  /**
   * Cache léger FIFO anti-relecture de fichiers inchangés (évite de réinjecter
   * 4 000+ tokens si le modèle relit le même chemin avec la même empreinte).
   * @param {number} [maxEntries]
   */
  function createReadCache(maxEntries) {
    const cap = Math.max(8, maxEntries || 64);
    /** @type {Map<string, string>} */
    const map = new Map();
    const norm = (p) => String(p || '').trim().replace(/\\/g, '/').toLowerCase();
    return {
      isUnchanged(path, signature) {
        const k = norm(path);
        return Boolean(k && signature && map.get(k) === String(signature));
      },
      record(path, signature) {
        const k = norm(path);
        if (!k || !signature) return;
        if (map.has(k)) map.delete(k);
        map.set(k, String(signature));
        while (map.size > cap) {
          const oldest = map.keys().next().value;
          if (oldest !== undefined) map.delete(oldest);
        }
      },
      invalidate(path) {
        const k = norm(path);
        if (k) map.delete(k);
      },
      clear() { map.clear(); },
    };
  }

  /**
   * Évalue si la Self-Verify Gate doit demander 1 vérification avant arrêt.
   * @param {string} convoId
   * @param {{ fichiers_modifies?: string[], tests?: { passes?: string[], echoues?: string[] } } | null | undefined} workingMemory
   * @param {boolean} [didVerifyInTurn]
   * @returns {{ trigger: boolean, message: string, files: string[] }}
   */
  function evaluateSelfVerifyGate(convoId, workingMemory, didVerifyInTurn) {
    const id = String(convoId || 'default');
    if (!verifyState[id]) verifyState[id] = { nudged: false, verifiedAtEditCount: 0 };
    const st = verifyState[id];
    const mods = (workingMemory && Array.isArray(workingMemory.fichiers_modifies))
      ? workingMemory.fichiers_modifies
      : [];
    const codeFiles = mods.filter((f) => CODE_EXT_RE.test(String(f || '')));
    const testsPassed = (workingMemory && workingMemory.tests && Array.isArray(workingMemory.tests.passes))
      ? workingMemory.tests.passes.length
      : 0;

    if (didVerifyInTurn || testsPassed > 0) {
      st.verifiedAtEditCount = codeFiles.length;
      st.nudged = false;
      return { trigger: false, message: '', files: [] };
    }

    if (codeFiles.length > st.verifiedAtEditCount && !st.nudged) {
      st.nudged = true;
      const sample = codeFiles.slice(-4).join(', ');
      return {
        trigger: true,
        files: codeFiles,
        message:
          '<self_verify_gate>Tu as modifié du code (' + sample + ') sans encore exécuter de vérification. '
          + 'Avant de conclure, lance un contrôle concret : test/exécution (`run_file` ou `exec`), '
          + 'ou rendu navigateur (`browser` avec `ouvrir` puis `inspect`) pour un fichier HTML/UI. '
          + 'Si tout passe sans erreur, conclus directement.</self_verify_gate>',
      };
    }

    return { trigger: false, message: '', files: [] };
  }

  /** @param {string} convoId */
  function resetSelfVerify(convoId) {
    delete verifyState[String(convoId || 'default')];
  }

  /**
   * Indique si le contexte dépasse le seuil de compaction sémantique (75 % par défaut).
   * @param {number} estimatedTokens
   * @param {number} limitTokens
   * @param {number} [threshold]
   * @returns {boolean}
   */
  function shouldCompact(estimatedTokens, limitTokens, threshold) {
    const ratio = typeof threshold === 'number' ? threshold : 0.75;
    return limitTokens > 0 && estimatedTokens >= Math.floor(limitTokens * ratio);
  }

  /**
   * Compaction sémantique progressive instantanée :
   * remplace les anciens tours par un `<checkpoint_contexte>` structuré (objectif, fichiers modifiés,
   * tests, pistes écartées, jalons récents) et préserve le message système + les `keepRecent` derniers tours.
   * @param {Array<{ role: string, content: any, tool_calls?: any[], tool_call_id?: string, name?: string }>} messages
   * @param {any} workingMemory
   * @param {number} [keepRecent]
   * @returns {{ compacted: boolean, messages: Array<any>, checkpoint: string, droppedCount: number }}
   */
  function compactWithCheckpoint(messages, workingMemory, keepRecent) {
    const keep = Math.max(4, Number(keepRecent) || 6);
    if (!Array.isArray(messages) || messages.length <= keep + 2) {
      return { compacted: false, messages: messages || [], checkpoint: '', droppedCount: 0 };
    }

    const hasSystem = messages[0] && messages[0].role === 'system';
    const sysMsg = hasSystem ? [messages[0]] : [];
    const body = hasSystem ? messages.slice(1) : messages.slice();
    if (body.length <= keep + 1) {
      return { compacted: false, messages, checkpoint: '', droppedCount: 0 };
    }

    // Ne jamais couper au milieu d'une paire assistant(tool_calls) -> role:"tool"
    let cut = body.length - keep;
    while (cut > 0 && body[cut] && body[cut].role === 'tool') cut--;
    if (cut <= 0) {
      return { compacted: false, messages, checkpoint: '', droppedCount: 0 };
    }

    const anciens = body.slice(0, cut);
    const recents = body.slice(cut);

    /** @type {string[]} */
    const lignes = ['<checkpoint_contexte>'];
    lignes.push('Résumé structuré des ' + anciens.length + ' messages précédents compressés :');

    if (workingMemory && workingMemory.objectif) {
      lignes.push('- Objectif : ' + String(workingMemory.objectif).slice(0, 220));
    }
    if (workingMemory && Array.isArray(workingMemory.fichiers_modifies) && workingMemory.fichiers_modifies.length) {
      lignes.push('- Fichiers modifiés : ' + workingMemory.fichiers_modifies.slice(-12).join(', '));
    }
    if (workingMemory && Array.isArray(workingMemory.fichiers_lus) && workingMemory.fichiers_lus.length) {
      lignes.push('- Fichiers consultés : ' + workingMemory.fichiers_lus.slice(-8).join(', '));
    }
    if (workingMemory && workingMemory.tests) {
      if (Array.isArray(workingMemory.tests.passes) && workingMemory.tests.passes.length) {
        lignes.push('- Vérifications réussies : ' + workingMemory.tests.passes.slice(-5).join(' ; '));
      }
      if (Array.isArray(workingMemory.tests.echoues) && workingMemory.tests.echoues.length) {
        lignes.push('- Vérifications en échec : ' + workingMemory.tests.echoues.slice(-4).join(' ; '));
      }
    }
    if (workingMemory && Array.isArray(workingMemory.hypotheses_ecartees) && workingMemory.hypotheses_ecartees.length) {
      lignes.push('- Pistes écartées : ' + workingMemory.hypotheses_ecartees.slice(-4).join(' ; '));
    }

    // Extraire les demandes utilisateur clés de la partie compressée
    const demandes = anciens
      .filter((m) => m && m.role === 'user' && typeof m.content === 'string' && m.content.indexOf('<resultat_') < 0)
      .map((m) => String(m.content).replace(/\s+/g, ' ').trim().slice(0, 140))
      .filter(Boolean)
      .slice(-4);
    if (demandes.length) {
      lignes.push('- Demandes utilisateur couvertes : ' + demandes.join(' | '));
    }

    lignes.push('</checkpoint_contexte>');
    const checkpoint = lignes.join('\n');

    const out = sysMsg
      .concat([{ role: 'user', content: checkpoint }])
      .concat(recents);

    return {
      compacted: true,
      messages: out,
      checkpoint,
      droppedCount: anciens.length,
    };
  }

  /**
   * Détecte une boucle de répétition (même outil + mêmes arguments >= 2 fois sans édition).
   * @param {Array<{ kind?: string, argsKey?: string }>} history
   * @param {string} kind
   * @param {any} args
   * @returns {{ looping: boolean, warning: string }}
   */
  function detectToolLoop(history, kind, args) {
    const k = String(kind || '').trim().toLowerCase();
    const key = typeof args === 'string' ? args.trim() : JSON.stringify(args || {});
    if (!Array.isArray(history) || !k) return { looping: false, warning: '' };
    let count = 0;
    for (let i = history.length - 1; i >= 0; i--) {
      const h = history[i];
      if (!h) continue;
      const hk = String(h.kind || '').trim().toLowerCase();
      if (isFileMutationTool(hk)) break;
      if (hk === k && String(h.argsKey || '') === key) count++;
    }
    if (count >= 1) {
      return {
        looping: true,
        warning: `[ANTI-BOUCLE] L'outil "${k}" vient déjà d'être appelé avec exactement les mêmes arguments sans modification intermédiaire — change d'approche ou conclus.`,
      };
    }
    return { looping: false, warning: '' };
  }

  /**
   * Budget de tours adaptatif selon la complexité de la tâche + seuil d'avertissement (80 %).
   * @param {{ fileCount?: number, hasTools?: boolean, isHard?: boolean }} [hints]
   * @returns {{ maxTurns: number, warnAtTurn: number }}
   */
  function computeAdaptiveTurnBudget(hints) {
    const h = hints || {};
    let maxTurns = 8;
    if (h.hasTools) maxTurns = 12;
    if (h.isHard || (h.fileCount && h.fileCount >= 3)) maxTurns = 18;
    if (h.fileCount && h.fileCount >= 6) maxTurns = 24;
    return { maxTurns, warnAtTurn: Math.max(1, Math.floor(maxTurns * 0.8)) };
  }

  const api = {
    isReadOnlyTool,
    isFileMutationTool,
    planToolBatches,
    executeToolBatches,
    createReadCache,
    detectToolLoop,
    computeAdaptiveTurnBudget,
    evaluateSelfVerifyGate,
    resetSelfVerify,
    shouldCompact,
    compactWithCheckpoint,
  };

  if (typeof window !== 'undefined') /** @type {any} */ (window).AthenaAgentLoop = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
