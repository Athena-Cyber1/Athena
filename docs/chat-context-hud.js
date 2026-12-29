/* ============================================================================
 * Athéna — chat-context-hud.js (Contexte effectif, marqueur compact, jauge & HUD)
 * Extrait de docs/chat-demo.js.
 * ============================================================================ */
(function (root) {
  'use strict';

  function messagesEffectifsPourContexte(convo) {
    const msgs = (convo && Array.isArray(convo.messages)) ? convo.messages : [];
    const comp = convo && convo.compaction;
    if (!comp || !comp.summary || typeof comp.cutIndex !== 'number' || comp.cutIndex <= 0 || comp.cutIndex > msgs.length) {
      return msgs;
    }
    return [{ role: 'assistant', content: String(comp.summary), compacted: true }, ...msgs.slice(comp.cutIndex)];
  }

  function placerMarqueurCompact(convo) {
    if (typeof document === 'undefined') return;
    const zone = document.getElementById('msgs');
    if (!zone) return;
    zone.querySelectorAll('.msg-compact-marker').forEach((n) => n.remove());
    const comp = convo && convo.compaction;
    const msgs = (convo && Array.isArray(convo.messages)) ? convo.messages : [];
    if (!comp) return;
    const targetIdx = (typeof comp.atIndex === 'number' && comp.atIndex >= 0 && comp.atIndex <= msgs.length)
      ? comp.atIndex
      : (typeof comp.cutIndex === 'number' ? comp.cutIndex : -1);
    if (targetIdx <= 0) return;
    const el = document.createElement('div');
    el.className = 'msg-compact-marker';
    el.setAttribute('role', 'status');
    el.textContent = 'compact';
    el.style.cssText = 'text-align:center;font-size:11px;letter-spacing:0.06em;text-transform:lowercase;opacity:0.55;margin:10px auto;padding:2px 10px;border-radius:999px;width:fit-content;border:1px solid currentColor;';
    let rowsAfter = 0;
    let prevRole = '';
    for (let i = targetIdx; i < msgs.length; i++) {
      const m = msgs[i];
      if (!m || m._exec) continue;
      const role = m.role === 'user' ? 'user' : 'assistant';
      if (role === 'assistant' && prevRole === 'assistant') continue;
      rowsAfter++;
      prevRole = role;
    }
    const rows = zone.querySelectorAll(':scope > .row');
    if (rowsAfter > 0 && rowsAfter < rows.length) {
      zone.insertBefore(el, rows[rows.length - rowsAfter]);
    } else if (rows.length > 0) {
      zone.appendChild(el);
    }
  }

  function couleurJaugeContexte(pct) {
    if (pct >= 85) return '#ef4444';
    if (pct >= 65) return '#f97316';
    if (pct >= 40) return '#eab308';
    return '#3b82f6';
  }

  function formatK(n) {
    const x = Math.max(0, Math.round(n));
    if (x >= 1000000) {
      const m = x / 1000000;
      return (Math.abs(m - Math.round(m)) < 0.08 ? String(Math.round(m)) : m.toFixed(1).replace('.', ',')) + 'M';
    }
    if (x < 1000) return String(x);
    return (x / 1000).toFixed(x < 10000 ? 1 : 0).replace('.', ',') + 'k';
  }

  function jetonsParRole(convo) {
    const msgs = messagesEffectifsPourContexte(convo);
    const jet = (m) => Math.ceil(String((m && m.content) || '').length / 3.5) + 4;
    let vous = 0;
    let modele = 0;
    let fichiers = 0;
    for (const m of msgs) {
      if (!m) continue;
      if (m.role === 'user') vous += jet(m);
      else modele += jet(m);
      if (Array.isArray(m.attachments)) {
        for (const a of m.attachments) {
          const t = String((a && (a.texte || a.contenu || a.text)) || '');
          fichiers += t ? Math.ceil(t.length / 3.5) + 4 : 24;
        }
      }
    }
    return { vous, modele, fichiers, total: vous + modele + fichiers };
  }

  function calculerDetailContexte(convo, planEtapes) {
    const msgs = messagesEffectifsPourContexte(convo);
    const systemTok = 1200;
    let toolsTok = 750;
    let convoTok = 0;
    for (const m of msgs) {
      if (!m) continue;
      const txt = String(m.content || '');
      const t = Math.ceil(txt.length / 3.5) + 4;
      if (txt.includes('<resultat_commande>') || txt.includes('<resultat_lecture>') || txt.includes('<resultat_navigateur>')) {
        toolsTok += t;
      } else {
        convoTok += t;
      }
    }
    const rBase = jetonsParRole(convo);
    let filesTok = rBase.fichiers || 0;
    const fichiersDetails = [];
    for (const m of msgs) {
      if (!m || !Array.isArray(m.attachments)) continue;
      for (const a of m.attachments) {
        if (!a || !a.name) continue;
        const t = String(a.texte || a.contenu || a.text || '');
        fichiersDetails.push({ nom: a.name, tok: t ? Math.ceil(t.length / 3.5) : 24 });
      }
    }
    if (typeof window !== 'undefined' && window.AthenaSandbox && window.AthenaSandbox.vfs) {
      const allVfs = window.AthenaSandbox.vfs.all();
      for (const [k, v] of Object.entries(allVfs)) {
        const tk = Math.ceil(String(v || '').length / 3.5);
        filesTok += tk;
        fichiersDetails.push({ nom: k, tok: tk });
      }
    }
    const planTxt = Array.isArray(planEtapes) ? planEtapes.join('\n') : '';
    const memTok = planTxt ? Math.ceil(planTxt.length / 3.5) + 40 : 0;
    const totalTok = systemTok + toolsTok + filesTok + convoTok + memTok;
    return { systemTok, toolsTok, filesTok, convoTok, memTok, totalTok, fichiersDetails };
  }

  function majBadgeContexte(deps) {
    const el = document.getElementById('contexte-actif-nom');
    const ring = document.getElementById('contexte-ring-fill');
    const det = calculerDetailContexte(deps.convo, deps.planEtapes);
    const u = det.totalTok;
    const lim = deps.lim || deps.defaultLimit;
    const ratio = lim ? Math.max(0, Math.min(1, u / lim)) : 0;
    const pct = Math.round(ratio * 100);
    if (el) el.textContent = lim ? formatK(u) + '/' + formatK(lim) : formatK(u);
    if (ring) {
      const circ = 56.55;
      const visRatio = u > 0 ? Math.max(0.06, ratio) : 0;
      ring.setAttribute('stroke-dashoffset', (circ * (1 - visRatio)).toFixed(2));
      ring.setAttribute('stroke', couleurJaugeContexte(pct));
    }
    const bouton = document.getElementById('btn-contexte');
    if (bouton) bouton.title = lim
      ? `Contexte : ${u} tokens estimés / ${lim} (${pct} %) — compression auto à 95 %`
      : `Contexte : ${u} tokens estimés (mode auto — limite selon le modèle) — compression auto à 95 %`;
  }

  function fermerHudContexte() {
    const panneau = document.getElementById('hud-contexte');
    const bouton = document.getElementById('btn-contexte');
    if (!panneau || panneau.hidden) return;
    panneau.hidden = true;
    if (bouton) bouton.setAttribute('aria-expanded', 'false');
  }

  function rendreHudContexte(deps) {
    const panneau = document.getElementById('hud-contexte');
    if (!panneau) return;
    panneau.replaceChildren();
    majBadgeContexte(deps);

    const c = deps.convo;
    const msgs = (c && c.messages) || [];
    const lim = deps.lim || deps.defaultLimit;
    const fmtTok = (n) => formatK(n).replace('k', 'K');
    const { systemTok, toolsTok, filesTok, convoTok, memTok, totalTok } = calculerDetailContexte(c, deps.planEtapes);
    const ratio = lim ? Math.max(0, Math.min(1, totalTok / lim)) : 0;
    const pct = Math.min(100, Math.round(ratio * 100));

    const head = document.createElement('div');
    head.className = 'ctx-head';
    const title = document.createElement('span');
    title.className = 'ctx-title';
    title.textContent = 'Fenêtre de contexte';
    head.append(title);
    panneau.appendChild(head);

    const mRow = document.createElement('div');
    mRow.className = 'ctx-metric-row';
    const mMain = document.createElement('div');
    mMain.className = 'ctx-metric-main';
    const totEl = document.createElement('span');
    totEl.className = 'ctx-total';
    totEl.textContent = fmtTok(totalTok);
    const ofEl = document.createElement('span');
    ofEl.className = 'ctx-of';
    ofEl.textContent = 'sur ' + fmtTok(lim) + ' tokens';
    mMain.append(totEl, ofEl);
    const pctEl = document.createElement('span');
    pctEl.className = 'ctx-pct';
    pctEl.dataset.niveau = pct >= 90 ? 'haut' : pct >= 75 ? 'moyen' : 'bas';
    pctEl.textContent = pct + '%';
    mRow.append(mMain, pctEl);
    panneau.appendChild(mRow);

    const CELLS = 216;
    const cats = [
      { id: 'system', val: systemTok },
      { id: 'tools', val: toolsTok },
      { id: 'files', val: filesTok },
      { id: 'conversation', val: convoTok },
      { id: 'memory', val: memTok },
    ];
    const waffle = document.createElement('div');
    waffle.className = 'ctx-waffle';
    waffle.setAttribute('role', 'img');
    waffle.setAttribute('aria-label', pct + '% de la fenêtre de contexte utilisée');
    const filledTotal = Math.min(CELLS, Math.round((totalTok / lim) * CELLS));
    const cellCats = [];
    if (totalTok > 0 && filledTotal > 0) {
      let reste = filledTotal;
      for (const cat of cats) {
        if (!cat.val || reste <= 0) continue;
        let n = Math.max(1, Math.round((cat.val / totalTok) * filledTotal));
        if (n > reste) n = reste;
        for (let k = 0; k < n; k++) cellCats.push(cat.id);
        reste -= n;
      }
      while (cellCats.length < filledTotal) cellCats.push('conversation');
    }
    for (let i = 0; i < CELLS; i++) {
      const cell = document.createElement('span');
      cell.className = 'ctx-cell';
      if (cellCats[i]) cell.dataset.cat = cellCats[i];
      waffle.appendChild(cell);
    }
    panneau.appendChild(waffle);

    if (msgs.length > 4) {
      const dejaCompact = Boolean(c && c.compaction && c.compaction.atIndex === msgs.length);
      const btnC = document.createElement('button');
      btnC.type = 'button';
      btnC.className = 'ctx-compact-btn';
      btnC.append(deps.icoSvg('minimize'), document.createTextNode(dejaCompact ? 'compact' : 'Compacter'));
      btnC.title = 'Conserver les 4 derniers échanges et résumer l’ancien historique';
      btnC.addEventListener('click', async (ev) => {
        ev.stopPropagation();
        if (!c || !Array.isArray(c.messages) || c.messages.length <= 4) return;
        btnC.disabled = true;
        btnC.replaceChildren(deps.icoSvg('loader'), document.createTextNode('Compaction…'));
        try {
          const wmObj = (window.AthenaHarness && typeof window.AthenaHarness.lireMemoireTravail === 'function')
            ? window.AthenaHarness.lireMemoireTravail(c.id) : null;
          const payloadMsgs = messagesEffectifsPourContexte(c)
            .map((m) => ({ role: m.role, content: String(m.content || '') }));
          const rComp = await fetch('/api/compact', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              messages: payloadMsgs.length > 4 ? payloadMsgs : c.messages.map((m) => ({ role: m.role, content: String(m.content || '') })),
              model_id: deps.modelId || '',
              working_memory: wmObj,
              keep_recent: 4,
            }),
          });
          const dComp = await rComp.json().catch(() => null);
          if (rComp.ok && dComp && dComp.ok && Array.isArray(dComp.messages)) {
            const firstSummary = dComp.messages[0] && dComp.messages[0].compacted ? String(dComp.messages[0].content || '') : '';
            const kept = Number(dComp.kept) || 4;
            c.compaction = {
              summary: firstSummary,
              kept,
              cutIndex: Math.max(0, c.messages.length - kept),
              atIndex: c.messages.length,
              reduced: dComp.reduced || 0,
              tokens_before: dComp.tokens_before || 0,
              tokens_after: dComp.tokens_after || 0,
              at: Date.now(),
            };
            c.maj = Date.now();
            try { deps.sauverConversations(); } catch (_) {}
            placerMarqueurCompact(c);
            deps.onUpdated();
            btnC.disabled = false;
            btnC.replaceChildren(deps.icoSvg('minimize'), document.createTextNode('compact'));
            deps.notifier('compact');
          } else {
            deps.notifier((dComp && dComp.erreur) || 'Compaction impossible pour le moment.');
            btnC.disabled = false;
            btnC.replaceChildren(deps.icoSvg('minimize'), document.createTextNode('Compacter'));
          }
        } catch (errComp) {
          deps.notifier('Erreur compaction : ' + String((errComp && errComp.message) || errComp));
          btnC.disabled = false;
          btnC.replaceChildren(deps.icoSvg('minimize'), document.createTextNode('Compacter'));
        }
      });
      head.appendChild(btnC);
    }
  }

  const api = {
    messagesEffectifsPourContexte,
    placerMarqueurCompact,
    couleurJaugeContexte,
    formatK,
    jetonsParRole,
    calculerDetailContexte,
    majBadgeContexte,
    fermerHudContexte,
    rendreHudContexte,
  };

  if (typeof window !== 'undefined') /** @type {any} */ (window).AthenaContextHUD = api;
  if (typeof root !== 'undefined' && root && (typeof window === 'undefined' || root !== window)) /** @type {any} */ (root).AthenaContextHUD = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
