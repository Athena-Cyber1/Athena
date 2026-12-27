// @ts-check
/* ============================================================================
 * Athéna — Harnais Niveau 2 (docs/harness-v2.js)
 * Implémente les 6 axes avancés de guidage des modèles :
 *  1. Outils haute sémantique : outlineFile (carte symboles+lignes), multiEditAtomic (rollback auto).
 *  2. Diagnostic compilateur/tests structuré : parseCompilerDiagnostics (TS/Rust/JS/Python + ±3L).
 *  3. Routing dynamique Fast vs Deep + Mini-RAG local (Top 5 fichiers/symboles pertinents).
 *  4. Checkpoints transactionnels par tour (beginTurn / snapshotFile / rollbackTurn).
 *  5. Mémoire d'erreurs apprises par projet (.athena/lessons persistées par cwd).
 *  6. Garde-fou Anti-Hallucination Factuelle avant la réponse finale.
 * ============================================================================ */
(function (root) {
  'use strict';

  const LESSONS_KEY = 'athena_project_lessons_v1';
  const MAX_LESSONS_PER_PROJECT = 12;

  /* ==================== 1. OUTILS HAUTE SÉMANTIQUE ==================== */

  /**
   * Extrait la carte structurée des symboles (fonctions, classes, structs, sections)
   * avec leurs numéros de lignes exacts (JS/TS/Rust/Python/CSS).
   * @param {string} content
   * @param {string} [filename]
   * @returns {Array<{ kind: string, name: string, line: number, signature: string }>}
   */
  function outlineFile(content, filename) {
    const lines = String(content || '').replace(/\r\n/g, '\n').split('\n');
    const ext = (String(filename || '').split('.').pop() || '').toLowerCase();
    /** @type {Array<{ kind: string, name: string, line: number, signature: string }>} */
    const out = [];

    for (let i = 0; i < lines.length && out.length < 180; i++) {
      const raw = lines[i];
      const trimmed = raw.trim();
      if (!trimmed || trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('#')) {
        // Garde les grandes sections CSS /* ---- ... ---- */
        if (ext === 'css' && /^\/\*\s*(?:----|===)/.test(trimmed)) {
          out.push({ kind: 'section', name: trimmed.replace(/^\/\*+|\*+\/$/g, '').trim().slice(0, 64), line: i + 1, signature: trimmed.slice(0, 80) });
        }
        continue;
      }

      if (ext === 'rs') {
        const mFn = trimmed.match(/^(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?fn\s+([a-zA-Z0-9_]+)/);
        if (mFn) { out.push({ kind: 'fn', name: mFn[1], line: i + 1, signature: trimmed.slice(0, 96) }); continue; }
        const mType = trimmed.match(/^(?:pub(?:\([^)]*\))?\s+)?(struct|enum|trait|impl)\s+([a-zA-Z0-9_<>]+)/);
        if (mType) { out.push({ kind: mType[1], name: mType[2], line: i + 1, signature: trimmed.slice(0, 96) }); continue; }
      } else if (ext === 'py') {
        const mPy = trimmed.match(/^(?:async\s+)?(def|class)\s+([a-zA-Z0-9_]+)/);
        if (mPy) { out.push({ kind: mPy[1], name: mPy[2], line: i + 1, signature: trimmed.slice(0, 96) }); continue; }
      } else if (ext === 'css') {
        if (/^@keyframes\s+([a-zA-Z0-9_-]+)/.test(trimmed)) {
          const mk = trimmed.match(/^@keyframes\s+([a-zA-Z0-9_-]+)/);
          if (mk) out.push({ kind: 'keyframes', name: mk[1], line: i + 1, signature: trimmed.slice(0, 80) });
        }
      } else {
        // JS / TS / JSX / TSX / CJS / MJS
        const mFn = trimmed.match(/^(?:export\s+(?:default\s+)?)?(?:async\s+)?function\s+([a-zA-Z0-9_$]+)/);
        if (mFn) { out.push({ kind: 'function', name: mFn[1], line: i + 1, signature: trimmed.slice(0, 96) }); continue; }
        const mCls = trimmed.match(/^(?:export\s+(?:default\s+)?)?(?:class|interface|type)\s+([a-zA-Z0-9_$]+)/);
        if (mCls) { out.push({ kind: 'class', name: mCls[1], line: i + 1, signature: trimmed.slice(0, 96) }); continue; }
        const mArrow = trimmed.match(/^(?:export\s+)?(?:const|let|var)\s+([a-zA-Z0-9_$]+)\s*=\s*(?:async\s*)?(?:\([^)]*\)|[a-zA-Z0-9_$]+)\s*=>/);
        if (mArrow) { out.push({ kind: 'arrow', name: mArrow[1], line: i + 1, signature: trimmed.slice(0, 96) }); continue; }
      }
    }
    return out;
  }

  /**
   * Applique N éditions atomiquement sur un texte : si une seule édition échoue,
   * AUCUNE modification n'est appliquée (rollback total garanti) et l'index fautif est retourné.
   * @param {string} original
   * @param {Array<{ target: string, replacement: string, all?: boolean }>} edits
   * @returns {{ ok: boolean, content: string, applied: number, failedIndex: number, error: string }}
   */
  function multiEditAtomic(original, edits) {
    const src = String(original == null ? '' : original).replace(/\r\n/g, '\n');
    if (!Array.isArray(edits) || !edits.length) {
      return { ok: false, content: src, applied: 0, failedIndex: 0, error: 'Liste d\'éditions vide.' };
    }
    let cur = src;
    for (let i = 0; i < edits.length; i++) {
      const ed = edits[i];
      const needle = String((ed && ed.target) != null ? ed.target : '').replace(/\r\n/g, '\n');
      const repl = String((ed && ed.replacement) != null ? ed.replacement : '').replace(/\r\n/g, '\n');
      if (!needle) {
        return { ok: false, content: src, applied: 0, failedIndex: i, error: 'Édition #' + (i + 1) + ' : target vide (rollback atomique effectué).' };
      }
      const idx = cur.indexOf(needle);
      if (idx < 0) {
        let hint = '';
        const gr = /** @type {any} */ (root) && /** @type {any} */ (root).AthenaGuardrails;
        if (gr && typeof gr.findClosestPatchContext === 'function') {
          hint = '\n' + gr.findClosestPatchContext(cur, needle, 6);
        }
        return {
          ok: false,
          content: src,
          applied: 0,
          failedIndex: i,
          error: 'Édition #' + (i + 1) + ' introuvable — rollback atomique complet effectué.' + hint,
        };
      }
      if (!ed.all && cur.indexOf(needle, idx + 1) >= 0) {
        return {
          ok: false,
          content: src,
          applied: 0,
          failedIndex: i,
          error: 'Édition #' + (i + 1) + ' ambiguë (plusieurs occurrences) — fournis plus de contexte (rollback atomique effectué).',
        };
      }
      cur = ed.all ? cur.split(needle).join(repl) : (cur.slice(0, idx) + repl + cur.slice(idx + needle.length));
    }
    return { ok: true, content: cur, applied: edits.length, failedIndex: -1, error: '' };
  }

  /* ==================== 2. DIAGNOSTICS COMPILATEUR STRUCTURÉS ==================== */

  /**
   * Parse les sorties verbeuses TypeScript / Rust / Node / Python en diagnostics
   * structurés ultra-denses (fichier:ligne:col — message), max 20 erreurs.
   * @param {string} rawOutput
   * @returns {Array<{ file: string, line: number, col: number, code: string, message: string }>}
   */
  function parseCompilerDiagnostics(rawOutput) {
    const lines = String(rawOutput || '').replace(/\r\n/g, '\n').split('\n');
    /** @type {Array<{ file: string, line: number, col: number, code: string, message: string }>} */
    const diags = [];
    const seen = new Set();

    const push = (file, line, col, code, message) => {
      const key = file + ':' + line + ':' + code + ':' + message.slice(0, 60);
      if (seen.has(key) || diags.length >= 20) return;
      seen.add(key);
      diags.push({ file, line, col, code, message: message.trim() });
    };

    for (let i = 0; i < lines.length; i++) {
      const l = lines[i];
      // TypeScript / checkJs: docs/foo.js(86,29): error TS2339: Property ...
      const mTs = l.match(/^([^\s(]+)\((\d+),(\d+)\):\s*(?:error|warning)\s+(TS\d+):\s*(.+)$/);
      if (mTs) {
        push(mTs[1], parseInt(mTs[2], 10), parseInt(mTs[3], 10), mTs[4], mTs[5]);
        continue;
      }
      // Rust / Cargo: error[E0425]: msg \n --> src/main.rs:12:5
      const mRs = l.match(/^(error|warning)(?:\[([A-Z0-9_]+)\])?:\s*(.+)$/);
      if (mRs && i + 1 < lines.length) {
        const mLoc = lines[i + 1].match(/^\s*-->\s*([^:\s]+):(\d+):(\d+)/);
        if (mLoc) {
          push(mLoc[1], parseInt(mLoc[2], 10), parseInt(mLoc[3], 10), mRs[2] || mRs[1], mRs[3]);
          continue;
        }
      }
      // Python: File "app.py", line 14, in ...
      const mPy = l.match(/^\s*File\s+"([^"]+)",\s+line\s+(\d+)/);
      if (mPy) {
        const nextErr = (lines[i + 2] || lines[i + 1] || '').trim();
        push(mPy[1], parseInt(mPy[2], 10), 1, 'PY', nextErr || 'Python error');
        continue;
      }
      // Generic ESLint / Node: path/file.js:42:10: SyntaxError: ...
      const mGen = l.match(/^([A-Za-z0-9_./\\-]+\.(?:js|cjs|mjs|ts|tsx|jsx|rs|py|css|html|json)):(\d+)(?::(\d+))?\s*[-:]?\s*(.+)$/);
      if (mGen && /error|fail|syntax|unexpected|cannot|undefined/i.test(mGen[4])) {
        push(mGen[1], parseInt(mGen[2], 10), parseInt(mGen[3] || '1', 10), 'ERR', mGen[4]);
      }
    }
    return diags;
  }

  /**
   * Formate une liste de diagnostics compilateur en texte dense prêt pour le modèle.
   * @param {Array<{ file: string, line: number, col: number, code: string, message: string }>} diags
   * @returns {string}
   */
  function formatCompilerDiagnostics(diags) {
    if (!Array.isArray(diags) || !diags.length) return '';
    return '<diagnostics_compilateur count="' + diags.length + '">\n'
      + diags.map((d) => '- ' + d.file + ':' + d.line + ':' + d.col + ' [' + d.code + '] ' + d.message).join('\n')
      + '\n</diagnostics_compilateur>';
  }

  /* ==================== 3. ROUTING FAST vs DEEP & MINI-RAG LOCAL ==================== */

  const TRIVIAL_MSG_RE = /^(?:salut|bonjour|bonsoir|hello|hi|hey|yo|merci|ok|d'accord|oui|non|super|parfait|cool|ça va|comment ça va|qui es[- ]tu)[\s!?.]*$/i;
  const COMPLEX_MSG_RE = /\b(refactor|architect|audite|audit|debug|débug|corrig|optimis|migr|multi[- ]?fichier|pipeline|harnais|compil|race|deadlock|fuite|benchmark|rust|tauri)\b/i;

  /**
   * Routing dynamique d'effort (Fast vs Deep) adapté à la complexité du tour.
   * @param {string} userMessage
   * @param {any} workingMemory
   * @param {string} currentEffort
   * @param {string[] | null | undefined} allowedEfforts
   * @returns {{ effort: string, reason: 'trivial_fast' | 'complex_deep' | 'keep' }}
   */
  function routeEffortForTurn(userMessage, workingMemory, currentEffort, allowedEfforts) {
    const admis = Array.isArray(allowedEfforts) && allowedEfforts.length ? allowedEfforts : ['low', 'medium', 'high', 'xhigh', 'max'];
    const cur = String(currentEffort || 'medium');
    const txt = String(userMessage || '').trim();

    if (txt.length <= 40 && TRIVIAL_MSG_RE.test(txt)) {
      return { effort: admis.includes('low') ? 'low' : admis[0], reason: 'trivial_fast' };
    }

    const failedTests = (workingMemory && workingMemory.tests && Array.isArray(workingMemory.tests.echoues))
      ? workingMemory.tests.echoues.length
      : 0;
    const isComplex = txt.length > 260 || COMPLEX_MSG_RE.test(txt) || failedTests >= 1;
    if (isComplex && (cur === 'low' || cur === 'medium')) {
      const target = admis.includes('high') ? 'high' : (admis.includes('medium') ? 'medium' : admis[admis.length - 1]);
      return { effort: target, reason: 'complex_deep' };
    }
    return { effort: cur, reason: 'keep' };
  }

  /**
   * Mini-RAG local avant le tour 1 : extrait les 3–5 fichiers + symboles les plus pertinents
   * de la Repo Map en fonction des mots-clés de la requête utilisateur.
   * @param {string} repoMap
   * @param {string} userMessage
   * @param {number} [maxFiles]
   * @returns {string}
   */
  function retrieveRelevantFiles(repoMap, userMessage, maxFiles) {
    const raw = String(repoMap || '').trim();
    const msg = String(userMessage || '').trim();
    if (!raw || !msg) return '';
    const limit = Math.max(2, Math.min(8, Number(maxFiles) || 5));
    const tokens = msg
      .toLowerCase()
      .replace(/[^a-z0-9_.\-/À-ÿ\s]/gi, ' ')
      .split(/\s+/)
      .filter((w) => w.length >= 3 && !/^(?:les|des|une|que|qui|pour|avec|dans|sur|par|est|pas|tout|tous|plus|fait|faire|peut|veut|faut|the|and|for|with|from|this|that)$/.test(w))
      .slice(0, 14);
    if (!tokens.length) return '';

    const entries = raw.split(/\r?\n/).filter((l) => l.trim().startsWith('- '));
    const scored = [];
    for (let i = 0; i < entries.length; i++) {
      const line = entries[i];
      const low = line.toLowerCase();
      let score = 0;
      for (let t = 0; t < tokens.length; t++) {
        if (low.includes(tokens[t])) score += (low.split('[')[0].includes(tokens[t]) ? 8 : 4);
      }
      if (score > 0) scored.push({ line, score });
    }
    if (!scored.length) return '';
    scored.sort((a, b) => b.score - a.score);
    return '<fichiers_pertinents>\n' + scored.slice(0, limit).map((x) => x.line).join('\n') + '\n</fichiers_pertinents>';
  }

  /* ==================== 4. CHECKPOINTS TRANSACTIONNELS PAR TOUR ==================== */

  /** @type {Record<string, Array<{ turn: number, files: Record<string, string | null>, ts: number }>>} */
  const turnSnapshots = {};

  /**
   * Ouvre une transaction de checkpoint pour le tour courant d'une conversation.
   * @param {string} convoId
   * @param {number} turnNumber
   */
  function beginTurnCheckpoint(convoId, turnNumber) {
    const id = String(convoId || 'default');
    if (!turnSnapshots[id]) turnSnapshots[id] = [];
    turnSnapshots[id].push({ turn: Number(turnNumber) || 1, files: {}, ts: Date.now() });
    if (turnSnapshots[id].length > 8) turnSnapshots[id].shift();
  }

  /**
   * Sauvegarde l'état d'origine d'un fichier AVANT sa première modification dans le tour.
   * @param {string} convoId
   * @param {string} filePath
   * @param {string | null} beforeContent
   */
  function snapshotFileBeforeEdit(convoId, filePath, beforeContent) {
    const id = String(convoId || 'default');
    const p = String(filePath || '').trim().replace(/\\/g, '/');
    if (!p) return;
    if (!turnSnapshots[id] || !turnSnapshots[id].length) beginTurnCheckpoint(id, 1);
    const top = turnSnapshots[id][turnSnapshots[id].length - 1];
    if (!(p in top.files)) {
      top.files[p] = beforeContent === undefined ? null : beforeContent;
    }
  }

  /**
   * Retourne et dépile le dernier snapshot de tour pour rollback atomique.
   * @param {string} convoId
   * @returns {{ ok: boolean, turn: number, files: Record<string, string | null> }}
   */
  function popTurnCheckpoint(convoId) {
    const id = String(convoId || 'default');
    const stack = turnSnapshots[id];
    if (!stack || !stack.length) return { ok: false, turn: 0, files: {} };
    const snap = stack.pop();
    return { ok: true, turn: snap.turn, files: snap.files };
  }

  /* ==================== 5. MÉMOIRE D'ERREURS APPRISES PAR PROJET ==================== */

  /** @type {Record<string, Array<{ lesson: string, ts: number }>>} */
  let lessonsCache = {};

  function loadLessons() {
    if (typeof localStorage === 'undefined') return;
    try {
      const raw = JSON.parse(localStorage.getItem(LESSONS_KEY) || '{}');
      if (raw && typeof raw === 'object') lessonsCache = raw;
    } catch (_) { lessonsCache = {}; }
  }

  function saveLessons() {
    if (typeof localStorage === 'undefined') return;
    try { localStorage.setItem(LESSONS_KEY, JSON.stringify(lessonsCache)); } catch (_) {}
  }

  loadLessons();

  /**
   * Normalise la clé de projet.
   * @param {string} [cwd]
   * @returns {string}
   */
  function projectKey(cwd) {
    return String(cwd || 'global').trim().replace(/\\/g, '/').toLowerCase() || 'global';
  }

  /**
   * Enregistre une leçon apprise courte et dédupliquée pour ce projet.
   * @param {string} cwd
   * @param {string} lesson
   */
  function recordProjectLesson(cwd, lesson) {
    const txt = String(lesson || '').replace(/\s+/g, ' ').trim().slice(0, 180);
    if (!txt) return;
    const pk = projectKey(cwd);
    if (!lessonsCache[pk]) lessonsCache[pk] = [];
    const low = txt.toLowerCase();
    if (lessonsCache[pk].some((x) => x.lesson.toLowerCase() === low)) return;
    lessonsCache[pk].push({ lesson: txt, ts: Date.now() });
    if (lessonsCache[pk].length > MAX_LESSONS_PER_PROJECT) {
      lessonsCache[pk] = lessonsCache[pk].slice(-MAX_LESSONS_PER_PROJECT);
    }
    saveLessons();
  }

  /**
   * Retourne le bloc compact `<lecons_projet>` à injecter dans le contexte.
   * @param {string} [cwd]
   * @returns {string}
   */
  function formatProjectLessons(cwd) {
    const pk = projectKey(cwd);
    const list = lessonsCache[pk] || [];
    if (!list.length) return '';
    return '<lecons_projet>\n'
      + list.slice(-8).map((x) => '- ' + x.lesson).join('\n')
      + '\n</lecons_projet>';
  }

  /* ==================== 6. GARDE-FOU ANTI-HALLUCINATION FACTUELLE ==================== */

  /** @type {Record<string, boolean>} */
  const factualityNudged = {};

  const CLAIM_TEST_PASS_RE = /\b(tous les tests passent|tests? (?:réussis?|passés?|verts?|ok)|vérifi[ée] sans erreur|aucune erreur|0 erreur|all tests pass|verified successfully)\b/i;
  const CLAIM_EDITED_RE = /\b(j'ai (?:modifié|corrigé|mis à jour|créé|implémenté)|i have (?:modified|updated|fixed|created|edited))\b/i;

  /**
   * Contrôle la cohérence factuelle de la réponse finale face à la WorkingMemory réelle.
   * Max 1 relance par conversation pour éviter toute boucle.
   * @param {string} convoId
   * @param {string} finalText
   * @param {any} workingMemory
   * @returns {{ contradiction: boolean, message: string, reason: string }}
   */
  function evaluateFactualityGate(convoId, finalText, workingMemory) {
    const id = String(convoId || 'default');
    if (factualityNudged[id]) return { contradiction: false, message: '', reason: '' };
    const txt = String(finalText || '').trim();
    if (!txt || !workingMemory) return { contradiction: false, message: '', reason: '' };

    const testsEchoues = (workingMemory.tests && Array.isArray(workingMemory.tests.echoues))
      ? workingMemory.tests.echoues
      : [];
    const testsPasses = (workingMemory.tests && Array.isArray(workingMemory.tests.passes))
      ? workingMemory.tests.passes
      : [];
    const mods = Array.isArray(workingMemory.fichiers_modifies) ? workingMemory.fichiers_modifies : [];

    // Cas 1 : prétend que les tests passent alors que le dernier test a échoué
    if (CLAIM_TEST_PASS_RE.test(txt) && testsEchoues.length > 0 && testsPasses.length === 0) {
      factualityNudged[id] = true;
      return {
        contradiction: true,
        reason: 'claimed_pass_after_failed_test',
        message: '<verification_factuelle>Contradiction détectée : ta réponse affirme que les vérifications passent, '
          + 'mais des tests/commandes restent en échec (' + testsEchoues.slice(-3).join(' ; ') + '). '
          + 'Corrige l’erreur ou rapporte honnêtement l’échec exact avant de conclure.</verification_factuelle>',
      };
    }

    // Cas 2 : prétend avoir modifié/créé des fichiers alors qu'aucune écriture réussie n'est enregistrée
    // (uniquement si la réponse mentionne un chemin de fichier précis .js/.ts/.py/.rs/.html/.css)
    const mentionsFile = /\b[a-zA-Z0-9_-]+\.(?:js|cjs|mjs|ts|tsx|py|rs|html|css|json)\b/.test(txt);
    if (CLAIM_EDITED_RE.test(txt) && mentionsFile && mods.length === 0 && testsPasses.length === 0) {
      factualityNudged[id] = true;
      return {
        contradiction: true,
        reason: 'claimed_edit_without_write',
        message: '<verification_factuelle>Contradiction détectée : ta réponse affirme avoir modifié/créé un fichier, '
          + 'mais aucune écriture (`write_file`/`edit_file`/`patch_file`) n’a réussi dans ce tour. '
          + 'Applique réellement la modification via les outils avant de conclure.</verification_factuelle>',
      };
    }

    return { contradiction: false, message: '', reason: '' };
  }

  /** @param {string} convoId */
  function resetFactualityGate(convoId) {
    delete factualityNudged[String(convoId || 'default')];
  }

  const api = {
    outlineFile,
    multiEditAtomic,
    parseCompilerDiagnostics,
    formatCompilerDiagnostics,
    routeEffortForTurn,
    retrieveRelevantFiles,
    beginTurnCheckpoint,
    snapshotFileBeforeEdit,
    popTurnCheckpoint,
    recordProjectLesson,
    formatProjectLessons,
    evaluateFactualityGate,
    resetFactualityGate,
  };

  if (typeof window !== 'undefined') /** @type {any} */ (window).AthenaHarnessV2 = api;
  if (typeof root !== 'undefined' && root && (typeof window === 'undefined' || root !== window)) /** @type {any} */ (root).AthenaHarnessV2 = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
