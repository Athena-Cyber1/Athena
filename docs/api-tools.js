// @ts-check
/* ============================================================================
 * Athéna — Schémas d'outils natifs & Traducteur tool_calls -> blocs (docs/api-tools.js)
 * Extrait de docs/api-shim.js pour isoler le contrat Function Calling.
 * ============================================================================ */
(function (root) {
  'use strict';

  const EST_WIN_HOTE = typeof navigator !== 'undefined' && /Win/i.test(navigator.userAgent || navigator.platform || '');

  const OUTILS_SCHEMA = [
    {
      type: 'function',
      function: {
        name: 'exec',
        description: 'Exécute une commande shell sur le poste (PowerShell/bash) pour lancer un programme, compiler, tester ou diagnostiquer.',
        parameters: {
          type: 'object',
          properties: { commande: { type: 'string', description: 'Commande shell exacte à exécuter' } },
          required: ['commande'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'read_file',
        description: 'Lit une fenêtre de lignes d\'un fichier texte (sûr, sans shell).',
        parameters: {
          type: 'object',
          properties: {
            fichier: { type: 'string', description: 'Chemin du fichier (relatif au projet, ex. "src/app.js", ou absolu)' },
            debut: { type: 'integer', description: 'Première ligne (1 par défaut)' },
            fin: { type: 'integer', description: 'Dernière ligne incluse' },
          },
          required: ['fichier'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'grep',
        description: 'Recherche récursive bornée par expression régulière dans un dossier.',
        parameters: {
          type: 'object',
          properties: {
            motif: { type: 'string', description: 'Expression régulière à rechercher' },
            chemin: { type: 'string', description: 'Dossier de recherche (défaut "." pour le projet courant)' },
            sous: { type: 'boolean', description: 'Sous-dossiers inclus (défaut true)' },
          },
          required: ['motif'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'list_dir',
        description: 'Liste les entrées d\'un dossier (dossiers d\'abord).',
        parameters: {
          type: 'object',
          properties: { chemin: { type: 'string', description: 'Chemin du dossier (utilise "." pour la racine du projet, jamais "/")' } },
          required: ['chemin'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'write_file',
        description: 'Écrit (écrase) un fichier texte dans le dossier de travail - annonce toujours le chemin avant.',
        parameters: {
          type: 'object',
          properties: {
            chemin: { type: 'string', description: 'Chemin RELATIF au dossier de travail (jamais absolu, jamais de ..)' },
            contenu: { type: 'string', description: 'Contenu texte à écrire (max 2 Mo)', maxLength: 2000000 },
          },
          required: ['chemin', 'contenu'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'patch_file',
        description: 'Modifie chirurgicalement un fichier existant (remplace un extrait exact par un nouveau texte) sans tout réécrire.',
        parameters: {
          type: 'object',
          properties: {
            chemin: { type: 'string', description: 'Chemin RELATIF du fichier à modifier' },
            recherche: { type: 'string', description: 'Extrait exact présent dans le fichier à remplacer' },
            remplacement: { type: 'string', description: 'Nouveau texte de remplacement' },
            tous: { type: 'boolean', description: 'Remplacer toutes les occurrences (défaut false)' },
          },
          required: ['chemin', 'recherche', 'remplacement'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'run_file',
        description: 'Exécute ou teste un fichier (.py, .js, .ts, .html, .ps1, .sh) et renvoie code de sortie, stdout et stderr.',
        parameters: {
          type: 'object',
          properties: {
            chemin: { type: 'string', description: 'Chemin RELATIF du fichier à exécuter ou tester' },
            test: { type: 'boolean', description: 'true pour lancer en mode test (pytest / node --test / bun test)' },
          },
          required: ['chemin'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'browser',
        description: 'Pilote le navigateur intégré (ouvrir <url>, snapshot, texte, inspect, capture, cliquer <ref>, taper <texte>, touche <touche>, defiler <dx,dy>, fermer). Utilise `inspect` pour capturer la page + erreurs console JS + débordements CSS.',
        parameters: {
          type: 'object',
          properties: {
            action: { type: 'string', description: 'Action navigateur (ouvrir, snapshot, texte, inspect, capture, cliquer, taper, touche, defiler, fermer)' },
            arg: { type: 'string', description: 'Argument de l\'action (ex. URL, ref e13, texte)' },
          },
          required: ['action'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'delegate_research',
        description: 'Lance un sous-agent lecture seule isolé pour explorer le projet (recherche floue, grep, extraits) sans encombrer ta fenêtre de contexte.',
        parameters: {
          type: 'object',
          properties: {
            question: { type: 'string', description: 'Question de recherche précise sur le code ou le projet' },
            chemin: { type: 'string', description: 'Sous-dossier cible optionnel (défaut ".")' },
          },
          required: ['question'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'revert_file',
        description: 'Restaure un fichier à son checkpoint exact d\'avant ta dernière écriture ou patch.',
        parameters: {
          type: 'object',
          properties: { chemin: { type: 'string', description: 'Chemin RELATIF du fichier à restaurer' } },
          required: ['chemin'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'delete_file',
        description: 'Supprime un fichier relatif au dossier de travail.',
        parameters: {
          type: 'object',
          properties: { chemin: { type: 'string', description: 'Chemin RELATIF du fichier à supprimer' } },
          required: ['chemin'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'move_file',
        description: 'Déplace ou renomme un fichier dans le dossier de travail.',
        parameters: {
          type: 'object',
          properties: {
            source: { type: 'string', description: 'Chemin RELATIF source' },
            destination: { type: 'string', description: 'Chemin RELATIF destination' },
          },
          required: ['source', 'destination'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'edit_file',
        description: 'Édition chirurgicale d\'un fichier existant (moteur flou 3 niveaux + diff unifié + diagnostic syntaxe/compilateur immédiat). Préfère edit_file à write_file dès que tu modifies un fichier existant.',
        parameters: {
          type: 'object',
          properties: {
            path: { type: 'string', description: 'Chemin RELATIF du fichier à modifier' },
            target: { type: 'string', description: 'Bloc exact existant à remplacer' },
            replacement: { type: 'string', description: 'Nouveau contenu de remplacement' },
            all: { type: 'boolean', description: 'Remplacer toutes les occurrences (défaut false)' },
          },
          required: ['path', 'target', 'replacement'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'spawn_subagent',
        description: 'Délègue une sous-tâche précise à un sous-agent autonome isolé (lecture seule pour research/reviewer/architect ; édition/exécution pour coder/tester). En mode async, retourne immédiatement un subagent_id.',
        parameters: {
          type: 'object',
          properties: {
            role: { type: 'string', description: 'Rôle : research, coder, reviewer, tester, architect ou personnalisé' },
            prompt: { type: 'string', description: 'Mission complète et précise avec le format de retour attendu' },
            mode: { type: 'string', enum: ['sync', 'async'], description: 'sync (attend le rapport final) ou async (arrière-plan)' },
            model_id: { type: 'string', description: 'Identifiant de modèle optionnel' },
          },
          required: ['role', 'prompt'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'check_subagent',
        description: 'Consulte l\'état ou attend le rapport final d\'un ou plusieurs sous-agents lancés en mode async.',
        parameters: {
          type: 'object',
          properties: {
            id: { type: 'string', description: 'Identifiant subagent_id (ou "all")' },
            wait: { type: 'boolean', description: 'true pour attendre la fin' },
          },
          required: ['id'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'outline_file',
        description: 'Renvoie la carte des symboles (fonctions, classes, structs) avec leurs numéros de lignes exacts pour lire uniquement la zone utile.',
        parameters: {
          type: 'object',
          properties: { chemin: { type: 'string', description: 'Chemin RELATIF du fichier à cartographier' } },
          required: ['chemin'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'search_files',
        description: 'Recherche rapide de fichiers par nom ou motif glob dans le dossier projet.',
        parameters: {
          type: 'object',
          properties: { motif: { type: 'string', description: 'Nom partiel ou motif de fichier (ex. "chat-demo", "*.rs")' } },
          required: ['motif'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'verify_project',
        description: 'Lance la vérification rapide du projet (typecheck/lint/tests selon package.json ou Cargo.toml) et renvoie uniquement les diagnostics compilateur structurés.',
        parameters: {
          type: 'object',
          properties: { scope: { type: 'string', description: 'Optionnel : "fast" (défaut) ou "full"' } },
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'rollback_turn',
        description: 'Restaure atomiquement les fichiers modifiés pendant le tour courant vers leur état initial si une série d\'éditions a introduit une régression.',
        parameters: {
          type: 'object',
          properties: { raison: { type: 'string', description: 'Raison du rollback' } },
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'update_plan',
        description: 'Affiche et met à jour la checklist d\'étapes en direct dans l\'interface (pending, in_progress, done) pour toute tâche en 3+ étapes.',
        parameters: {
          type: 'object',
          properties: {
            steps: {
              type: 'array',
              description: 'Étapes ordonnées avec title et status (pending, in_progress, done, skipped)',
              items: {
                type: 'object',
                properties: {
                  title: { type: 'string' },
                  status: { type: 'string', enum: ['pending', 'in_progress', 'done', 'skipped'] },
                },
                required: ['title', 'status'],
              },
            },
          },
          required: ['steps'],
        },
      },
    },
  ];

  /**
   * @param {Array<any>} appels
   * @param {any} delta
   */
  function accumulerToolCalls(appels, delta) {
    if (!delta || !Array.isArray(delta.tool_calls)) return appels;
    for (let i = 0; i < delta.tool_calls.length; i++) {
      const tc = delta.tool_calls[i];
      if (!tc) continue;
      const idx = (typeof tc.index === 'number' && tc.index >= 0) ? tc.index : i;
      if (!appels[idx]) appels[idx] = { id: '', name: '', args: '' };
      if (typeof tc.id === 'string' && tc.id) appels[idx].id = tc.id;
      if (tc.function) {
        if (typeof tc.function.name === 'string') appels[idx].name += tc.function.name;
        if (typeof tc.function.arguments === 'string') appels[idx].args += tc.function.arguments;
      }
    }
    return appels;
  }

  /** @param {Array<any>} appels */
  function formaterToolCallsNatifs(appels) {
    const out = [];
    for (let i = 0; i < (appels || []).length; i++) {
      const a = appels[i];
      if (!a || !a.name) continue;
      out.push({
        id: a.id || ('call_' + Date.now().toString(36) + '_' + i),
        type: 'function',
        function: {
          name: String(a.name),
          arguments: typeof a.args === 'string' ? a.args : JSON.stringify(a.args || {}),
        },
      });
    }
    return out;
  }

  /** @param {string} texte */
  function cloturePour(texte) {
    const m = String(texte || '').match(/`{3,}/g);
    let max = 2;
    if (m) {
      for (let i = 0; i < m.length; i++) if (m[i].length > max) max = m[i].length;
    }
    return '`'.repeat(max + 1);
  }

  /** @param {Array<any>} appels */
  function toolCallsVersBlocs(appels) {
    const morceaux = [];
    const gr = (typeof window !== 'undefined' && /** @type {any} */ (window).AthenaGuardrails)
      ? /** @type {any} */ (window).AthenaGuardrails
      : null;
    for (let iB = 0; iB < (appels || []).length; iB++) {
      const a = appels[iB];
      if (!a || !a.name) continue;
      const nom = String(a.name).trim();
      /** @type {any} */
      let obj = null;
      if (gr && typeof gr.parseAndValidateToolArgs === 'function') {
        const val = gr.parseAndValidateToolArgs(nom, a.args != null ? a.args : (a.function && a.function.arguments));
        if (!val.ok || !val.args) {
          morceaux.push('```athena-tool-error\n' + val.error + '\n```');
          continue;
        }
        obj = val.args;
      } else {
        try { obj = JSON.parse(a.args || '{}'); } catch (_) { obj = null; }
        if (!obj) {
          morceaux.push('```athena-tool-error\n[ERREUR OUTIL ' + nom + '] Arguments JSON invalides. Corrige le format JSON et réessaie.\n```');
          continue;
        }
      }

      if (nom === 'outline_file') {
        const oPath = String(obj.chemin || obj.path || '').replace(/"/g, '').trim();
        if (oPath) morceaux.push('```athena-read fichier="' + oPath + '" debut=1 fin=120\n```');
      } else if (nom === 'search_files') {
        const qSf = String(obj.motif || obj.query || '').replace(/"/g, '').trim();
        if (qSf) {
          const cmdSf = EST_WIN_HOTE
            ? "Get-ChildItem -Recurse -File -Filter '*" + qSf.replace(/'/g, "''") + "*' | Select-Object -First 30 FullName"
            : "find . -maxdepth 5 -iname '*" + qSf.replace(/'/g, "'\\''") + "*' | head -n 30";
          morceaux.push('```athena-exec\n' + cmdSf + '\n```');
        }
      } else if (nom === 'verify_project') {
        const cmdVer = EST_WIN_HOTE
          ? "if (Test-Path package.json) { npm run typecheck } elseif (Test-Path Cargo.toml) { cargo check } else { Write-Output 'OK' }"
          : "if [ -f package.json ]; then npm run typecheck; elif [ -f Cargo.toml ]; then cargo check; else echo OK; fi";
        morceaux.push('```athena-exec\n' + cmdVer + '\n```');
      } else if (nom === 'rollback_turn') {
        morceaux.push('```athena-revert chemin="__turn__"\n```');
      } else if (nom === 'update_plan') {
        const stList = Array.isArray(obj.steps) ? obj.steps : (Array.isArray(obj.plan) ? obj.plan : []);
        if (stList.length) {
          const lignesPlan = stList.map((s) => {
            if (typeof s === 'string') return '- ' + (s.trim().startsWith('[') ? s.trim() : '[ ] ' + s.trim());
            const titre = String((s && (s.title || s.step || s.task || s.label || s.text || s.description)) || '').trim();
            if (!titre) return '';
            const st = String((s && (s.status || s.state)) || '').toLowerCase();
            const mark = (st === 'done' || st === 'completed' || (s && s.done === true))
              ? '[x]'
              : ((st === 'in_progress' || st === 'active' || st === 'working' || st === 'running') ? '[-]' : '[ ]');
            return '- ' + mark + ' ' + titre;
          }).filter(Boolean);
          if (lignesPlan.length) {
            if (typeof window !== 'undefined' && /** @type {any} */ (window).AthenaPlanUI && typeof /** @type {any} */ (window).AthenaPlanUI.renderPlan === 'function') {
              try { /** @type {any} */ (window).AthenaPlanUI.renderPlan(lignesPlan); } catch (_) {}
            }
            morceaux.push('```athena-plan\n' + lignesPlan.join('\n') + '\n```');
          }
        }
      } else if (nom === 'exec') {
        if (obj.commande) {
          const cmdT = String(obj.commande);
          const fE = cloturePour(cmdT);
          morceaux.push(fE + 'athena-exec\n' + cmdT + '\n' + fE);
        }
      } else if (nom === 'read_file') {
        const fR = String(obj.fichier || '').replace(/"/g, '');
        if (fR) {
          morceaux.push('```athena-read fichier="' + fR + '"'
            + (obj.debut ? ' debut=' + (+obj.debut) : '')
            + (obj.fin ? ' fin=' + (+obj.fin) : '') + '\n```');
        }
      } else if (nom === 'list_dir') {
        const dL = String(obj.chemin || '.').replace(/"/g, '');
        if (dL) morceaux.push('```athena-list chemin="' + dL + '"\n```');
      } else if (nom === 'grep') {
        const mG = String(obj.motif || '').replace(/[\r\n]/g, ' ');
        const cG = String(obj.chemin || '.').replace(/"/g, '');
        if (mG) {
          morceaux.push('```athena-grep motif="' + mG + '" chemin="' + cG + '"'
            + (obj.sous === false ? ' sous=false' : '') + '\n```');
        }
      } else if (nom === 'write_file') {
        const cE = String(obj.chemin || '').replace(/"/g, '');
        if (cE) {
          const contW = String(obj.contenu || '');
          const fW = cloturePour(contW);
          morceaux.push(fW + 'athena-file chemin="' + cE + '"\n' + contW + '\n' + fW);
        }
      } else if (nom === 'patch_file' || nom === 'edit_file') {
        const cP = String(obj.chemin || obj.path || '').replace(/"/g, '');
        const oldP = obj.recherche !== undefined ? obj.recherche : obj.target;
        const newP = obj.remplacement !== undefined ? obj.remplacement : obj.replacement;
        const allP = Boolean(obj.tous || obj.all);
        if (cP && typeof oldP === 'string' && typeof newP === 'string') {
          const corpsP = '<<<OLD\n' + oldP + '\n===\n' + newP + '\n>>>NEW';
          const fP = cloturePour(corpsP);
          morceaux.push(fP + 'athena-patch chemin="' + cP + '"' + (allP ? ' tous=true' : '') + '\n' + corpsP + '\n' + fP);
        }
      } else if (nom === 'run_file') {
        const cR = String(obj.chemin || '').replace(/"/g, '');
        if (cR) morceaux.push('```athena-run chemin="' + cR + '"' + (obj.test ? ' test=true' : '') + '\n```');
      } else if (nom === 'browser') {
        const actB = String(obj.action || '').trim();
        const argB = obj.arg != null ? String(obj.arg) : '';
        if (actB) morceaux.push('```athena-browser\n' + actB + (argB ? ' ' + argB : '') + '\n```');
      } else if (nom === 'delegate_research') {
        const qR = String(obj.question || '').replace(/"/g, "'").replace(/[\r\n]+/g, ' ').trim();
        const pR = String(obj.chemin || '.').replace(/"/g, '').trim();
        if (qR) morceaux.push('```athena-research question="' + qR + '" chemin="' + pR + '"\n```');
      } else if (nom === 'spawn_subagent') {
        const rSA = String(obj.role || 'assistant').replace(/"/g, "'").replace(/[\r\n]+/g, ' ').trim();
        const pSA = String(obj.prompt || '').trim();
        const mSA = String(obj.model_id || '').replace(/"/g, '').trim();
        const modeSA = obj.mode === 'async' ? 'async' : 'sync';
        if (pSA) {
          const fSA = cloturePour(pSA);
          morceaux.push(fSA + 'athena-subagent role="' + rSA + '" mode="' + modeSA + '"' + (mSA ? (' model="' + mSA + '"') : '') + '\n' + pSA + '\n' + fSA);
        }
      } else if (nom === 'check_subagent') {
        const idSA = String(obj.id || 'all').replace(/"/g, '').trim();
        const wSA = obj.wait === true ? ' wait=true' : '';
        morceaux.push('```athena-subagent-check id="' + idSA + '"' + wSA + '\n```');
      } else if (nom === 'revert_file') {
        const rvC = String(obj.chemin || '').replace(/"/g, '').trim();
        if (rvC) morceaux.push('```athena-revert chemin="' + rvC + '"\n```');
      } else if (nom === 'delete_file') {
        const delC = String(obj.chemin || '').trim();
        if (delC && !delC.includes('..')) {
          const cmdDel = EST_WIN_HOTE
            ? "Remove-Item -LiteralPath '" + delC.replace(/'/g, "''") + "' -Force"
            : "rm -f -- '" + delC.replace(/'/g, "'\\''") + "'";
          morceaux.push('```athena-exec\n' + cmdDel + '\n```');
        }
      } else if (nom === 'move_file') {
        const srcM = String(obj.source || '').trim();
        const dstM = String(obj.destination || '').trim();
        if (srcM && dstM && !srcM.includes('..') && !dstM.includes('..')) {
          const cmdMov = EST_WIN_HOTE
            ? "Move-Item -LiteralPath '" + srcM.replace(/'/g, "''") + "' -Destination '" + dstM.replace(/'/g, "''") + "' -Force"
            : "mv -- '" + srcM.replace(/'/g, "'\\''") + "' '" + dstM.replace(/'/g, "'\\''") + "'";
          morceaux.push('```athena-exec\n' + cmdMov + '\n```');
        }
      }
    }
    return morceaux.length ? morceaux.join('\n\n') : '';
  }

  /**
   * Parse et valide des tool_calls natifs en structures JSON prêtes à exécuter
   * sans passer par un round-trip Markdown ```athena-*.
   * @param {Array<any>} appels
   * @returns {Array<{ id: string, name: string, ok: boolean, args: any, error?: string }>}
   */
  function parserToolCallsStructures(appels) {
    const out = [];
    const gr = (typeof window !== 'undefined' && /** @type {any} */ (window).AthenaGuardrails)
      ? /** @type {any} */ (window).AthenaGuardrails
      : null;
    for (let i = 0; i < (appels || []).length; i++) {
      const a = appels[i];
      if (!a || !a.name) continue;
      const name = String(a.name).trim();
      const id = String(a.id || ('call_' + i));
      const raw = a.args != null ? a.args : (a.function && a.function.arguments);
      if (gr && typeof gr.parseAndValidateToolArgs === 'function') {
        const val = gr.parseAndValidateToolArgs(name, raw);
        out.push(val.ok ? { id, name, ok: true, args: val.args } : { id, name, ok: false, args: null, error: String(val.error || 'Arguments invalides') });
      } else {
        try {
          const parsed = typeof raw === 'string' ? JSON.parse(raw || '{}') : (raw || {});
          out.push({ id, name, ok: true, args: parsed });
        } catch (e) {
          out.push({ id, name, ok: false, args: null, error: 'Arguments JSON invalides : ' + (e && e.message ? e.message : String(e)) });
        }
      }
    }
    return out;
  }

  const api = {
    OUTILS_SCHEMA,
    accumulerToolCalls,
    formaterToolCallsNatifs,
    parserToolCallsStructures,
    cloturePour,
    toolCallsVersBlocs,
  };

  if (typeof window !== 'undefined') /** @type {any} */ (window).AthenaApiTools = api;
  if (typeof root !== 'undefined' && root && (typeof window === 'undefined' || root !== window)) /** @type {any} */ (root).AthenaApiTools = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
