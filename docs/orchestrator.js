// @ts-check
/**
 * Athéna — Orchestrateur Multi-Agents & Tâches en Arrière-plan (docs/orchestrator.js)
 * - Permet aux modèles (`spawn_subagent` / ```athena-subagent) ET à l'utilisateur (sidebar droite)
 *   de lancer des sous-agents spécialisés en parallèle dans un contexte isolé.
 * - Parse correctement le protocole NDJSON d'Athéna (`jeton` / `final` / `delta` / `erreur`).
 * - Synchronise en temps réel la sidebar droite (#rside-agents-list) et les cartes inline du chat.
 */
(function () {
  'use strict';

  /**
   * @typedef {Object} SubagentItem
   * @property {string} id
   * @property {string} role
   * @property {string} label
   * @property {string} prompt
   * @property {'running' | 'done' | 'error' | 'cancelled'} status
   * @property {string} output
   * @property {string} reasoning
   * @property {string} model
   * @property {boolean} fromModel
   * @property {number} started_at
   * @property {number} duree_ms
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
    research: 'Tu es un sous-agent de recherche et d\'analyse d\'Athéna. Synthétise les faits essentiels, les chemins précis et les réponses vérifiées de façon concise et structurée.',
    coder: 'Tu es un sous-agent développeur senior d\'Athéna. Produis du code propre, complet, directement exploitable, sans bavardage ni placeholder.',
    reviewer: 'Tu es un sous-agent relecteur de code d\'Athéna. Liste uniquement les bugs concrets, régressions, cas limites et corrections précises par ordre de gravité.',
    tester: 'Tu es un sous-agent QA/tests d\'Athéna. Concevois des cas de test ciblés couvrant les cas nominaux et les cas limites critiques.',
    architect: 'Tu es un sous-agent architecte logiciel d\'Athéna. Propose une architecture claire, minimaliste, découplée et directement actionnable.',
  };

  /** @type {SubagentItem[]} */
  let subagents = [];
  /** @type {BgTaskItem[]} */
  let bgTasks = [];
  /** @type {Record<string, AbortController>} */
  const abortMap = Object.create(null);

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

  /**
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

  /** @param {string} id */
  function openSubagentViewer(id) {
    const item = subagents.find((x) => x.id === id);
    if (!item) return false;
    const header = 'Sous-agent · ' + item.label;
    const body = item.output
      || (item.status === 'running' ? 'Exécution en cours…' : '(aucune sortie)');
    openOutputInViewer(header, body, 'markdown');
    return true;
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
      meta.textContent = stLabel + ' · ' + fmtDur(elapsed) + (item.fromModel ? ' · auto' : '');
      info.append(lbl, meta);
      mainBtn.append(dot, info);
      mainBtn.addEventListener('click', () => {
        openOutputInViewer(
          (kind === 'agent' ? 'Sous-agent · ' : 'Tâche · ') + item.label,
          item.output || (item.status === 'running' ? 'Exécution en cours…' : '(sortie vide)'),
          kind === 'agent' ? 'markdown' : 'text'
        );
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
          if (kind === 'agent') subagents = subagents.filter((x) => x.id !== item.id);
          else bgTasks = bgTasks.filter((x) => x.id !== item.id);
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
    return base
      + ' Travaille dans un contexte isolé et rends un rapport direct, structuré et immédiatement exploitable par l\'agent parent (sans méta-commentaires superflus).';
  }

  /* ==================== SOUS-AGENTS PARALLÈLES (UTILISATEUR + MODÈLES) ==================== */
  /**
   * Lance un sous-agent isolé via `/api/chat` en streaming NDJSON.
   * @param {string} role
   * @param {string} promptText
   * @param {{
   *   modelId?: string,
   *   effort?: string,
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
      status: 'running',
      output: '',
      reasoning: '',
      model: modelChosen || 'auto',
      fromModel: Boolean(o.fromModel),
      started_at: Date.now(),
      duree_ms: 0,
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
    try {
      const r = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: ctrl.signal,
        body: JSON.stringify({
          stream: true,
          subagent: true,
          model_id: modelChosen || undefined,
          effort: effortAuto,
          dossier: activeCwd() || undefined,
          messages: [
            { role: 'system', content: buildSubagentSystem(roleClean) },
            { role: 'user', content: p },
          ],
        }),
      });
      if (!r.ok || !r.body) {
        item.status = 'error';
        item.output = 'Erreur HTTP ' + r.status;
      } else {
        const reader = r.body.getReader();
        const dec = new TextDecoder();
        let buf = '';
        let gotFinal = false;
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
              else if (ev.texte) item.output += String(ev.texte);
            } else if (ev.type === 'delta' && ev.texte) {
              item.output += String(ev.texte);
            } else if (ev.type === 'final') {
              gotFinal = true;
              if (typeof ev.reponse === 'string' && ev.reponse.trim()) item.output = ev.reponse;
              if (typeof ev.modele === 'string' && ev.modele) item.model = ev.modele;
            } else if (ev.type === 'erreur') {
              item.status = 'error';
              item.output += (item.output ? '\n' : '') + String(ev.erreur || 'Erreur sous-agent');
            }
          }
          notify(false);
        }
        if (item.status === 'running') {
          item.status = (gotFinal || item.output.trim()) ? 'done' : 'error';
          if (item.status === 'error' && !item.output) item.output = '(réponse vide du sous-agent)';
        }
      }
    } catch (err) {
      if (ctrl.signal.aborted) item.status = 'cancelled';
      else {
        item.status = 'error';
        item.output = String(err && /** @type {any} */ (err).message ? /** @type {any} */ (err).message : err);
      }
    } finally {
      delete abortMap[id];
      notify(true);
    }
    return item;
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
      delete abortMap[id];
      item.duree_ms = Date.now() - t0;
      render();
    }
    return item;
  }

  /** @param {BgTaskItem} info */
  function upsertBgTask(info) {
    if (!info || !info.id) return;
    let found = false;
    for (let i = 0; i < bgTasks.length; i++) {
      if (bgTasks[i].id === info.id) {
        bgTasks[i] = info;
        found = true;
        break;
      }
    }
    if (!found) bgTasks.unshift(info);
    if (bgTasks.length > 25) bgTasks.pop();
    render();
  }

  /** @param {string} id */
  function cancelBgTask(id) {
    const w = /** @type {any} */ (window);
    if (w.AthenaTauri && w.AthenaTauri.enabled) {
      w.AthenaTauri.bg.cancel(id).catch(() => {});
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

  /** @param {'agent' | 'task'} kind */
  function openSpawnPrompt(kind) {
    const existing = document.getElementById('athena-orch-modal');
    if (existing) existing.remove();

    const overlay = document.createElement('div');
    overlay.id = 'athena-orch-modal';
    overlay.className = 'athena-modal-overlay';

    const card = document.createElement('div');
    card.className = 'athena-modal-card athena-modal-sm';

    const head = document.createElement('div');
    head.className = 'athena-modal-head';
    const title = document.createElement('span');
    title.className = 'athena-modal-title';
    title.textContent = kind === 'agent' ? 'Nouveau sous-agent' : 'Nouvelle tâche en arrière-plan';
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
    inpLabel.placeholder = kind === 'agent' ? 'Rôle (research, coder, reviewer, tester…)' : 'Nom (ex. Build Cargo, Tests unitaires…)';

    const ta = document.createElement('textarea');
    ta.className = 'athena-modal-ta';
    ta.rows = 4;
    ta.placeholder = kind === 'agent' ? 'Mission du sous-agent…' : 'Commande shell à exécuter en arrière-plan…';

    const foot = document.createElement('div');
    foot.className = 'athena-modal-foot';
    const runBtn = document.createElement('button');
    runBtn.type = 'button';
    runBtn.className = 'ui-button athena-modal-save';
    runBtn.dataset.variant = 'primary';
    runBtn.dataset.size = 'sm';
    runBtn.textContent = 'Lancer';
    runBtn.addEventListener('click', () => {
      const val = ta.value.trim();
      if (!val) return;
      overlay.remove();
      if (kind === 'agent') spawnSubagent(inpLabel.value, val);
      else spawnBgTask(inpLabel.value, val);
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
    cancelSubagent,
    cancelAllSubagents,
    openSubagentViewer,
    spawnBgTask,
    cancelBgTask,
    buildSubagentSystem,
    list: () => ({ subagents: subagents.slice(), tasks: bgTasks.slice() }),
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { spawnSubagent, cancelSubagent, cancelAllSubagents, buildSubagentSystem };
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
