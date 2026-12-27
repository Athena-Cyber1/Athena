// @ts-check
/**
 * Athéna — Orchestrateur Multi-Agents Autonome & Inspecteur Isolé (docs/orchestrator.js)
 * - Sous-agents réellement autonomes dotés d'une mini-boucle d'outils isolée (sans récursion) :
 *     * research / reviewer / architect -> outils lecture seule (read_file, grep, list_dir)
 *     * coder / tester                  -> outils complets (read, grep, list, write, patch, run, exec)
 * - Modes `sync` (attend le rapport condensé) et `async` (retour immédiat pour que l'orchestrateur
 *   continue sans jamais s'arrêter + `checkSubagent` / réveil automatique).
 * - Zéro fuite dans le chat principal : toute la conversation, les outils et le rapport Markdown
 *   du sous-agent vivent dans l'inspecteur dédié `#rside-subagent-view` de la sidebar droite.
 */
(function () {
  'use strict';

  const MAX_SUBAGENT_TURNS = 6;
  const MAX_REPORT_FOR_PARENT = 2600;

  /**
   * @typedef {Object} SubagentStep
   * @property {string} id
   * @property {string} tool
   * @property {string} verb
   * @property {string} target
   * @property {'running' | 'done' | 'error'} status
   * @property {number} ms
   */

  /**
   * @typedef {Object} SubagentItem
   * @property {string} id
   * @property {string} role
   * @property {string} label
   * @property {string} prompt
   * @property {'sync' | 'async'} mode
   * @property {'running' | 'done' | 'error' | 'cancelled'} status
   * @property {string} output
   * @property {string} reasoning
   * @property {string} model
   * @property {boolean} fromModel
   * @property {number} started_at
   * @property {number} duree_ms
   * @property {number} turns
   * @property {SubagentStep[]} steps
   * @property {Array<{ role: string, content: string, tool_calls?: any[], tool_call_id?: string, name?: string }>} history
   */

  /**
   * @typedef {Object} BgTaskItem
   * @property {string} id
   * @property {string} label
   * @property {string} commande
   * @property {string} status
   * @property {string} output
   * @property {number} started_at
   * @property {number} duree_ms
   * @property {number | null} [code]
   */

  /** @type {Record<string, string>} */
  const ROLE_PROMPTS = {
    research: 'Tu es un sous-agent de recherche et d\'analyse d\'Athéna. Utilise tes outils de lecture (read_file, grep, list_dir) pour vérifier directement dans le projet et rends une synthèse factuelle, concise et sourcée (chemins + lignes).',
    coder: 'Tu es un sous-agent développeur senior d\'Athéna. Lis les fichiers ciblés, applique des modifications propres et complètes (edit_file/write_file), teste-les (run_file/exec) et rends un compte-rendu factuel concis.',
    reviewer: 'Tu es un sous-agent relecteur de code d\'Athéna. Inspecte les fichiers réels avec tes outils de lecture et liste uniquement les bugs concrets, régressions et cas limites par ordre de gravité.',
    tester: 'Tu es un sous-agent QA/tests d\'Athéna. Écris et exécute des tests ciblés couvrant cas nominaux et cas limites, puis rapporte les résultats exacts.',
    architect: 'Tu es un sous-agent architecte logiciel d\'Athéna. Explore le code réel avec tes outils de lecture et propose une architecture claire, minimaliste et directement actionnable.',
  };

  /** @type {SubagentItem[]} */
  let subagents = [];
  /** @type {BgTaskItem[]} */
  let bgTasks = [];
  /** @type {Record<string, AbortController>} */
  const abortMap = Object.create(null);
  /** @type {Record<string, Promise<SubagentItem | null>>} */
  const promiseMap = Object.create(null);
  /** @type {string | null} */
  let activeInspectorId = null;

  function uid() {
    return 'sa_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7);
  }

  function activeCwd() {
    try {
      const w = /** @type {any} */ (window);
      if (typeof w.athenaDossierActif === 'function') return String(w.athenaDossierActif() || '');
    } catch {}
    return '';
  }

  function activeModelId() {
    try {
      const w = /** @type {any} */ (window);
      if (w.AthenaStore && typeof w.AthenaStore.get === 'function') {
        const m = w.AthenaStore.get('activeModel');
        if (typeof m === 'string' && m) return m;
      }
      const saved = typeof localStorage !== 'undefined' ? localStorage.getItem('athena_modele') : '';
      if (saved && saved !== 'auto') return saved;
    } catch {}
    return '';
  }

  /**
   * Profil de permissions outils selon le rôle du sous-agent (jamais récursif).
   * @param {string} role
   * @returns {'readonly' | 'full'}
   */
  function toolsModeForRole(role) {
    const r = String(role || '').trim().toLowerCase();
    if (/^(coder|dev|develop|tester|qa|fix|builder|implement)/.test(r)) return 'full';
    return 'readonly';
  }

  /** @param {Array<[string, Record<string, string>]>} paths */
  function svgEl(paths) {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('class', 'ico');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    for (let i = 0; i < paths.length; i++) {
      const el = document.createElementNS(ns, paths[i][0]);
      const attrs = paths[i][1];
      for (const k in attrs) el.setAttribute(k, attrs[k]);
      svg.appendChild(el);
    }
    return svg;
  }

  /** @param {number} ms */
  function fmtDur(ms) {
    if (!ms || ms < 1000) return (ms || 0) + ' ms';
    return (ms / 1000).toFixed(1) + ' s';
  }

  /** @param {SubagentItem} item */
  function emitUpdate(item) {
    try {
      window.dispatchEvent(new CustomEvent('athena:subagent-update', { detail: item }));
    } catch {}
  }

  function updateSidebarIndicator() {
    const btn = document.getElementById('btn-sidebar-droite');
    if (!btn) return;
    const running = subagents.filter((x) => x.status === 'running').length
      + bgTasks.filter((x) => x.status === 'running').length;
    if (running > 0) btn.dataset.subagentsRunning = String(running);
    else delete btn.dataset.subagentsRunning;
  }

  /**
   * Condense un rapport de sous-agent pour le contexte de l'orchestrateur parent.
   * @param {SubagentItem} item
   * @returns {string}
   */
  function formatReportForParent(item) {
    const head = '[Sous-agent id=' + item.id + ' role=' + item.role + ' statut=' + item.status
      + ' outils=' + item.steps.length + ' duree=' + fmtDur(item.duree_ms) + ']';
    const body = String(item.output || '').trim();
    if (!body) return head + '\n(aucune sortie)';
    if (body.length <= MAX_REPORT_FOR_PARENT) return head + '\n' + body;
    const keepHead = Math.floor(MAX_REPORT_FOR_PARENT * 0.65);
    const keepTail = MAX_REPORT_FOR_PARENT - keepHead - 80;
    return head + '\n'
      + body.slice(0, keepHead)
      + '\n\n[… rapport condensé (' + body.length + ' car. complets dans l\'inspecteur ' + item.id + ') …]\n\n'
      + body.slice(-Math.max(0, keepTail));
  }

  /**
   * Affiche le contenu dans le viewer code de repli (utilisé pour les tâches bg).
   * @param {string} title
   * @param {string} content
   * @param {string} [lang]
   */
  function openOutputInViewer(title, content, lang) {
    const w = /** @type {any} */ (window);
    if (typeof w.athenaOuvrirCode === 'function') {
      w.athenaOuvrirCode({ nom: title, chemin: title, contenu: content || '(vide)', langage: lang || 'markdown' });
      return;
    }
    const rside = document.getElementById('sidebar-droite');
    const vueCode = document.getElementById('rside-code');
    const crumb = document.getElementById('rside-code-crumb');
    const body = document.getElementById('rside-code-body');
    if (!rside || !vueCode || !body) return;
    rside.querySelectorAll('.rside-vue').forEach((v) => { /** @type {HTMLElement} */ (v).hidden = true; });
    rside.hidden = false;
    vueCode.hidden = false;
    if (crumb) crumb.textContent = title;
    body.replaceChildren();
    const pre = document.createElement('pre');
    pre.className = 'rside-diff-pre';
    pre.textContent = content || '(en attente de sortie…)';
    body.appendChild(pre);
  }

  /* ==================== INSPECTEUR DÉDIÉ SOUS-AGENT (#rside-subagent-view) ==================== */
  function renderInspector() {
    if (!activeInspectorId) return;
    const view = document.getElementById('rside-subagent-view');
    if (!view || view.hidden) return;
    const item = subagents.find((x) => x.id === activeInspectorId);
    if (!item) return;

    const titleEl = document.getElementById('rside-sa-title');
    const metaEl = document.getElementById('rside-sa-meta');
    const stopBtn = /** @type {HTMLButtonElement | null} */ (document.getElementById('rside-sa-stop'));
    const bodyEl = document.getElementById('rside-sa-body');
    const inputEl = /** @type {HTMLInputElement | null} */ (document.getElementById('rside-sa-input'));
    const sendBtn = /** @type {HTMLButtonElement | null} */ (document.getElementById('rside-sa-send'));

    if (titleEl) titleEl.textContent = 'Sous-agent · ' + item.label;
    const elapsed = item.duree_ms || (Date.now() - item.started_at);
    const stTxt = item.status === 'running' ? 'En cours'
      : (item.status === 'done' ? 'Terminé' : (item.status === 'cancelled' ? 'Annulé' : 'Erreur'));
    if (metaEl) {
      metaEl.textContent = stTxt + ' · ' + fmtDur(elapsed)
        + (item.steps.length ? (' · ' + item.steps.length + ' outil' + (item.steps.length > 1 ? 's' : '')) : '')
        + (item.model && item.model !== 'auto' ? (' · ' + item.model) : '');
    }
    if (stopBtn) stopBtn.hidden = item.status !== 'running';
    if (inputEl) inputEl.disabled = item.status === 'running';
    if (sendBtn) sendBtn.disabled = item.status === 'running';

    if (!bodyEl) return;
    const wasAtBottom = bodyEl.scrollHeight - bodyEl.scrollTop - bodyEl.clientHeight < 64;
    bodyEl.replaceChildren();

    // 1. Mission
    const missionCard = document.createElement('div');
    missionCard.className = 'rside-sa-mission';
    const mLbl = document.createElement('div');
    mLbl.className = 'rside-sa-sec-lbl';
    mLbl.textContent = 'Mission';
    const mTxt = document.createElement('div');
    mTxt.className = 'rside-sa-mission-txt';
    mTxt.textContent = item.prompt;
    missionCard.append(mLbl, mTxt);
    bodyEl.appendChild(missionCard);

    // 2. Timeline des outils exécutés en isolation
    if (item.steps.length) {
      const stepsBox = document.createElement('div');
      stepsBox.className = 'rside-sa-steps';
      const sLbl = document.createElement('div');
      sLbl.className = 'rside-sa-sec-lbl';
      sLbl.textContent = 'Actions isolées (' + item.steps.length + ')';
      stepsBox.appendChild(sLbl);
      const ul = document.createElement('ul');
      ul.className = 'rside-sa-steps-list';
      for (let i = 0; i < item.steps.length; i++) {
        const st = item.steps[i];
        const li = document.createElement('li');
        li.className = 'rside-sa-step status-' + st.status;
        const dot = document.createElement('span');
        dot.className = 'rside-orch-dot';
        const vSpan = document.createElement('span');
        vSpan.className = 'rside-sa-step-verb';
        vSpan.textContent = st.verb;
        const tSpan = document.createElement('span');
        tSpan.className = 'rside-sa-step-target';
        tSpan.textContent = st.target;
        tSpan.title = st.target;
        const dSpan = document.createElement('span');
        dSpan.className = 'rside-sa-step-dur';
        dSpan.textContent = st.status === 'running' ? '…' : fmtDur(st.ms);
        li.append(dot, vSpan, tSpan, dSpan);
        ul.appendChild(li);
      }
      stepsBox.appendChild(ul);
      bodyEl.appendChild(stepsBox);
    }

    // 3. Réflexion repliable (si présente)
    if (item.reasoning && item.reasoning.trim()) {
      const det = document.createElement('details');
      det.className = 'rside-sa-reasoning';
      const sum = document.createElement('summary');
      sum.textContent = 'Réflexion du sous-agent';
      const preR = document.createElement('pre');
      preR.textContent = item.reasoning.slice(-8000);
      det.append(sum, preR);
      bodyEl.appendChild(det);
    }

    // 4. Rapport final rendu en vrai Markdown
    const outBox = document.createElement('div');
    outBox.className = 'rside-sa-report md';
    const w = /** @type {any} */ (window);
    const outTxt = item.output || (item.status === 'running' ? '_Exécution en cours…_' : '_Aucune sortie._');
    if (typeof w.athenaRenderMarkdown === 'function') {
      try {
        outBox.appendChild(w.athenaRenderMarkdown(outTxt));
      } catch {
        outBox.textContent = outTxt;
      }
    } else {
      outBox.textContent = outTxt;
    }
    bodyEl.appendChild(outBox);

    if (wasAtBottom) {
      try { bodyEl.scrollTop = bodyEl.scrollHeight; } catch {}
    }
  }

  /** @param {string} id */
  function openSubagentViewer(id) {
    const item = subagents.find((x) => x.id === id);
    if (!item) return false;
    activeInspectorId = id;

    const rside = document.getElementById('sidebar-droite');
    const view = document.getElementById('rside-subagent-view');
    if (!rside || !view) {
      openOutputInViewer('Sous-agent · ' + item.label, item.output || 'Exécution en cours…', 'markdown');
      return true;
    }
    if (typeof window !== 'undefined' && /** @type {any} */ (window).AthenaTauri && /** @type {any} */ (window).AthenaTauri.setBrowserVisible) {
      try { /** @type {any} */ (window).AthenaTauri.setBrowserVisible(false); } catch {}
    }
    rside.querySelectorAll('.rside-vue').forEach((v) => { /** @type {HTMLElement} */ (v).hidden = true; });
    rside.hidden = false;
    view.hidden = false;
    renderInspector();
    return true;
  }

  /**
   * Recherche un sous-agent par id exact, ou par rôle + extrait de mission.
   * @param {string} [idOrRole]
   * @param {string} [promptSnippet]
   */
  function findSubagentByHint(idOrRole, promptSnippet) {
    const key = String(idOrRole || '').trim();
    if (key) {
      const exact = subagents.find((x) => x.id === key);
      if (exact) return exact;
    }
    const snip = String(promptSnippet || '').replace(/\s+/g, ' ').trim().toLowerCase().slice(0, 60);
    const roleLow = key.toLowerCase();
    if (snip) {
      const byPrompt = subagents.find((x) => String(x.prompt || '').replace(/\s+/g, ' ').trim().toLowerCase().includes(snip));
      if (byPrompt) return byPrompt;
    }
    if (roleLow) {
      const byRole = subagents.find((x) => String(x.role || '').toLowerCase() === roleLow || String(x.label || '').toLowerCase() === roleLow);
      if (byRole) return byRole;
    }
    return subagents.length ? subagents[0] : null;
  }

  /**
   * Ouvre directement le sous-agent ciblé (ou la section Sous-agents de la sidebar droite).
   * @param {string} [idOrRole]
   * @param {string} [promptSnippet]
   */
  function openSubagentsPanel(idOrRole, promptSnippet) {
    const match = findSubagentByHint(idOrRole, promptSnippet);
    if (match && openSubagentViewer(match.id)) return true;

    const rside = document.getElementById('sidebar-droite');
    const menuView = document.getElementById('rside-menu');
    const secAgents = document.getElementById('rside-sec-agents');
    if (!rside) return false;
    if (typeof window !== 'undefined' && /** @type {any} */ (window).AthenaTauri && /** @type {any} */ (window).AthenaTauri.setBrowserVisible) {
      try { /** @type {any} */ (window).AthenaTauri.setBrowserVisible(false); } catch {}
    }
    rside.querySelectorAll('.rside-vue').forEach((v) => { /** @type {HTMLElement} */ (v).hidden = true; });
    rside.hidden = false;
    if (menuView) menuView.hidden = false;
    render();
    if (secAgents && typeof secAgents.scrollIntoView === 'function') {
      try { secAgents.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); } catch {}
    }
    return true;
  }

  /**
   * @param {HTMLElement | null} listEl
   * @param {HTMLElement | null} countEl
   * @param {Array<any>} items
   * @param {'agent' | 'task'} kind
   */
  function renderSection(listEl, countEl, items, kind) {
    if (!listEl || !countEl) return;
    countEl.textContent = String(items.length);
    listEl.replaceChildren();
    if (!items.length) {
      const empty = document.createElement('div');
      empty.className = 'rside-orch-empty';
      empty.textContent = kind === 'agent' ? 'Aucun sous-agent actif' : 'Aucune tâche en cours';
      listEl.appendChild(empty);
      return;
    }

    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      const row = document.createElement('div');
      row.className = 'rside-orch-row status-' + item.status;

      const mainBtn = document.createElement('button');
      mainBtn.type = 'button';
      mainBtn.className = 'rside-orch-main';
      const dot = document.createElement('span');
      dot.className = 'rside-orch-dot';
      const info = document.createElement('span');
      info.className = 'rside-orch-info';
      const lbl = document.createElement('span');
      lbl.className = 'rside-orch-label';
      lbl.textContent = item.label;
      const meta = document.createElement('span');
      meta.className = 'rside-orch-meta';
      const elapsed = item.duree_ms || (Date.now() - item.started_at);
      const stLabel = item.status === 'running' ? 'En cours'
        : (item.status === 'done' ? 'Terminé' : (item.status === 'cancelled' ? 'Annulé' : 'Erreur'));
      const nbSteps = Array.isArray(item.steps) && item.steps.length ? (' · ' + item.steps.length + ' outil' + (item.steps.length > 1 ? 's' : '')) : '';
      meta.textContent = stLabel + ' · ' + fmtDur(elapsed) + nbSteps + (item.fromModel ? ' · auto' : '');
      info.append(lbl, meta);
      mainBtn.append(dot, info);
      mainBtn.addEventListener('click', () => {
        if (kind === 'agent') openSubagentViewer(item.id);
        else openOutputInViewer('Tâche · ' + item.label, item.output || '(sortie vide)', 'text');
      });

      row.appendChild(mainBtn);

      if (item.status === 'running') {
        const stopBtn = document.createElement('button');
        stopBtn.type = 'button';
        stopBtn.className = 'rside-ico-btn';
        stopBtn.title = 'Arrêter';
        stopBtn.setAttribute('aria-label', 'Arrêter');
        stopBtn.appendChild(svgEl([['rect', { x: '6', y: '6', width: '12', height: '12', rx: '2' }]]));
        stopBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          if (kind === 'agent') cancelSubagent(item.id);
          else cancelBgTask(item.id);
        });
        row.appendChild(stopBtn);
      } else {
        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'rside-ico-btn';
        delBtn.title = 'Retirer';
        delBtn.setAttribute('aria-label', 'Retirer');
        delBtn.appendChild(svgEl([
          ['path', { d: 'M18 6 6 18' }],
          ['path', { d: 'm6 6 12 12' }],
        ]));
        delBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          if (kind === 'agent') {
            subagents = subagents.filter((x) => x.id !== item.id);
            if (activeInspectorId === item.id) activeInspectorId = null;
          } else {
            bgTasks = bgTasks.filter((x) => x.id !== item.id);
          }
          render();
        });
        row.appendChild(delBtn);
      }

      listEl.appendChild(row);
    }
  }

  function render() {
    renderSection(
      document.getElementById('rside-agents-list'),
      document.getElementById('rside-agents-count'),
      subagents,
      'agent'
    );
    renderSection(
      document.getElementById('rside-tasks-list'),
      document.getElementById('rside-tasks-count'),
      bgTasks,
      'task'
    );
    updateSidebarIndicator();
    renderInspector();
  }

  /**
   * Construit le prompt système d'un sous-agent en fonction de son rôle.
   * @param {string} role
   * @returns {string}
   */
  function buildSubagentSystem(role) {
    const key = String(role || '').trim().toLowerCase();
    const base = ROLE_PROMPTS[key]
      || ('Tu es un sous-agent autonome spécialisé d\'Athéna (' + (role || 'assistant') + ').');
    const mode = toolsModeForRole(role);
    const toolsHint = mode === 'full'
      ? 'Tu disposes d\'outils locaux réels (read_file, grep, list_dir, edit_file, write_file, run_file, exec) : utilise-les pour lire, modifier et vérifier avant de rendre ton rapport.'
      : 'Tu disposes d\'outils de lecture réels (read_file, grep, list_dir) : vérifie les fichiers du projet avant de répondre.';
    return base + ' ' + toolsHint
      + ' Travaille dans ton contexte isolé et termine par un rapport direct, structuré et immédiatement exploitable par l\'agent orchestrateur.';
  }

  /* ==================== EXÉCUTION ISOLÉE D'OUTILS POUR SOUS-AGENT ==================== */
  /**
   * Exécute un tool_call du sous-agent sans polluer le DOM du chat principal.
   * @param {any} tc
   * @param {'readonly' | 'full'} mode
   * @param {AbortSignal} signal
   * @returns {Promise<{ tool: string, verb: string, target: string, ok: boolean, output: string }>}
   */
  async function executerOutilSousAgent(tc, mode, signal) {
    const fn = tc && tc.function ? tc.function : {};
    const name = String(fn.name || '').trim();
    let args = {};
    try { args = typeof fn.arguments === 'string' ? JSON.parse(fn.arguments || '{}') : (fn.arguments || {}); } catch { args = {}; }
    const cwd = activeCwd();
    const cwdQ = cwd ? ('&cwd=' + encodeURIComponent(cwd)) : '';

    if (name === 'read_file') {
      const f = String(args.fichier || args.chemin || args.path || '').trim();
      const q = '/api/read?chemin=' + encodeURIComponent(f)
        + (args.debut ? '&debut=' + encodeURIComponent(String(args.debut)) : '')
        + (args.fin ? '&fin=' + encodeURIComponent(String(args.fin)) : '') + cwdQ;
      const r = await fetch(q, { signal });
      const d = await r.json().catch(() => ({}));
      const txt = String(d.texte != null ? d.texte : (d.contenu || d.erreur || '')).slice(0, 8000);
      return { tool: name, verb: 'Lit', target: f || '.', ok: Boolean(r.ok && d.ok !== false), output: txt || '(vide)' };
    }
    if (name === 'list_dir') {
      const dir = String(args.chemin || args.path || '.').trim();
      const r = await fetch('/api/list?chemin=' + encodeURIComponent(dir) + cwdQ, { signal });
      const d = await r.json().catch(() => ({}));
      const list = Array.isArray(d.entrees)
        ? d.entrees.slice(0, 120).map((e) => (e.type === 'd' || e.dossier ? 'd ' : '  ') + e.nom).join('\n')
        : String(d.erreur || '(vide)');
      return { tool: name, verb: 'Liste', target: dir, ok: Boolean(r.ok && d.ok !== false), output: list };
    }
    if (name === 'grep') {
      const motif = String(args.motif || args.pattern || '').trim();
      const dir = String(args.chemin || args.path || '.').trim();
      const r = await fetch('/api/grep', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal,
        body: JSON.stringify({ motif, chemin: dir, cwd: cwd || undefined, sous: args.sous !== false, max_occurrences: 30 }),
      });
      const d = await r.json().catch(() => ({}));
      const occ = Array.isArray(d.occurrences)
        ? d.occurrences.map((o) => o.fichier + ':' + o.n + ': ' + o.ligne).join('\n').slice(0, 6000)
        : String(d.erreur || '(aucune occurrence)');
      return { tool: name, verb: 'Grep', target: motif, ok: Boolean(r.ok && d.ok !== false), output: occ || '(aucune occurrence)' };
    }

    if (mode !== 'full') {
      return { tool: name, verb: 'Refusé', target: name, ok: false, output: 'Outil en écriture/exécution non autorisé pour un sous-agent lecture seule.' };
    }

    if (name === 'write_file') {
      const ch = String(args.chemin || args.path || '').trim();
      const r = await fetch('/api/write', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal,
        body: JSON.stringify({ chemin: ch, contenu: String(args.contenu || ''), confirme: true, ecraser: true, dossier: cwd || undefined }),
      });
      const d = await r.json().catch(() => ({}));
      return { tool: name, verb: 'Écrit', target: ch, ok: Boolean(r.ok && d.ok !== false), output: d.ok !== false ? ('Écrit : ' + (d.chemin || ch)) : String(d.erreur || 'échec') };
    }
    if (name === 'edit_file' || name === 'patch_file') {
      const ch = String(args.chemin || args.path || '').trim();
      const r = await fetch('/api/patch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal,
        body: JSON.stringify({
          chemin: ch,
          recherche: String(args.recherche !== undefined ? args.recherche : (args.target || '')),
          remplacement: String(args.remplacement !== undefined ? args.remplacement : (args.replacement || '')),
          tous: Boolean(args.tous || args.all),
          confirme: true,
          cwd: cwd || undefined,
        }),
      });
      const d = await r.json().catch(() => ({}));
      return { tool: name, verb: 'Modifie', target: ch, ok: Boolean(r.ok && d.ok !== false), output: d.ok !== false ? ('Patch appliqué sur ' + ch) : String(d.erreur || 'échec patch') };
    }
    if (name === 'run_file') {
      const ch = String(args.chemin || args.path || '').trim();
      const r = await fetch('/api/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal,
        body: JSON.stringify({ chemin: ch, test: Boolean(args.test), cwd: cwd || undefined }),
      });
      const d = await r.json().catch(() => ({}));
      const out = [d.stdout, d.stderr, d.erreur].filter(Boolean).join('\n').slice(0, 6000);
      return { tool: name, verb: 'Teste', target: ch, ok: Boolean(r.ok && d.ok !== false), output: out || '(sortie vide)' };
    }
    if (name === 'exec') {
      const cmd = String(args.commande || args.cmd || '').trim();
      const r = await fetch('/api/exec', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal,
        body: JSON.stringify({ commande: cmd, confirme: true, cwd: cwd || undefined, timeout_ms: 60000 }),
      });
      const d = await r.json().catch(() => ({}));
      const out = [d.stdout, d.stderr, d.erreur].filter(Boolean).join('\n').slice(0, 6000);
      return { tool: name, verb: 'Shell', target: cmd.slice(0, 60), ok: Boolean(r.ok && d.ok !== false), output: out || '(sortie vide)' };
    }
    return { tool: name, verb: 'Outil', target: name, ok: false, output: 'Outil non pris en charge par le sous-agent : ' + name };
  }

  /**
   * Boucle multi-tours isolée d'un sous-agent.
   * @param {SubagentItem} item
   * @param {{
   *   modelChosen: string,
   *   effortAuto: string,
   *   ctrl: AbortController,
   *   notify: (force: boolean) => void,
   *   maxTurns: number
   * }} ctx
   */
  async function executerBoucleSousAgent(item, ctx) {
    const toolsMode = toolsModeForRole(item.role);
    for (let turn = 0; turn < ctx.maxTurns; turn++) {
      if (ctx.ctrl.signal.aborted) {
        item.status = 'cancelled';
        return;
      }
      item.turns = turn + 1;
      const r = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: ctx.ctrl.signal,
        body: JSON.stringify({
          stream: true,
          subagent: true,
          subagent_tools: toolsMode,
          model_id: ctx.modelChosen || undefined,
          effort: ctx.effortAuto,
          dossier: activeCwd() || undefined,
          messages: item.history,
        }),
      });
      if (!r.ok || !r.body) {
        item.status = 'error';
        item.output = 'Erreur HTTP ' + r.status;
        return;
      }

      const reader = r.body.getReader();
      const dec = new TextDecoder();
      let buf = '';
      let turnText = '';
      let gotFinal = false;
      /** @type {any[]} */
      let turnToolCalls = [];

      while (true) {
        const step = await reader.read();
        if (step.done) break;
        buf += dec.decode(step.value, { stream: true });
        const lines = buf.split('\n');
        buf = lines.pop() || '';
        for (let i = 0; i < lines.length; i++) {
          const ln = lines[i].trim();
          if (!ln) continue;
          let ev = null;
          try { ev = JSON.parse(ln); } catch { continue; }
          if (!ev || typeof ev !== 'object') continue;
          if (ev.type === 'jeton') {
            if (ev.canal === 'raisonnement' && ev.texte) item.reasoning += String(ev.texte);
            else if (ev.texte) {
              turnText += String(ev.texte);
              item.output = turnText;
            }
          } else if (ev.type === 'delta' && ev.texte) {
            turnText += String(ev.texte);
            item.output = turnText;
          } else if (ev.type === 'final') {
            gotFinal = true;
            if (typeof ev.reponse === 'string' && ev.reponse.trim()) {
              turnText = ev.reponse;
              item.output = turnText;
            }
            if (typeof ev.modele === 'string' && ev.modele) item.model = ev.modele;
            if (typeof ev.model === 'string' && ev.model) item.model = ev.model;
            if (Array.isArray(ev.tool_calls) && ev.tool_calls.length) {
              turnToolCalls = ev.tool_calls;
            }
          } else if (ev.type === 'erreur') {
            item.status = 'error';
            item.output += (item.output ? '\n' : '') + String(ev.erreur || 'Erreur sous-agent');
            return;
          }
        }
        ctx.notify(false);
      }

      // Si des outils ont été appelés et qu'il reste des tours, on les exécute en isolation
      if (turnToolCalls.length && turn < ctx.maxTurns - 1 && !ctx.ctrl.signal.aborted) {
        item.history.push({ role: 'assistant', content: turnText || '', tool_calls: turnToolCalls });
        const toolOutputs = [];
        for (let t = 0; t < turnToolCalls.length; t++) {
          if (ctx.ctrl.signal.aborted) { item.status = 'cancelled'; return; }
          const tc = turnToolCalls[t];
          const fnName = String((tc && tc.function && tc.function.name) || 'tool');
          const stepId = 'st_' + Date.now().toString(36) + '_' + t;
          /** @type {SubagentStep} */
          const stObj = { id: stepId, tool: fnName, verb: fnName, target: '', status: 'running', ms: 0 };
          item.steps.push(stObj);
          ctx.notify(true);
          const tSt = Date.now();
          let resOut = { tool: fnName, verb: fnName, target: '', ok: false, output: '' };
          try {
            resOut = await executerOutilSousAgent(tc, toolsMode, ctx.ctrl.signal);
          } catch (eTool) {
            resOut = { tool: fnName, verb: fnName, target: '', ok: false, output: String(eTool && /** @type {any} */ (eTool).message || eTool) };
          }
          stObj.verb = resOut.verb;
          stObj.target = resOut.target;
          stObj.status = resOut.ok ? 'done' : 'error';
          stObj.ms = Date.now() - tSt;
          ctx.notify(true);
          toolOutputs.push({
            role: 'tool',
            tool_call_id: String((tc && tc.id) || ('sa_tc_' + t)),
            name: fnName,
            content: (resOut.ok ? '[OK] ' : '[ÉCHEC] ') + resOut.output,
          });
        }
        for (let k = 0; k < toolOutputs.length; k++) item.history.push(toolOutputs[k]);
        continue;
      }

      // Fin naturelle du sous-agent
      item.history.push({ role: 'assistant', content: turnText || item.output || '' });
      if (item.status === 'running') {
        item.status = (gotFinal || item.output.trim()) ? 'done' : 'error';
        if (item.status === 'error' && !item.output) item.output = '(réponse vide du sous-agent)';
      }
      return;
    }
    if (item.status === 'running') item.status = 'done';
  }

  /* ==================== SOUS-AGENTS PARALLÈLES (UTILISATEUR + MODÈLES) ==================== */
  /**
   * Lance un sous-agent autonome isolé (sync par défaut, ou async non bloquant).
   * @param {string} role
   * @param {string} promptText
   * @param {{
   *   modelId?: string,
   *   effort?: string,
   *   mode?: 'sync' | 'async',
   *   maxTurns?: number,
   *   fromModel?: boolean,
   *   onUpdate?: (item: SubagentItem) => void,
   *   signal?: AbortSignal,
   * }} [opts]
   * @returns {Promise<SubagentItem | null>}
   */
  async function spawnSubagent(role, promptText, opts) {
    const p = String(promptText || '').trim();
    if (!p) return null;
    const o = opts || {};
    const id = uid();
    const roleClean = String(role || '').trim() || 'assistant';
    const modelChosen = String(o.modelId || '').trim() || activeModelId();
    /** @type {SubagentItem} */
    const item = {
      id,
      role: roleClean,
      label: roleClean.length <= 36 ? roleClean : roleClean.slice(0, 36),
      prompt: p,
      mode: o.mode === 'async' ? 'async' : 'sync',
      status: 'running',
      output: '',
      reasoning: '',
      model: modelChosen || 'auto',
      fromModel: Boolean(o.fromModel),
      started_at: Date.now(),
      duree_ms: 0,
      turns: 0,
      steps: [],
      history: [
        { role: 'system', content: buildSubagentSystem(roleClean) },
        { role: 'user', content: p },
      ],
    };
    subagents.unshift(item);
    if (subagents.length > 24) subagents.pop();
    render();
    emitUpdate(item);
    if (typeof o.onUpdate === 'function') { try { o.onUpdate(item); } catch {} }

    const ctrl = new AbortController();
    abortMap[id] = ctrl;
    if (o.signal) {
      if (o.signal.aborted) ctrl.abort();
      else o.signal.addEventListener('abort', () => ctrl.abort(), { once: true });
    }

    const t0 = Date.now();
    let lastEmit = 0;
    const notify = (force) => {
      const now = Date.now();
      item.duree_ms = now - t0;
      if (!force && now - lastEmit < 60) return;
      lastEmit = now;
      render();
      emitUpdate(item);
      if (typeof o.onUpdate === 'function') { try { o.onUpdate(item); } catch {} }
    };

    const effortAuto = o.effort
      || (/^(research|tester)$/i.test(roleClean) ? 'low' : 'medium');

    const runPromise = (async () => {
      try {
        await executerBoucleSousAgent(item, {
          modelChosen,
          effortAuto,
          ctrl,
          notify,
          maxTurns: Math.max(1, Math.min(10, Number(o.maxTurns) || MAX_SUBAGENT_TURNS)),
        });
      } catch (err) {
        if (ctrl.signal.aborted) item.status = 'cancelled';
        else {
          item.status = 'error';
          item.output = String(err && /** @type {any} */ (err).message ? /** @type {any} */ (err).message : err);
        }
      } finally {
        delete abortMap[id];
        delete promiseMap[id];
        notify(true);
      }
      return item;
    })();

    promiseMap[id] = runPromise;
    return runPromise;
  }

  /**
   * Lance un sous-agent en mode asynchrone non bloquant et retourne immédiatement l'item `running`.
   * @param {string} role
   * @param {string} promptText
   * @param {any} [opts]
   */
  function spawnSubagentAsync(role, promptText, opts) {
    const p = String(promptText || '').trim();
    if (!p) return null;
    const o = Object.assign({}, opts || {}, { mode: 'async' });
    spawnSubagent(role, p, o).catch(() => {});
    return subagents[0] || null;
  }

  /**
   * Consulte ou attend un sous-agent par son id (ou "all").
   * @param {string} id
   * @param {boolean} [wait]
   */
  async function checkSubagent(id, wait) {
    const key = String(id || 'all').trim();
    if (key === 'all' || !key) {
      if (wait) {
        const actifs = Object.values(promiseMap);
        if (actifs.length) await Promise.allSettled(actifs);
      }
      const recents = subagents.filter((x) => x.fromModel).slice(0, 8);
      if (!recents.length) return { ok: true, stdout: 'Aucun sous-agent actif.' };
      return {
        ok: true,
        stdout: recents.map((it) => formatReportForParent(it)).join('\n\n---\n\n'),
      };
    }
    if (wait && promiseMap[key]) {
      try { await promiseMap[key]; } catch {}
    }
    const found = subagents.find((x) => x.id === key);
    if (!found) return { ok: false, stdout: '', stderr: 'Sous-agent introuvable : ' + key };
    return { ok: found.status !== 'error', stdout: formatReportForParent(found) };
  }

  /**
   * Envoie une instruction de suivi directement au sous-agent dans son contexte isolé (depuis l'inspecteur).
   * @param {string} id
   * @param {string} text
   */
  async function sendSubagentFollowUp(id, text) {
    const msg = String(text || '').trim();
    const item = subagents.find((x) => x.id === id);
    if (!item || !msg || item.status === 'running') return null;

    item.history.push({ role: 'user', content: msg });
    item.status = 'running';
    const ctrl = new AbortController();
    abortMap[id] = ctrl;
    const t0 = Date.now();
    const baseDur = item.duree_ms || 0;
    let lastEmit = 0;
    const notify = (force) => {
      const now = Date.now();
      item.duree_ms = baseDur + (now - t0);
      if (!force && now - lastEmit < 60) return;
      lastEmit = now;
      render();
      emitUpdate(item);
    };
    notify(true);

    try {
      await executerBoucleSousAgent(item, {
        modelChosen: item.model && item.model !== 'auto' ? item.model : activeModelId(),
        effortAuto: 'medium',
        ctrl,
        notify,
        maxTurns: MAX_SUBAGENT_TURNS,
      });
    } catch (err) {
      if (ctrl.signal.aborted) item.status = 'cancelled';
      else {
        item.status = 'error';
        item.output = String(err && /** @type {any} */ (err).message || err);
      }
    } finally {
      delete abortMap[id];
      notify(true);
    }
    return item;
  }

  function hasRunningModelSubagents() {
    return subagents.some((x) => x.fromModel && x.status === 'running');
  }

  async function waitForRunningModelSubagents() {
    const ids = subagents.filter((x) => x.fromModel && x.status === 'running').map((x) => x.id);
    if (!ids.length) return [];
    const proms = ids.map((id) => promiseMap[id]).filter(Boolean);
    if (proms.length) await Promise.allSettled(proms);
    return ids.map((id) => subagents.find((x) => x.id === id)).filter(Boolean);
  }

  /** @param {string} id */
  function cancelSubagent(id) {
    if (abortMap[id]) {
      try { abortMap[id].abort(); } catch {}
      delete abortMap[id];
    }
    for (let i = 0; i < subagents.length; i++) {
      if (subagents[i].id === id) {
        subagents[i].status = 'cancelled';
        emitUpdate(subagents[i]);
      }
    }
    render();
  }

  function cancelAllSubagents() {
    let n = 0;
    for (let i = 0; i < subagents.length; i++) {
      if (subagents[i].status === 'running') {
        const id = subagents[i].id;
        if (abortMap[id]) {
          try { abortMap[id].abort(); } catch {}
          delete abortMap[id];
        }
        subagents[i].status = 'cancelled';
        emitUpdate(subagents[i]);
        n++;
      }
    }
    if (n > 0) render();
    return n;
  }

  /* ==================== TÂCHES EN ARRIÈRE-PLAN ==================== */
  /**
   * @param {string} label
   * @param {string} commande
   */
  async function spawnBgTask(label, commande) {
    const cmd = String(commande || '').trim();
    if (!cmd) return null;
    const cwd = activeCwd();
    const w = /** @type {any} */ (window);

    if (w.AthenaTauri && w.AthenaTauri.enabled) {
      try {
        const info = await w.AthenaTauri.bg.spawn(label || cmd.slice(0, 38), cmd, cwd || null);
        upsertBgTask(info);
        return info;
      } catch {}
    }

    const id = uid();
    /** @type {BgTaskItem} */
    const item = {
      id,
      label: String(label || '').trim() || cmd.slice(0, 38),
      commande: cmd,
      status: 'running',
      output: '',
      started_at: Date.now(),
      duree_ms: 0,
    };
    bgTasks.unshift(item);
    if (bgTasks.length > 20) bgTasks.pop();
    render();

    const ctrl = new AbortController();
    abortMap[id] = ctrl;
    const t0 = Date.now();
    try {
      const r = await fetch('/api/exec', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: ctrl.signal,
        body: JSON.stringify({ commande: cmd, confirme: true, cwd: cwd || undefined, timeout_ms: 120000 }),
      });
      const d = await r.json().catch(() => ({}));
      item.output = [d.stdout, d.stderr, d.erreur].filter(Boolean).join('\n') || '(sortie vide)';
      item.status = d.ok ? 'done' : 'error';
    } catch (err) {
      if (ctrl.signal.aborted) item.status = 'cancelled';
      else item.status = 'error', item.output = String(err && /** @type {any} */ (err).message || err);
    } finally {
      item.duree_ms = Date.now() - t0;
      delete abortMap[id];
      render();
    }
    return item;
  }

  /** @param {any} info */
  function upsertBgTask(info) {
    if (!info || !info.id) return;
    const idx = bgTasks.findIndex((x) => x.id === info.id);
    if (idx >= 0) bgTasks[idx] = info;
    else bgTasks.unshift(info);
    if (bgTasks.length > 20) bgTasks.pop();
    render();
  }

  /** @param {string} id */
  async function cancelBgTask(id) {
    const w = /** @type {any} */ (window);
    if (w.AthenaTauri && w.AthenaTauri.enabled) {
      try { await w.AthenaTauri.bg.cancel(id); } catch {}
    }
    if (abortMap[id]) {
      try { abortMap[id].abort(); } catch {}
      delete abortMap[id];
    }
    for (let i = 0; i < bgTasks.length; i++) {
      if (bgTasks[i].id === id) bgTasks[i].status = 'cancelled';
    }
    render();
  }

  /* ==================== MODALE LANCEMENT MANUEL (SIDEBAR) ==================== */
  /** @param {'agent' | 'task'} kind */
  function openSpawnPrompt(kind) {
    const existing = document.getElementById('athena-orch-modal');
    if (existing) existing.remove();

    const overlay = document.createElement('div');
    overlay.id = 'athena-orch-modal';
    overlay.className = 'athena-modal-overlay';

    const card = document.createElement('div');
    card.className = 'athena-modal-card';
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-label', kind === 'agent' ? 'Nouveau sous-agent' : 'Nouvelle tâche en arrière-plan');

    const head = document.createElement('div');
    head.className = 'athena-modal-head';
    const title = document.createElement('span');
    title.className = 'athena-modal-title';
    title.textContent = kind === 'agent' ? 'Lancer un sous-agent' : 'Nouvelle tâche en arrière-plan';
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'rside-ico-btn';
    closeBtn.setAttribute('aria-label', 'Fermer');
    closeBtn.appendChild(svgEl([['path', { d: 'M18 6 6 18' }], ['path', { d: 'm6 6 12 12' }]]));
    closeBtn.addEventListener('click', () => overlay.remove());
    head.append(title, closeBtn);

    const inpLabel = document.createElement('input');
    inpLabel.type = 'text';
    inpLabel.className = 'athena-modal-input';
    inpLabel.placeholder = kind === 'agent' ? 'Rôle (research, reviewer, coder, tester, architect)' : 'Nom de la tâche (ex. Tests unitaires)';

    const ta = document.createElement('textarea');
    ta.className = 'athena-modal-ta';
    ta.rows = 5;
    ta.placeholder = kind === 'agent' ? 'Mission à confier au sous-agent…' : 'Commande shell (ex. npm run verify)';

    const foot = document.createElement('div');
    foot.className = 'athena-modal-foot';
    const runBtn = document.createElement('button');
    runBtn.type = 'button';
    runBtn.className = 'ui-button';
    runBtn.dataset.variant = 'primary';
    runBtn.dataset.size = 'sm';
    runBtn.textContent = 'Lancer';
    runBtn.addEventListener('click', () => {
      const val = ta.value.trim();
      if (!val) return;
      overlay.remove();
      if (kind === 'agent') {
        const it = spawnSubagentAsync(inpLabel.value || 'research', val, { fromModel: false });
        if (it) openSubagentViewer(it.id);
      } else {
        spawnBgTask(inpLabel.value, val);
      }
    });
    foot.appendChild(runBtn);

    card.append(head, inpLabel, ta, foot);
    overlay.appendChild(card);
    overlay.addEventListener('click', (e) => { if (e.target === overlay) overlay.remove(); });
    document.body.appendChild(overlay);
    ta.focus();
  }

  function init() {
    const btnNewAgent = document.getElementById('rside-btn-new-agent');
    if (btnNewAgent) btnNewAgent.addEventListener('click', (e) => { e.stopPropagation(); openSpawnPrompt('agent'); });

    const btnNewTask = document.getElementById('rside-btn-new-task');
    if (btnNewTask) btnNewTask.addEventListener('click', (e) => { e.stopPropagation(); openSpawnPrompt('task'); });

    const btnBack = document.getElementById('rside-sa-back');
    if (btnBack) {
      btnBack.addEventListener('click', () => {
        activeInspectorId = null;
        const rside = document.getElementById('sidebar-droite');
        const menu = document.getElementById('rside-menu');
        if (rside && menu) {
          rside.querySelectorAll('.rside-vue').forEach((v) => { /** @type {HTMLElement} */ (v).hidden = true; });
          menu.hidden = false;
        }
      });
    }

    const btnStop = document.getElementById('rside-sa-stop');
    if (btnStop) {
      btnStop.addEventListener('click', () => {
        if (activeInspectorId) cancelSubagent(activeInspectorId);
      });
    }

    const saForm = document.getElementById('rside-sa-form');
    if (saForm) {
      saForm.addEventListener('submit', (e) => {
        e.preventDefault();
        const inp = /** @type {HTMLInputElement | null} */ (document.getElementById('rside-sa-input'));
        if (!inp || !activeInspectorId) return;
        const txt = inp.value.trim();
        if (!txt) return;
        inp.value = '';
        sendSubagentFollowUp(activeInspectorId, txt).catch(() => {});
      });
    }

    const w = /** @type {any} */ (window);
    if (w.AthenaTauri && w.AthenaTauri.enabled) {
      w.AthenaTauri.bg.onUpdate(upsertBgTask);
      w.AthenaTauri.bg.list().then((/** @type {any} */ list) => {
        if (Array.isArray(list)) { bgTasks = list; render(); }
      }).catch(() => {});
    }

    render();
    const tickTimer = setInterval(() => {
      const rside = document.getElementById('sidebar-droite');
      if (rside && rside.hidden) return;
      const hasRunning = subagents.some((x) => x.status === 'running')
        || bgTasks.some((x) => x.status === 'running');
      if (hasRunning) render();
    }, 1000);
    window.addEventListener('pagehide', () => clearInterval(tickTimer));
  }

  /** @type {any} */ (window).AthenaOrchestrator = {
    spawnSubagent,
    spawnSubagentAsync,
    checkSubagent,
    sendSubagentFollowUp,
    hasRunningModelSubagents,
    waitForRunningModelSubagents,
    formatReportForParent,
    cancelSubagent,
    cancelAllSubagents,
    openSubagentViewer,
    findSubagentByHint,
    openSubagentsPanel,
    spawnBgTask,
    cancelBgTask,
    buildSubagentSystem,
    toolsModeForRole,
    list: () => ({ subagents: subagents.slice(), tasks: bgTasks.slice() }),
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      spawnSubagent,
      spawnSubagentAsync,
      checkSubagent,
      cancelSubagent,
      cancelAllSubagents,
      buildSubagentSystem,
      toolsModeForRole,
      formatReportForParent,
    };
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
