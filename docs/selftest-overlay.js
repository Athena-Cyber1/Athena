/* Athéna Dev Self-Test Overlay — activé uniquement via ?selftest=1 */
(function () {
  'use strict';
  if (typeof window === 'undefined' || !/[?&]selftest=1(?:&|$)/.test(window.location.search)) return;

  const jsErrors = [];
  window.addEventListener('error', (ev) => {
    jsErrors.push(`ERR ${ev.message || 'unknown'}`);
    if (jsErrors.length > 5) jsErrors.shift();
  });
  window.addEventListener('unhandledrejection', (ev) => {
    jsErrors.push(`REJ ${ev.reason ? String(ev.reason).slice(0, 80) : 'unknown'}`);
    if (jsErrors.length > 5) jsErrors.shift();
  });

  function findClipper(el) {
    if (!el || el.hidden) return null;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    let p = el.parentElement;
    while (p && p !== document.body && p !== document.documentElement) {
      const cs = getComputedStyle(p);
      if (/\b(hidden|clip)\b/.test(cs.overflow + ' ' + cs.overflowX + ' ' + cs.overflowY)) {
        const pr = p.getBoundingClientRect();
        if (rect.top < pr.top - 1 || rect.left < pr.left - 1 || rect.bottom > pr.bottom + 1 || rect.right > pr.right + 1) {
          return (p.tagName.toLowerCase() + (p.id ? '#' + p.id : '') +
            (typeof p.className === 'string' && p.className.trim() ? '.' + p.className.trim().split(/\s+/).slice(0, 2).join('.') : '')) +
            ` (overflow: ${cs.overflow})`;
        }
      }
      p = p.parentElement;
    }
    return null;
  }

  function scan() {
    const issues = [];
    document.querySelectorAll('button[id], button[aria-haspopup]').forEach((btn) => {
      if (btn.hidden || btn.offsetParent === null) return;
      const r = btn.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return;
      const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      if (top && top !== btn && !btn.contains(top)) {
        issues.push(`MASQUÉ ${btn.id ? '#' + btn.id : btn.tagName} par ${top.tagName.toLowerCase()}${top.id ? '#' + top.id : ''}`);
      }
    });
    document.querySelectorAll('.hud-modeles, [role="dialog"], [role="menu"]').forEach((pop) => {
      if (pop.hidden || getComputedStyle(pop).display === 'none') return;
      const clip = findClipper(pop);
      if (clip) issues.push(`CLIPPÉ ${pop.id ? '#' + pop.id : pop.className} par ${clip}`);
    });
    const paused = (document.getAnimations ? document.getAnimations({ subtree: true }) : []).filter((a) => a.playState === 'paused');
    if (paused.length) issues.push(`${paused.length} animation(s) en pause`);
    if (jsErrors.length) issues.push(...jsErrors.slice(-3));
    return issues;
  }

  function mount() {
    const box = document.createElement('div');
    box.id = 'athena-selftest-panel';
    box.style.cssText = 'position:fixed;bottom:14px;right:14px;z-index:99999;max-width:360px;padding:10px 12px;border-radius:10px;background:rgba(20,20,22,0.92);color:#f4f4f5;font:12px/1.4 ui-monospace,monospace;box-shadow:0 8px 24px rgba(0,0,0,0.4);border:1px solid rgba(255,255,255,0.12);';
    const title = document.createElement('div');
    title.style.cssText = 'display:flex;justify-content:space-between;align-items:center;font-weight:700;margin-bottom:4px;';
    title.textContent = 'Athéna Self-Test (?selftest=1)';
    const body = document.createElement('div');
    body.style.cssText = 'white-space:pre-wrap;color:#a1a1aa;';
    box.appendChild(title);
    box.appendChild(body);
    document.body.appendChild(box);

    function refresh() {
      const issues = scan();
      if (!issues.length) {
        box.style.borderColor = 'rgba(34,197,94,0.5)';
        body.style.color = '#86efac';
        body.textContent = 'OK — 0 bouton masqué, 0 popover clippé, 0 animation bloquée.';
      } else {
        box.style.borderColor = 'rgba(239,68,68,0.6)';
        body.style.color = '#fca5a5';
        body.textContent = issues.slice(0, 6).join('\n');
      }
    }
    refresh();
    setInterval(refresh, 1500);
    document.addEventListener('click', () => setTimeout(refresh, 220), true);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount);
  else mount();
})();
