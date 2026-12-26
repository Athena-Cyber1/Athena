// @ts-check
/**
 * Athéna — Terminal Interactif temps réel + Coloration ANSI (docs/pty-terminal.js)
 * Fonctionne de manière fiable et identique en Desktop Rust (Tauri streaming 50 ms)
 * et en Web local (local-agent NDJSON / JSON + gestion automatique jeton & nonce 428).
 * - Suivi persistant du répertoire courant (`cd` / `Set-Location` + synchro dossier actif)
 * - Streaming temps réel ligne par ligne, coloration ANSI, Ctrl+C (/api/kill), Clear, historique ↑/↓.
 */
(function () {
  'use strict';

  /** @type {Record<number, string>} */
  const ANSI_COLORS = {
    30: '#6b7280', 31: '#f87171', 32: '#4ade80', 33: '#facc15',
    34: '#60a5fa', 35: '#c084fc', 36: '#22d3ee', 37: '#e5e7eb',
    90: '#9ca3af', 91: '#fca5a5', 92: '#86efac', 93: '#fde047',
    94: '#93c5fd', 95: '#d8b4fe', 96: '#67e8f9', 97: '#ffffff',
  };

  /**
   * Nettoie les séquences OSC / CSI non-SGR et convertit SGR en spans sûrs.
   * @param {HTMLElement} container
   * @param {string} rawText
   */
  function appendAnsi(container, rawText) {
    const cleaned = String(rawText || '')
      .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
      .replace(/\x1b\[[0-9;?]*[A-LN-Za-ln-z]/g, '')
      .replace(/\r\n/g, '\n')
      .replace(/\r/g, '');

    const re = /\x1b\[([0-9;]*)m/g;
    let last = 0;
    let color = '';
    let bold = false;
    let dim = false;
    let m;

    /** @param {string} txt */
    function pushSeg(txt) {
      if (!txt) return;
      if (!color && !bold && !dim) {
        container.appendChild(document.createTextNode(txt));
        return;
      }
      const sp = document.createElement('span');
      if (color) sp.style.color = color;
      if (bold) sp.style.fontWeight = '600';
      if (dim) sp.style.opacity = '0.72';
      sp.textContent = txt;
      container.appendChild(sp);
    }

    while ((m = re.exec(cleaned)) !== null) {
      if (m.index > last) pushSeg(cleaned.slice(last, m.index));
      const codes = (m[1] || '0').split(';');
      for (let i = 0; i < codes.length; i++) {
        const code = parseInt(codes[i], 10) || 0;
        if (code === 0) { color = ''; bold = false; dim = false; }
        else if (code === 1) bold = true;
        else if (code === 2) dim = true;
        else if (code === 22) { bold = false; dim = false; }
        else if (code === 39) color = '';
        else if (ANSI_COLORS[code]) color = ANSI_COLORS[code];
      }
      last = re.lastIndex;
    }
    if (last < cleaned.length) pushSeg(cleaned.slice(last));
  }

  /** @type {string[]} */
  const history = [];
  let histIdx = -1;
  let currentCwd = '';
  /** @type {AbortController | null} */
  let activeCtrl = null;
  let initialized = false;

  function getActiveDir() {
    if (currentCwd) return currentCwd;
    try {
      const w = /** @type {any} */ (window);
      if (typeof w.athenaDossierActif === 'function') return String(w.athenaDossierActif() || '');
    } catch {}
    return '';
  }

  /** @returns {Record<string, string>} */
  function buildHeaders() {
    /** @type {Record<string, string>} */
    const h = { 'Content-Type': 'application/json' };
    try {
      const w = /** @type {any} */ (window);
      const tok = (typeof w.__athenaAgentToken === 'string' && w.__athenaAgentToken)
        || (typeof localStorage !== 'undefined' && (localStorage.getItem('athena_agent_token') || localStorage.getItem('athena-agent-token')))
        || '';
      if (tok) h['x-athena-token'] = tok;
    } catch {}
    return h;
  }

  /** @param {string} [dir] */
  function updateHeader(dir) {
    const titleEl = document.getElementById('rside-term-title');
    if (!titleEl) return;
    const w = /** @type {any} */ (window);
    const label = (w.AthenaTauri && w.AthenaTauri.enabled) ? 'PowerShell' : 'Shell local';
    const d = dir !== undefined ? dir : getActiveDir();
    titleEl.textContent = d ? (label + ' · ' + d) : label;
  }

  /** @param {HTMLElement | null} outEl */
  function scrollOut(outEl) {
    if (outEl) outEl.scrollTop = outEl.scrollHeight;
  }

  /** @param {HTMLElement} outEl */
  function ensureBanner(outEl) {
    if (outEl.childElementCount > 0) return;
    const banner = document.createElement('div');
    banner.className = 'rside-term-entry rside-term-meta';
    const d = getActiveDir();
    banner.textContent = d
      ? ('Terminal prêt · ' + d)
      : 'Terminal prêt — tapez une commande (ex. dir, node -v, python --version).';
    outEl.appendChild(banner);
  }

  /**
   * Exécute une commande avec streaming temps réel NDJSON et repli JSON + gestion 428 nonce.
   * @param {string} execCmd
   * @param {string} cwdToUse
   * @param {HTMLElement} bodyPre
   * @param {HTMLElement} outEl
   * @param {AbortSignal} signal
   * @returns {Promise<{ ok: boolean, stdout: string, stderr: string, code: number | null }>}
   */
  async function runExecStream(execCmd, cwdToUse, bodyPre, outEl, signal) {
    const headers = buildHeaders();
    /** @param {string | undefined} nonce */
    const post = (nonce) => fetch('/api/exec', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        commande: execCmd,
        confirme: true,
        flux: true,
        cwd: cwdToUse || undefined,
        nonce: nonce || undefined,
      }),
      signal,
    });

    let r = await post(undefined);
    if (r.status === 428) {
      const d428 = await r.json().catch(() => ({}));
      if (d428 && typeof d428.nonce === 'string' && d428.nonce) {
        r = await post(d428.nonce);
      }
    }

    const ct = (r.headers && r.headers.get ? r.headers.get('content-type') : '') || '';
    if (r.ok && ct.includes('ndjson') && r.body && typeof r.body.getReader === 'function') {
      bodyPre.replaceChildren();
      const reader = r.body.getReader();
      const dec = new TextDecoder();
      let buf = '';
      let stdout = '';
      let stderr = '';
      let finalEv = null;
      let hasStreamed = false;

      while (true) {
        const chunk = await reader.read();
        if (chunk.done) break;
        buf += dec.decode(chunk.value, { stream: true });
        let idx;
        while ((idx = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, idx).trim();
          buf = buf.slice(idx + 1);
          if (!line) continue;
          let ev = null;
          try { ev = JSON.parse(line); } catch { continue; }
          if (ev && ev.type === 'sortie') {
            const txt = String(ev.texte || '');
            if (ev.canal === 'stderr') stderr += txt;
            else stdout += txt;
            hasStreamed = true;
            appendAnsi(bodyPre, txt);
            scrollOut(outEl);
          } else if (ev && ev.type === 'fin') {
            finalEv = ev;
          }
        }
      }

      const finStdout = (finalEv && typeof finalEv.stdout === 'string' && finalEv.stdout) ? finalEv.stdout : stdout;
      const finStderr = (finalEv && typeof finalEv.stderr === 'string' && finalEv.stderr) ? finalEv.stderr : stderr;
      if (!hasStreamed) {
        const merged = [finStdout, finStderr].filter(Boolean).join('\n');
        appendAnsi(bodyPre, merged || '(sortie vide)');
      }
      return {
        ok: finalEv ? finalEv.ok !== false : true,
        stdout: finStdout,
        stderr: finStderr,
        code: finalEv && typeof finalEv.code === 'number' ? finalEv.code : 0,
      };
    }

    const d = await r.json().catch(() => ({}));
    bodyPre.replaceChildren();
    const merged = [d.stdout, d.stderr, d.erreur].filter(Boolean).join('\n');
    appendAnsi(bodyPre, merged || (r.ok ? '(sortie vide)' : ('Erreur HTTP ' + r.status)));
    return {
      ok: Boolean(r.ok && d.ok !== false && !d.erreur),
      stdout: String(d.stdout || ''),
      stderr: String(d.stderr || d.erreur || ''),
      code: typeof d.code === 'number' ? d.code : (r.ok ? 0 : r.status),
    };
  }

  function onOpen() {
    const out = document.getElementById('rside-term-out');
    const input = /** @type {HTMLInputElement | null} */ (document.getElementById('rside-term-input'));
    updateHeader();
    if (out) {
      ensureBanner(out);
      scrollOut(out);
    }
    if (input) setTimeout(() => { try { input.focus(); } catch {} }, 30);
  }

  function init() {
    if (initialized) return;
    const termVue = document.getElementById('rside-terminal');
    let form = document.getElementById('rside-term-form');
    const out = document.getElementById('rside-term-out');
    if (!termVue || !form || !out) return;
    initialized = true;

    // Cloner le form garantit un seul écouteur propre (sans doublon legacy)
    const cleanForm = /** @type {HTMLFormElement} */ (form.cloneNode(true));
    if (form.parentNode) form.parentNode.replaceChild(cleanForm, form);
    form = cleanForm;
    const input = /** @type {HTMLInputElement | null} */ (document.getElementById('rside-term-input'));
    if (!input) return;

    const btnClear = document.getElementById('rside-term-clear');
    const btnStop = document.getElementById('rside-term-stop');

    if (btnClear) {
      btnClear.addEventListener('click', () => {
        out.replaceChildren();
        ensureBanner(out);
        input.focus();
      });
    }

    if (btnStop) {
      btnStop.addEventListener('click', () => {
        if (activeCtrl) {
          try { activeCtrl.abort(); } catch {}
          activeCtrl = null;
        }
        fetch('/api/kill', { method: 'POST', headers: buildHeaders() }).catch(() => {});
        const note = document.createElement('div');
        note.className = 'rside-term-entry rside-term-meta';
        note.textContent = '^C (interrompu)';
        out.appendChild(note);
        scrollOut(out);
        input.focus();
      });
    }

    // Clic dans la zone terminal → focus direct sur la ligne de commande (sauf si sélection texte)
    out.addEventListener('click', () => {
      const sel = window.getSelection ? String(window.getSelection()) : '';
      if (!sel) input.focus();
    });

    input.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowUp') {
        if (!history.length) return;
        e.preventDefault();
        histIdx = Math.min(history.length - 1, histIdx + 1);
        input.value = history[history.length - 1 - histIdx] || '';
      } else if (e.key === 'ArrowDown') {
        if (histIdx < 0) return;
        e.preventDefault();
        histIdx -= 1;
        input.value = histIdx >= 0 ? (history[history.length - 1 - histIdx] || '') : '';
      } else if (e.ctrlKey && e.key.toLowerCase() === 'c' && !input.value) {
        e.preventDefault();
        if (btnStop) btnStop.click();
      } else if (e.ctrlKey && e.key.toLowerCase() === 'l') {
        e.preventDefault();
        if (btnClear) btnClear.click();
      }
    });

    window.addEventListener('athena:folder-changed', (ev) => {
      const d = ev && /** @type {any} */ (ev).detail ? String(/** @type {any} */ (ev).detail) : '';
      if (d) {
        currentCwd = d;
        updateHeader(d);
      }
    });

    const observer = new MutationObserver(() => {
      if (!termVue.hidden) onOpen();
    });
    observer.observe(termVue, { attributes: true, attributeFilter: ['hidden'] });

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const raw = input.value;
      const cmd = raw.trim();
      if (!cmd) return;
      input.value = '';
      history.push(raw);
      if (history.length > 100) history.shift();
      histIdx = -1;

      if (/^(clear|cls)$/i.test(cmd)) {
        out.replaceChildren();
        ensureBanner(out);
        return;
      }

      const cwdBefore = getActiveDir();
      const entry = document.createElement('div');
      entry.className = 'rside-term-entry';
      const cmdLine = document.createElement('div');
      cmdLine.className = 'rside-term-cmd';
      cmdLine.textContent = (cwdBefore ? ('PS ' + cwdBefore + '> ') : 'PS> ') + raw;
      const bodyPre = document.createElement('pre');
      bodyPre.className = 'rside-term-body';
      bodyPre.textContent = '…';
      entry.append(cmdLine, bodyPre);
      out.appendChild(entry);
      scrollOut(out);

      const ctrl = new AbortController();
      activeCtrl = ctrl;

      try {
        const cdMatch = cmd.match(/^(?:cd|set-location|sl|chdir)\s+(.+)$/i);
        const execCmd = cdMatch
          ? ('Set-Location ' + cdMatch[1] + '; (Get-Location).Path')
          : cmd;
        const res = await runExecStream(execCmd, cwdBefore, bodyPre, out, ctrl.signal);
        if (cdMatch && res.ok && res.stdout.trim()) {
          const newDir = res.stdout.trim().split(/\r?\n/).pop();
          if (newDir && newDir.trim()) {
            currentCwd = newDir.trim();
            updateHeader(currentCwd);
          }
        }
      } catch (err) {
        if (err && /** @type {any} */ (err).name === 'AbortError') {
          bodyPre.textContent = '(interrompu)';
        } else {
          bodyPre.textContent = 'Erreur terminal : ' + String(err && /** @type {any} */ (err).message || err || 'agent hors ligne');
        }
      } finally {
        if (activeCtrl === ctrl) activeCtrl = null;
        scrollOut(out);
        input.focus();
      }
    });
  }

  /** @type {any} */ (window).AthenaTerminal = { appendAnsi, onOpen, getCwd: getActiveDir };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
