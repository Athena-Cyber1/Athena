/* ============================================================================
 * Athéna — Orchestrateur Multi-Agents & Tâches en Arrière-plan (docs/orchestrator.js)
 * Branche réellement les sections « Sous-agents » et « Tâches en arrière-plan »
 * de la sidebar droite : lancement parallèle, suivi live, annulation, inspection.
 * ============================================================================ */
(function () {
  'use strict';

  var subagents = [];
  var bgTasks = [];
  var abortMap = Object.create(null);

  function uid() {
    return 't_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7);
  }

  function activeCwd() {
    try {
      if (typeof window.athenaDossierActif === 'function') return window.athenaDossierActif() || '';
    } catch (_) {}
    return '';
  }

  function svgEl(paths) {
    var ns = 'http://www.w3.org/2000/svg';
    var svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('class', 'ico');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    for (var i = 0; i < paths.length; i++) {
      var el = document.createElementNS(ns, paths[i][0]);
      var attrs = paths[i][1];
      for (var k in attrs) el.setAttribute(k, attrs[k]);
      svg.appendChild(el);
    }
    return svg;
  }

  function openOutputInViewer(title, content, lang) {
    if (typeof window.athenaOuvrirCode === 'function') {
      window.athenaOuvrirCode({ nom: title, chemin: title, contenu: content || '(vide)', langage: lang || 'markdown' });
      return;
    }
    var rside = document.getElementById('sidebar-droite');
    var vueCode = document.getElementById('rside-code');
    var crumb = document.getElementById('rside-code-crumb');
    var body = document.getElementById('rside-code-body');
    if (!rside || !vueCode || !body) return;
    var vues = rside.querySelectorAll('.rside-vue');
    for (var i = 0; i < vues.length; i++) vues[i].hidden = true;
    rside.hidden = false;
    vueCode.hidden = false;
    if (crumb) crumb.textContent = title;
    body.replaceChildren();
    var pre = document.createElement('pre');
    pre.className = 'rside-diff-pre';
    pre.textContent = content || '(en attente de sortie…)';
    body.appendChild(pre);
  }

  function fmtDur(ms) {
    if (!ms || ms < 1000) return (ms || 0) + ' ms';
    return (ms / 1000).toFixed(1) + ' s';
  }

  function renderSection(listEl, countEl, items, kind) {
    if (!listEl || !countEl) return;
    countEl.textContent = String(items.length);
    listEl.replaceChildren();
    if (!items.length) {
      var empty = document.createElement('div');
      empty.className = 'rside-orch-empty';
      empty.textContent = kind === 'agent' ? 'Aucun sous-agent actif' : 'Aucune tâche en cours';
      listEl.appendChild(empty);
      return;
    }

    for (var i = 0; i < items.length; i++) {
      (function (item) {
        var row = document.createElement('div');
        row.className = 'rside-orch-row status-' + item.status;

        var mainBtn = document.createElement('button');
        mainBtn.type = 'button';
        mainBtn.className = 'rside-orch-main';
        var dot = document.createElement('span');
        dot.className = 'rside-orch-dot';
        var info = document.createElement('span');
        info.className = 'rside-orch-info';
        var lbl = document.createElement('span');
        lbl.className = 'rside-orch-label';
        lbl.textContent = item.label;
        var meta = document.createElement('span');
        meta.className = 'rside-orch-meta';
        var elapsed = item.duree_ms || (Date.now() - item.started_at);
        var stLabel = item.status === 'running' ? 'En cours'
          : (item.status === 'done' ? 'Terminé' : (item.status === 'cancelled' ? 'Annulé' : 'Erreur'));
        meta.textContent = stLabel + ' · ' + fmtDur(elapsed);
        info.append(lbl, meta);
        mainBtn.append(dot, info);
        mainBtn.addEventListener('click', function () {
          openOutputInViewer(
            (kind === 'agent' ? 'Sous-agent · ' : 'Tâche · ') + item.label,
            item.output || (item.status === 'running' ? 'Exécution en cours…' : '(sortie vide)'),
            kind === 'agent' ? 'markdown' : 'text'
          );
        });

        row.appendChild(mainBtn);

        if (item.status === 'running') {
          var stopBtn = document.createElement('button');
          stopBtn.type = 'button';
          stopBtn.className = 'rside-ico-btn';
          stopBtn.title = 'Arrêter';
          stopBtn.setAttribute('aria-label', 'Arrêter');
          stopBtn.appendChild(svgEl([['rect', { x: '6', y: '6', width: '12', height: '12', rx: '2' }]]));
          stopBtn.addEventListener('click', function (e) {
            e.stopPropagation();
            if (kind === 'agent') cancelSubagent(item.id);
            else cancelBgTask(item.id);
          });
          row.appendChild(stopBtn);
        } else {
          var delBtn = document.createElement('button');
          delBtn.type = 'button';
          delBtn.className = 'rside-ico-btn';
          delBtn.title = 'Retirer';
          delBtn.setAttribute('aria-label', 'Retirer');
          delBtn.appendChild(svgEl([
            ['path', { d: 'M18 6 6 18' }],
            ['path', { d: 'm6 6 12 12' }],
          ]));
          delBtn.addEventListener('click', function (e) {
            e.stopPropagation();
            if (kind === 'agent') subagents = subagents.filter(function (x) { return x.id !== item.id; });
            else bgTasks = bgTasks.filter(function (x) { return x.id !== item.id; });
            render();
          });
          row.appendChild(delBtn);
        }

        listEl.appendChild(row);
      })(items[i]);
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
  }

  /* ==================== SOUS-AGENTS PARALLÈLES ==================== */
  async function spawnSubagent(role, promptText) {
    var p = String(promptText || '').trim();
    if (!p) return null;
    var id = uid();
    var item = {
      id: id,
      label: String(role || '').trim() || p.slice(0, 38),
      prompt: p,
      status: 'running',
      output: '',
      started_at: Date.now(),
      duree_ms: 0,
    };
    subagents.unshift(item);
    if (subagents.length > 20) subagents.pop();
    render();

    var ctrl = new AbortController();
    abortMap[id] = ctrl;
    var t0 = Date.now();
    try {
      var r = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: ctrl.signal,
        body: JSON.stringify({
          stream: true,
          dossier: activeCwd() || undefined,
          messages: [
            { role: 'system', content: 'Tu es un sous-agent autonome d\'Athéna (' + item.label + '). Réponds de façon complète, structurée et exploitable.' },
            { role: 'user', content: p },
          ],
        }),
      });
      if (!r.ok || !r.body) {
        item.status = 'error';
        item.output = 'Erreur HTTP ' + r.status;
      } else {
        var reader = r.body.getReader();
        var dec = new TextDecoder();
        var buf = '';
        while (true) {
          var step = await reader.read();
          if (step.done) break;
          buf += dec.decode(step.value, { stream: true });
          var lines = buf.split('\n');
          buf = lines.pop() || '';
          for (var i = 0; i < lines.length; i++) {
            var ln = lines[i].trim();
            if (!ln) continue;
            try {
              var ev = JSON.parse(ln);
              if (ev.type === 'delta' && ev.texte) item.output += ev.texte;
              else if (ev.type === 'erreur') { item.status = 'error'; item.output += '\n' + (ev.erreur || ''); }
            } catch (_) {}
          }
          item.duree_ms = Date.now() - t0;
          render();
        }
        if (item.status === 'running') item.status = 'done';
      }
    } catch (err) {
      if (ctrl.signal.aborted) item.status = 'cancelled';
      else { item.status = 'error'; item.output = String(err && err.message ? err.message : err); }
    } finally {
      delete abortMap[id];
      item.duree_ms = Date.now() - t0;
      render();
    }
    return item;
  }

  function cancelSubagent(id) {
    if (abortMap[id]) {
      try { abortMap[id].abort(); } catch (_) {}
      delete abortMap[id];
    }
    for (var i = 0; i < subagents.length; i++) {
      if (subagents[i].id === id) subagents[i].status = 'cancelled';
    }
    render();
  }

  /* ==================== TÂCHES EN ARRIÈRE-PLAN ==================== */
  async function spawnBgTask(label, commande) {
    var cmd = String(commande || '').trim();
    if (!cmd) return null;
    var cwd = activeCwd();

    /* Mode Rust Tauri natif (tokio::spawn + événement temps réel) */
    if (window.AthenaTauri && window.AthenaTauri.enabled) {
      try {
        var info = await window.AthenaTauri.bg.spawn(label || cmd.slice(0, 38), cmd, cwd || null);
        upsertBgTask(info);
        return info;
      } catch (_) {}
    }

    /* Mode Web local-agent */
    var id = uid();
    var item = {
      id: id,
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

    var ctrl = new AbortController();
    abortMap[id] = ctrl;
    var t0 = Date.now();
    try {
      var r = await fetch('/api/exec', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: ctrl.signal,
        body: JSON.stringify({ commande: cmd, confirme: true, cwd: cwd || undefined, timeout_ms: 120000 }),
      });
      var d = await r.json().catch(function () { return {}; });
      item.output = [d.stdout, d.stderr, d.erreur].filter(Boolean).join('\n') || '(sortie vide)';
      item.status = d.ok ? 'done' : 'error';
    } catch (err) {
      if (ctrl.signal.aborted) item.status = 'cancelled';
      else { item.status = 'error'; item.output = String(err && err.message ? err.message : err); }
    } finally {
      delete abortMap[id];
      item.duree_ms = Date.now() - t0;
      render();
    }
    return item;
  }

  function upsertBgTask(info) {
    if (!info || !info.id) return;
    var found = false;
    for (var i = 0; i < bgTasks.length; i++) {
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

  function cancelBgTask(id) {
    if (window.AthenaTauri && window.AthenaTauri.enabled) {
      window.AthenaTauri.bg.cancel(id).catch(function () {});
    }
    if (abortMap[id]) {
      try { abortMap[id].abort(); } catch (_) {}
      delete abortMap[id];
    }
    for (var i = 0; i < bgTasks.length; i++) {
      if (bgTasks[i].id === id) bgTasks[i].status = 'cancelled';
    }
    render();
  }

  function openSpawnPrompt(kind) {
    var existing = document.getElementById('athena-orch-modal');
    if (existing) existing.remove();

    var overlay = document.createElement('div');
    overlay.id = 'athena-orch-modal';
    overlay.className = 'athena-modal-overlay';

    var card = document.createElement('div');
    card.className = 'athena-modal-card athena-modal-sm';

    var head = document.createElement('div');
    head.className = 'athena-modal-head';
    var title = document.createElement('span');
    title.className = 'athena-modal-title';
    title.textContent = kind === 'agent' ? 'Nouveau sous-agent' : 'Nouvelle tâche en arrière-plan';
    var closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'rside-ico-btn';
    closeBtn.setAttribute('aria-label', 'Fermer');
    closeBtn.appendChild(svgEl([['path', { d: 'M18 6 6 18' }], ['path', { d: 'm6 6 12 12' }]]));
    closeBtn.addEventListener('click', function () { overlay.remove(); });
    head.append(title, closeBtn);

    var inpLabel = document.createElement('input');
    inpLabel.type = 'text';
    inpLabel.className = 'athena-modal-input';
    inpLabel.placeholder = kind === 'agent' ? 'Rôle (ex. Auditeur sécurité, Testeur…)' : 'Nom (ex. Build Cargo, Tests unitaires…)';

    var ta = document.createElement('textarea');
    ta.className = 'athena-modal-ta';
    ta.rows = 4;
    ta.placeholder = kind === 'agent' ? 'Mission du sous-agent…' : 'Commande shell à exécuter en arrière-plan…';

    var foot = document.createElement('div');
    foot.className = 'athena-modal-foot';
    var runBtn = document.createElement('button');
    runBtn.type = 'button';
    runBtn.className = 'ui-button athena-modal-save';
    runBtn.dataset.variant = 'primary';
    runBtn.dataset.size = 'sm';
    runBtn.textContent = 'Lancer';
    runBtn.addEventListener('click', function () {
      var val = ta.value.trim();
      if (!val) return;
      overlay.remove();
      if (kind === 'agent') spawnSubagent(inpLabel.value, val);
      else spawnBgTask(inpLabel.value, val);
    });
    foot.appendChild(runBtn);

    card.append(head, inpLabel, ta, foot);
    overlay.appendChild(card);
    overlay.addEventListener('click', function (e) { if (e.target === overlay) overlay.remove(); });
    document.body.appendChild(overlay);
    ta.focus();
  }

  function init() {
    var btnNewAgent = document.getElementById('rside-btn-new-agent');
    if (btnNewAgent) btnNewAgent.addEventListener('click', function (e) { e.stopPropagation(); openSpawnPrompt('agent'); });

    var btnNewTask = document.getElementById('rside-btn-new-task');
    if (btnNewTask) btnNewTask.addEventListener('click', function (e) { e.stopPropagation(); openSpawnPrompt('task'); });

    if (window.AthenaTauri && window.AthenaTauri.enabled) {
      window.AthenaTauri.bg.onUpdate(upsertBgTask);
      window.AthenaTauri.bg.list().then(function (list) {
        if (Array.isArray(list)) { bgTasks = list; render(); }
      }).catch(function () {});
    }

    render();
    var tickTimer = setInterval(function () {
      var rside = document.getElementById('sidebar-droite');
      if (rside && rside.hidden) return;
      var hasRunning = subagents.some(function (x) { return x.status === 'running'; })
        || bgTasks.some(function (x) { return x.status === 'running'; });
      if (hasRunning) render();
    }, 1000);
    window.addEventListener('pagehide', function () {
      clearInterval(tickTimer);
    });
  }

  window.AthenaOrchestrator = {
    spawnSubagent: spawnSubagent,
    cancelSubagent: cancelSubagent,
    spawnBgTask: spawnBgTask,
    cancelBgTask: cancelBgTask,
    list: function () { return { subagents: subagents.slice(), tasks: bgTasks.slice() }; },
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
