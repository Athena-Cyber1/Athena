/* ============================================================================
 * Athéna — chat-context-hud.js (Contexte effectif, marqueur compact & jauge)
 * Extrait de docs/chat-demo.js pour isoler la logique de compaction UI/contexte.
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
    // Position exacte où l'utilisateur a compacté (atIndex = longueur de la convo au clic)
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

  const api = {
    messagesEffectifsPourContexte,
    placerMarqueurCompact,
    couleurJaugeContexte,
  };

  if (typeof window !== 'undefined') /** @type {any} */ (window).AthenaContextHUD = api;
  if (typeof root !== 'undefined' && root && (typeof window === 'undefined' || root !== window)) /** @type {any} */ (root).AthenaContextHUD = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
