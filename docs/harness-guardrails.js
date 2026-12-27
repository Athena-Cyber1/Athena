// @ts-check
/* ============================================================================
 * Athéna — Garde-fous & Guidage Harnais (docs/harness-guardrails.js)
 * Implémente les axes A–G pour maximiser la fiabilité des modèles :
 *  A. Validation stricte & auto-réparation JSON des tool_calls + Pre-Flight Linter shell/chemins.
 *  B. Suivi Read-Before-Edit + contexte flou (±10 lignes réelles) sur échec de patch.
 *  C. Auto-Context Pack (OS, shell, dossier, stack) pour éliminer les tours à l'aveugle.
 *  D. Formatage d'erreurs de syntaxe/compilateur avec ±8 lignes numérotées autour de la faute.
 *  E. Ancre de récence `<objectif_actif>` (> 6 tours) + machine à états plan.
 *  F. Récupération de tool_calls XML/JSON échappés en texte (`<tool_call>...</tool_call>`).
 *  G. Retours d'outils orientés action : troncature par le milieu (20 tête + 40 queue) + hints.
 * ============================================================================ */
(function (root) {
  'use strict';

  /** @type {Record<string, { required: string[], format: string }>} */
  const TOOL_SPECS = {
    exec: { required: ['commande'], format: '{"commande": "..."}' },
    read_file: { required: ['fichier'], format: '{"fichier": "chemin/relatif", "debut": 1, "fin": 120}' },
    list_dir: { required: [], format: '{"chemin": "."}' },
    grep: { required: ['motif'], format: '{"motif": "...", "chemin": "."}' },
    write_file: { required: ['chemin', 'contenu'], format: '{"chemin": "fichier", "contenu": "..."}' },
    patch_file: { required: ['chemin', 'recherche', 'remplacement'], format: '{"chemin": "fichier", "recherche": "...", "remplacement": "..."}' },
    edit_file: { required: ['path', 'target', 'replacement'], format: '{"path": "fichier", "target": "...", "replacement": "..."}' },
    run_file: { required: ['chemin'], format: '{"chemin": "script.py", "test": false}' },
    browser: { required: ['action'], format: '{"action": "ouvrir|snapshot|inspect|cliquer|taper", "arg": "..."}' },
    delegate_research: { required: ['question'], format: '{"question": "...", "chemin": "."}' },
    spawn_subagent: { required: ['role', 'prompt'], format: '{"role": "research|coder|reviewer", "prompt": "...", "mode": "sync|async"}' },
    check_subagent: { required: ['id'], format: '{"id": "sa_...", "wait": true}' },
    revert_file: { required: ['chemin'], format: '{"chemin": "fichier"}' },
    delete_file: { required: ['chemin'], format: '{"chemin": "fichier"}' },
    move_file: { required: ['source', 'destination'], format: '{"source": "a", "destination": "b"}' },
    outline_file: { required: ['chemin'], format: '{"chemin": "fichier.js"}' },
    search_files: { required: ['motif'], format: '{"motif": "chat-demo"}' },
    verify_project: { required: [], format: '{"scope": "fast"}' },
    rollback_turn: { required: [], format: '{"raison": "..."}' },
    update_plan: { required: ['steps'], format: '{"steps": [{"title": "...", "status": "pending|in_progress|done"}]}' },
  };

  /** @type {Record<string, Set<string>>} */
  const filesReadByConvo = {};

  /**
   * Normalise un chemin pour le suivi Read-Before-Edit.
   * @param {string} p
   * @returns {string}
   */
  function normPath(p) {
    return String(p || '').trim().replace(/^["'`]+|["'`]+$/g, '').replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase();
  }

  /* ==================== A. AUTO-RÉPARATION & VALIDATION TOOL CALLS ==================== */

  /**
   * Tente de réparer un JSON légèrement malformé émis par un LLM (virgules finales,
   * sauts de ligne non échappés, balises markdown ```json, accolade finale manquante).
   * @param {string} raw
   * @returns {any | null}
   */
  function repairJsonArgs(raw) {
    let s = String(raw == null ? '' : raw).trim();
    if (!s) return {};
    try { return JSON.parse(s); } catch (_) {}

    // Retirer une clôture ```json ... ```
    s = s.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
    try { return JSON.parse(s); } catch (_) {}

    // Retirer virgules finales avant } ou ]
    let fixed = s.replace(/,\s*([}\]])/g, '$1');
    try { return JSON.parse(fixed); } catch (_) {}

    // Compléter une accolade fermante manquante si tronqué
    const openBraces = (fixed.match(/\{/g) || []).length;
    const closeBraces = (fixed.match(/\}/g) || []).length;
    if (openBraces > closeBraces && openBraces - closeBraces <= 2) {
      try { return JSON.parse(fixed + '}'.repeat(openBraces - closeBraces)); } catch (_) {}
    }

    // Échapper les retours à la ligne littéraux à l'intérieur des chaînes JSON
    let inStr = false;
    let esc = false;
    let out = '';
    for (let i = 0; i < fixed.length; i++) {
      const ch = fixed[i];
      if (esc) { out += ch; esc = false; continue; }
      if (ch === '\\') { out += ch; esc = true; continue; }
      if (ch === '"') { inStr = !inStr; out += ch; continue; }
      if (inStr && ch === '\n') { out += '\\n'; continue; }
      if (inStr && ch === '\r') { out += '\\r'; continue; }
      if (inStr && ch === '\t') { out += '\\t'; continue; }
      out += ch;
    }
    try { return JSON.parse(out); } catch (_) {}

    return null;
  }

  /**
   * Parse, répare et valide les arguments d'un appel d'outil natif.
   * Ne jette jamais silencieusement : retourne un message d'erreur actionnable pour le modèle.
   * @param {string} toolName
   * @param {string | Record<string, any>} rawArgs
   * @returns {{ ok: boolean, args: Record<string, any> | null, repaired: boolean, error: string }}
   */
  function parseAndValidateToolArgs(toolName, rawArgs) {
    const name = String(toolName || '').trim();
    let obj = null;
    let repaired = false;

    if (rawArgs && typeof rawArgs === 'object') {
      obj = rawArgs;
    } else {
      const str = String(rawArgs == null ? '{}' : rawArgs);
      try {
        obj = JSON.parse(str || '{}');
      } catch (_) {
        obj = repairJsonArgs(str);
        repaired = obj !== null;
      }
    }

    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
      const spec = TOOL_SPECS[name];
      return {
        ok: false,
        args: null,
        repaired: false,
        error: '[ERREUR OUTIL ' + name + '] Arguments JSON invalides ou tronqués.'
          + (spec ? (' Format attendu : ' + spec.format + '.') : '')
          + ' Action : réémets cet appel avec un JSON valide.',
      };
    }

    // Alias tolérés entre edit_file / patch_file / read_file
    if (name === 'edit_file') {
      if (obj.path === undefined && obj.chemin !== undefined) obj.path = obj.chemin;
      if (obj.target === undefined && obj.old_string !== undefined) obj.target = obj.old_string;
      if (obj.target === undefined && obj.recherche !== undefined) obj.target = obj.recherche;
      if (obj.replacement === undefined && obj.new_string !== undefined) obj.replacement = obj.new_string;
      if (obj.replacement === undefined && obj.remplacement !== undefined) obj.replacement = obj.remplacement;
    } else if (name === 'patch_file') {
      if (obj.chemin === undefined && obj.path !== undefined) obj.chemin = obj.path;
      if (obj.recherche === undefined && obj.old_string !== undefined) obj.recherche = obj.old_string;
      if (obj.recherche === undefined && obj.target !== undefined) obj.recherche = obj.target;
      if (obj.remplacement === undefined && obj.new_string !== undefined) obj.remplacement = obj.new_string;
      if (obj.remplacement === undefined && obj.replacement !== undefined) obj.remplacement = obj.replacement;
    } else if (name === 'read_file') {
      if (obj.fichier === undefined && obj.path !== undefined) obj.fichier = obj.path;
      if (obj.fichier === undefined && obj.chemin !== undefined) obj.fichier = obj.chemin;
    } else if (name === 'write_file') {
      if (obj.chemin === undefined && obj.path !== undefined) obj.chemin = obj.path;
      if (obj.contenu === undefined && obj.content !== undefined) obj.contenu = obj.content;
    } else if (name === 'exec') {
      if (obj.commande === undefined && obj.command !== undefined) obj.commande = obj.command;
      if (obj.commande === undefined && obj.cmd !== undefined) obj.commande = obj.cmd;
    }

    const spec = TOOL_SPECS[name];
    if (spec && spec.required.length) {
      const missing = [];
      for (let i = 0; i < spec.required.length; i++) {
        const k = spec.required[i];
        if (obj[k] === undefined || obj[k] === null || (typeof obj[k] === 'string' && !obj[k].trim() && k !== 'contenu' && k !== 'remplacement' && k !== 'replacement')) {
          missing.push(k);
        }
      }
      if (missing.length) {
        return {
          ok: false,
          args: null,
          repaired,
          error: '[ERREUR OUTIL ' + name + '] Champ(s) obligatoire(s) manquant(s) : ' + missing.join(', ') + '.'
            + ' Format attendu : ' + spec.format
            + '. Action : corrige l’appel et réessaie.',
        };
      }
    }

    // Garde-fou chemins hallucinés avec ellipsis (".../")
    const pathField = obj.chemin || obj.path || obj.fichier || obj.source || '';
    if (typeof pathField === 'string' && /(?:^|[\\/])\.\.\.(?:[\\/]|$)/.test(pathField)) {
      return {
        ok: false,
        args: null,
        repaired,
        error: '[ERREUR OUTIL ' + name + '] Chemin incomplet contenant "..." (« ' + pathField + ' »). Utilise un chemin relatif exact depuis le dossier du projet (vérifie avec list_dir).',
      };
    }

    return { ok: true, args: obj, repaired, error: '' };
  }

  /**
   * Pré-validateur shell avant exécution (détecte les pièges Windows PowerShell 5.1 & POSIX).
   * @param {string} commande
   * @param {boolean} isWindows
   * @returns {{ ok: boolean, severity: 'ok' | 'warn' | 'block', hint: string, rewritten?: string }}
   */
  function lintShellCommand(commande, isWindows) {
    const cmd = String(commande || '').trim();
    if (!cmd) return { ok: false, severity: 'block', hint: 'Commande shell vide.' };

    // Chemin tronqué halluciné
    if (/(?:^|\s|["'])[A-Za-z]:\\[^\s"']*\.\.\.[^\s"']*/.test(cmd)) {
      return {
        ok: false,
        severity: 'block',
        hint: 'La commande contient un chemin tronqué avec "...". Utilise un chemin relatif exact.',
      };
    }

    if (isWindows) {
      if (/(?:^|[;|]\s*)which\s+/.test(cmd)) {
        return {
          ok: true,
          severity: 'warn',
          hint: 'Sous Windows PowerShell, `which` n’existe pas : préfère `Get-Command <nom>` ou `where.exe <nom>`.',
        };
      }
      if (/(?:^|[;|]\s*)rm\s+-[a-zA-Z]*r[a-zA-Z]*f/.test(cmd)) {
        return {
          ok: true,
          severity: 'warn',
          hint: 'Sous Windows PowerShell 5.1, `rm -rf` échoue : utilise `Remove-Item -Recurse -Force <chemin>`.',
        };
      }
      if (/\s&&\s/.test(cmd) && !/\bcmd\s+\/c\b/i.test(cmd)) {
        return {
          ok: true,
          severity: 'warn',
          hint: 'PowerShell 5.1 ne supporte pas l’opérateur `&&` : utilise `;` et vérifie `$LASTEXITCODE`, ou `cmd /c "..."`.',
        };
      }
      if (/(?:^|[;|]\s*)(?:head|tail)\s+-n\s+\d+/.test(cmd)) {
        return {
          ok: true,
          severity: 'warn',
          hint: 'Sous PowerShell, remplace `head -n N` / `tail -n N` par `Select-Object -First N` / `Select-Object -Last N`.',
        };
      }
    }

    return { ok: true, severity: 'ok', hint: '' };
  }

  /* ==================== B. READ-BEFORE-EDIT & FUZZY PATCH HINTS ==================== */

  /**
   * Enregistre qu'un fichier a été lu ou créé dans cette conversation.
   * @param {string} convoId
   * @param {string} chemin
   */
  function markFileRead(convoId, chemin) {
    const id = String(convoId || 'default');
    const p = normPath(chemin);
    if (!p) return;
    if (!filesReadByConvo[id]) filesReadByConvo[id] = new Set();
    filesReadByConvo[id].add(p);
  }

  /**
   * Vérifie si un fichier a déjà été lu ou créé dans la session.
   * @param {string} convoId
   * @param {string} chemin
   * @returns {boolean}
   */
  function wasFileRead(convoId, chemin) {
    const id = String(convoId || 'default');
    const p = normPath(chemin);
    if (!p || !filesReadByConvo[id]) return false;
    if (filesReadByConvo[id].has(p)) return true;
    // Correspondance suffixe (ex. "docs/chat-demo.js" vs "chat-demo.js")
    for (const known of filesReadByConvo[id]) {
      if (known.endsWith('/' + p) || p.endsWith('/' + known)) return true;
    }
    return false;
  }

  /**
   * Lorsque `old_string` échoue dans un patch, retrouve la fenêtre la plus proche dans le fichier
   * et retourne les ±radius lignes réelles numérotées pour correction immédiate au tour suivant.
   * @param {string} fileContent
   * @param {string} oldString
   * @param {number} [radius]
   * @returns {string}
   */
  function findClosestPatchContext(fileContent, oldString, radius) {
    const rad = Math.max(4, Number(radius) || 10);
    const lines = String(fileContent || '').replace(/\r\n/g, '\n').split('\n');
    const needleLines = String(oldString || '').replace(/\r\n/g, '\n').split('\n')
      .map((l) => l.trim())
      .filter((l) => l.length >= 3);
    if (!lines.length || !needleLines.length) return '';

    const anchor = needleLines[0];
    const anchorTokens = anchor.toLowerCase().split(/[^a-z0-9_]+/).filter((w) => w.length >= 2);
    let bestIdx = -1;
    let bestScore = 0;

    for (let i = 0; i < lines.length; i++) {
      const low = lines[i].trim().toLowerCase();
      if (!low) continue;
      let score = 0;
      if (low === anchor.toLowerCase()) score += 50;
      else if (low.includes(anchor.toLowerCase().slice(0, 28))) score += 25;
      for (let t = 0; t < anchorTokens.length; t++) {
        if (low.includes(anchorTokens[t])) score += 3;
      }
      // Bonus si les lignes suivantes matchent aussi
      for (let k = 1; k < Math.min(needleLines.length, 4) && i + k < lines.length; k++) {
        const nextLow = lines[i + k].trim().toLowerCase();
        const targetLow = needleLines[k].toLowerCase();
        if (nextLow === targetLow) score += 15;
        else if (targetLow.length >= 6 && nextLow.includes(targetLow.slice(0, 16))) score += 6;
      }
      if (score > bestScore) {
        bestScore = score;
        bestIdx = i;
      }
    }

    if (bestIdx < 0 || bestScore < 6) return '';
    const start = Math.max(0, bestIdx - rad);
    const end = Math.min(lines.length - 1, bestIdx + Math.max(needleLines.length, 1) + rad);
    const numbered = [];
    for (let j = start; j <= end; j++) {
      numbered.push((j + 1) + ': ' + lines[j]);
    }
    return 'Zone la plus proche dans le fichier (lignes ' + (start + 1) + '-' + (end + 1) + ') :\n' + numbered.join('\n');
  }

  /* ==================== C. AUTO-CONTEXT PACK (TOUR 1) ==================== */

  /**
   * Construit un pack de contexte ultra-compact (~120 tokens) injecté au tour 1.
   * @param {{ os?: string, shell?: string, cwd?: string, stack?: string[], scripts?: string[], topFiles?: string[] }} env
   * @returns {string}
   */
  function buildAutoContextPack(env) {
    if (!env || typeof env !== 'object') return '';
    const lines = ['<contexte_environnement>'];
    if (env.os || env.shell) {
      lines.push('OS / Shell : ' + [env.os, env.shell].filter(Boolean).join(' · '));
    }
    if (env.cwd) lines.push('Dossier actif : ' + env.cwd);
    if (Array.isArray(env.stack) && env.stack.length) {
      lines.push('Stack détectée : ' + env.stack.slice(0, 8).join(', '));
    }
    if (Array.isArray(env.scripts) && env.scripts.length) {
      lines.push('Scripts disponibles : ' + env.scripts.slice(0, 8).join(', '));
    }
    if (Array.isArray(env.topFiles) && env.topFiles.length) {
      lines.push('Fichiers clés : ' + env.topFiles.slice(0, 10).join(', '));
    }
    if (lines.length <= 1) return '';
    lines.push('</contexte_environnement>');
    return lines.join('\n');
  }

  /* ==================== D. COMPILER / SYNTAX VERIFY ±8 LIGNES ==================== */

  /**
   * Formate une erreur de syntaxe avec les ±8 lignes numérotées autour de la ligne fautive.
   * @param {string} chemin
   * @param {string} contenu
   * @param {string[]} erreurs
   * @returns {string}
   */
  function formatSyntaxFeedback(chemin, contenu, erreurs) {
    if (!Array.isArray(erreurs) || !erreurs.length) return '';
    const lines = String(contenu || '').replace(/\r\n/g, '\n').split('\n');
    const errText = erreurs.join('\n');
    const lineMatch = errText.match(/(?:line|ligne|at line|:)\s*(\d+)/i);
    let snippet = '';
    if (lineMatch) {
      const errLine = Math.max(1, Math.min(lines.length, parseInt(lineMatch[1], 10)));
      const from = Math.max(1, errLine - 8);
      const to = Math.min(lines.length, errLine + 8);
      const excerpt = [];
      for (let i = from; i <= to; i++) {
        excerpt.push((i === errLine ? '>> ' : '   ') + i + ': ' + lines[i - 1]);
      }
      snippet = '\nExtrait autour de la ligne ' + errLine + ' (' + chemin + ') :\n' + excerpt.join('\n');
    }
    return '[ERREUR SYNTAXE ' + chemin + ']\n' + errText + snippet + '\nAction : corrige immédiatement cette erreur de syntaxe avant de conclure.';
  }

  /* ==================== E. ANCRE DE RÉCENCE (<objectif_actif>) ==================== */

  /**
   * Après 6+ tours d'outils, injecte une ancre de récence de 2-3 lignes juste avant
   * la fin du dernier retour outil pour prévenir la dérive d'objectif (context rot).
   * @param {any} workingMemory
   * @param {number} turnCount
   * @param {Array<{ title?: string, status?: string }>} [planSteps]
   * @returns {string}
   */
  function buildRecencyAnchor(workingMemory, turnCount, planSteps) {
    if ((Number(turnCount) || 0) < 6) return '';
    const parts = [];
    if (workingMemory && workingMemory.objectif) {
      parts.push('Objectif initial : ' + String(workingMemory.objectif).slice(0, 180));
    }
    if (workingMemory && Array.isArray(workingMemory.fichiers_modifies) && workingMemory.fichiers_modifies.length) {
      parts.push('Déjà modifiés : ' + workingMemory.fichiers_modifies.slice(-6).join(', '));
    }
    if (Array.isArray(planSteps) && planSteps.length) {
      const restants = planSteps
        .filter((s) => s && s.status !== 'done' && s.status !== 'skipped')
        .map((s) => String(s.title || '').trim())
        .filter(Boolean)
        .slice(0, 4);
      if (restants.length) parts.push('Étapes restantes : ' + restants.join(' → '));
    }
    if (!parts.length) return '';
    return '<objectif_actif>\n' + parts.join('\n') + '\nReste strictement focalisé sur l’objectif et vérifie ton travail avant de conclure.\n</objectif_actif>';
  }

  /* ==================== F. RÉCUPÉRATION TOOL CALLS XML/JSON ÉCHAPPÉS ==================== */

  /**
   * Certains modèles open-weights (Qwen, DeepSeek, Nemotron) émettent parfois des appels
   * `<tool_call>{"name":"...","arguments":{...}}</tool_call>` dans le texte visible au lieu
   * du champ natif `tool_calls`. Cette fonction les récupère proprement.
   * @param {string} text
   * @returns {{ cleanedText: string, calls: Array<{ name: string, args: string }> }}
   */
  function extractFallbackToolCalls(text) {
    const src = String(text || '');
    if (src.indexOf('<tool_call>') < 0 && src.indexOf('<function_call>') < 0) {
      return { cleanedText: src, calls: [] };
    }
    /** @type {Array<{ name: string, args: string }>} */
    const calls = [];
    const cleaned = src.replace(/<(?:tool_call|function_call)>\s*([\s\S]*?)\s*<\/(?:tool_call|function_call)>/gi, (full, inner) => {
      const parsed = repairJsonArgs(inner);
      if (parsed && typeof parsed === 'object' && typeof parsed.name === 'string') {
        const argObj = parsed.arguments !== undefined ? parsed.arguments : (parsed.args !== undefined ? parsed.args : {});
        calls.push({
          name: parsed.name.trim(),
          args: typeof argObj === 'string' ? argObj : JSON.stringify(argObj),
        });
        return '';
      }
      return full;
    }).trim();
    return { cleanedText: cleaned, calls };
  }

  /* ==================== G. SORTIES ORIENTÉES ACTION (TRONCATURE MILIEU + HINTS) ==================== */

  /**
   * Troncature intelligente par le milieu (garde les `headLines` premières lignes +
   * les `tailLines` dernières lignes où se trouvent les erreurs et verdicts).
   * @param {string} text
   * @param {number} [headLines]
   * @param {number} [tailLines]
   * @returns {string}
   */
  function middleTruncateLines(text, headLines, tailLines) {
    const raw = String(text || '');
    const lines = raw.replace(/\r\n/g, '\n').split('\n');
    const head = Math.max(5, Number(headLines) || 20);
    const tail = Math.max(10, Number(tailLines) || 40);
    if (lines.length <= head + tail + 2) return raw;
    const omitted = lines.length - head - tail;
    return lines.slice(0, head).join('\n')
      + '\n\n[… ' + omitted + ' lignes masquées au milieu — utilise read_file/grep si besoin …]\n\n'
      + lines.slice(-tail).join('\n');
  }

  /**
   * Déduit un conseil d'action concret à partir d'une erreur d'exécution courante.
   * @param {string} stderr
   * @param {string} [commande]
   * @returns {string}
   */
  function inferErrorNextHint(stderr, commande) {
    const err = String(stderr || '');
    const cmd = String(commande || '');
    if (!err) return '';
    if (/not recognized as the name of a cmdlet|n'est pas reconnu|command not found/i.test(err)) {
      if (/\bwhich\b/i.test(cmd)) return 'Hint : utilise `Get-Command <outil>` sous PowerShell au lieu de `which`.';
      return 'Hint : commande absente ou syntaxe non-PowerShell. Vérifie le nom exact ou utilise les outils natifs (read_file/list_dir/grep).';
    }
    if (/The token '&&' is not a valid statement separator|n'est pas un séparateur d'instructions valide/i.test(err)) {
      return 'Hint : PowerShell 5.1 interdit `&&`. Remplace `&&` par `;` (ou vérifie `$LASTEXITCODE`).';
    }
    if (/ENOENT|Cannot find path|introuvable|No such file or directory/i.test(err)) {
      return 'Hint : fichier ou dossier introuvable. Appelle `list_dir` pour vérifier le chemin relatif exact.';
    }
    if (/SyntaxError|Unexpected token|IndentationError/i.test(err)) {
      return 'Hint : erreur de syntaxe. Relis la zone fautive et corrige avec `edit_file`.';
    }
    if (/Cannot find module|ModuleNotFoundError/i.test(err)) {
      return 'Hint : dépendance manquante ou mauvais chemin d’import. Vérifie `package.json` ou le chemin relatif.';
    }
    return '';
  }

  /**
   * Formate un résultat d'outil de façon dense, structurée et orientée action.
   * @param {{ tool?: string, target?: string, ok?: boolean, code?: number | null, stdout?: string, stderr?: string, hint?: string }} res
   * @returns {string}
   */
  function formatActionableToolResult(res) {
    const r = res || {};
    const status = r.ok === false ? 'error' : 'ok';
    const out = middleTruncateLines(String(r.stdout || '').trim(), 20, 40);
    const err = middleTruncateLines(String(r.stderr || '').trim(), 15, 30);
    const hint = r.hint || (status === 'error' ? inferErrorNextHint(err, r.target || '') : '');
    const lines = [];
    lines.push('status: ' + status + (typeof r.code === 'number' ? (' | code: ' + r.code) : '') + (r.tool ? (' | tool: ' + r.tool) : ''));
    if (r.target) lines.push('target: ' + String(r.target).slice(0, 180));
    if (out) lines.push('output:\n' + out);
    if (err) lines.push('stderr:\n' + err);
    if (hint) lines.push('next_hint: ' + hint);
    return lines.join('\n');
  }

  const api = {
    TOOL_SPECS,
    repairJsonArgs,
    parseAndValidateToolArgs,
    lintShellCommand,
    markFileRead,
    wasFileRead,
    findClosestPatchContext,
    buildAutoContextPack,
    formatSyntaxFeedback,
    buildRecencyAnchor,
    extractFallbackToolCalls,
    middleTruncateLines,
    inferErrorNextHint,
    formatActionableToolResult,
  };

  if (typeof window !== 'undefined') /** @type {any} */ (window).AthenaGuardrails = api;
  if (typeof root !== 'undefined' && root && (typeof window === 'undefined' || root !== window)) /** @type {any} */ (root).AthenaGuardrails = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
