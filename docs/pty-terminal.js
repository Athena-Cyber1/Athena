/* ============================================================================
 * Athéna — Terminal Interactif PTY + Coloration ANSI (docs/pty-terminal.js)
 * - Mode Desktop Rust (Tauri) : vrai ConPTY/PTY via `portable-pty` (état cd,
 *   env, flux temps réel, Ctrl+C, redimensionnement).
 * - Mode Web local : suivi cwd persistant, historique ↑/↓, coloration ANSI,
 *   Ctrl+C (/api/kill) et bouton Clear.
 * ============================================================================ */
(function () {
  'use strict';

  var ANSI_COLORS = {
    30: '#6b7280', 31: '#f87171', 32: '#4ade80', 33: '#facc15',
    34: '#60a5fa', 35: '#c084fc', 36: '#22d3ee', 37: '#e5e7eb',
    90: '#9ca3af', 91: '#fca5a5', 92: '#86efac', 93: '#fde047',
    94: '#93c5fd', 95: '#d8b4fe', 96: '#67e8f9', 97: '#ffffff',
  };

  /* Nettoie les séquences OSC / CSI non-SGR et convertit SGR en spans sûrs. */
  function appendAnsi(container, rawText) {
    var cleaned = String(rawText || '')
      .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '') // OSC title/cwd
      .replace(/\x1b\[[0-9;?]*[A-LN-Za-ln-z]/g, '')       // cursor moves (non-m)
      .replace(/\r\n/g, '\n')
      .replace(/\r/g, '');

    var re = /\x1b\[([0-9;]*)m/g;
    var last = 0;
    var color = '';
    var bold = false;
    var dim = false;
    var m;

    function pushSeg(txt) {
      if (!txt) return;
      if (!color && !bold && !dim) {
        container.appendChild(document.createTextNode(txt));
        return;
      }
      var sp = document.createElement('span');
      if (color) sp.style.color = color;
      if (bold) sp.style.fontWeight = '600';
      if (dim) sp.style.opacity = '0.72';
      sp.textContent = txt;
      container.appendChild(sp);
    }

    while ((m = re.exec(cleaned)) !== null) {
      if (m.index > last) pushSeg(cleaned.slice(last, m.index));
      var codes = (m[1] || '0').split(';');
      for (var i = 0; i < codes.length; i++) {
        var code = parseInt(codes[i], 10) || 0;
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

  var ptyId = null;
  var ptyUnsubData = null;
  var ptyUnsubExit = null;
  var history = [];
  var histIdx = -1;
  var currentCwd = '';

  function getActiveDir() {
    if (currentCwd) return currentCwd;
    try {
      if (typeof window.athenaDossierActif === 'function') return window.athenaDossierActif() || '';
    } catch (_) {}
    return '';
  }

  function updatePromptTitle(shellName, dir) {
    var titleEl = document.getElementById('rside-term-title');
    if (!titleEl) return;
    var mode = (window.AthenaTauri && window.AthenaTauri.enabled) ? 'PTY Rust' : 'PowerShell';
    titleEl.textContent = mode + (dir ? (' · ' + dir) : (shellName ? (' · ' + shellName) : ''));
  }

  function scrollOut(outEl) {
    if (outEl) outEl.scrollTop = outEl.scrollHeight;
  }

  async function ensureNativePty(outEl) {
    if (!(window.AthenaTauri && window.AthenaTauri.enabled)) return false;
    if (ptyId) return true;
    try {
      var res = await window.AthenaTauri.pty.spawn(getActiveDir(), 100, 28);
      if (!res || !res.ok) return false;
      ptyId = res.id;
      currentCwd = res.cwd || currentCwd;
      updatePromptTitle(res.shell, currentCwd);
      if (ptyUnsubData) ptyUnsubData();
      if (ptyUnsubExit) ptyUnsubExit();
      ptyUnsubData = await window.AthenaTauri.pty.onData(function (payload) {
        if (!payload || payload.id !== ptyId) return;
        var streamNode = outEl.querySelector('.rside-term-pty-stream');
        if (!streamNode) {
          streamNode = document.createElement('pre');
          streamNode.className = 'rside-term-pty-stream';
          outEl.appendChild(streamNode);
        }
        appendAnsi(streamNode, payload.data);
        if (streamNode.childNodes.length > 1500) {
          while (streamNode.childNodes.length > 1000) streamNode.removeChild(streamNode.firstChild);
        }
        scrollOut(outEl);
      });
      ptyUnsubExit = await window.AthenaTauri.pty.onExit(function (payload) {
        if (!payload || payload.id !== ptyId) return;
        ptyId = null;
        var line = document.createElement('div');
        line.className = 'rside-term-meta';
        line.textContent = '[Session PTY terminée — tapez une commande pour relancer]';
        outEl.appendChild(line);
        scrollOut(outEl);
      });
      return true;
    } catch (_) {
      return false;
    }
  }

  function init() {
    var termVue = document.getElementById('rside-terminal');
    var form = document.getElementById('rside-term-form');
    var input = document.getElementById('rside-term-input');
    var out = document.getElementById('rside-term-out');
    if (!termVue || !form || !input || !out) return;

    /* Cloner le form pour remplacer proprement l'ancien submit basique de chat-demo.js */
    var newForm = form.cloneNode(true);
    form.parentNode.replaceChild(newForm, form);
    form = newForm;
    input = document.getElementById('rside-term-input');

    /* Boutons Clear et Interrupt (Ctrl+C) dans l'en-tête du terminal */
    var btnClear = document.getElementById('rside-term-clear');
    var btnStop = document.getElementById('rside-term-stop');
    if (btnClear) {
      btnClear.addEventListener('click', function () {
        out.replaceChildren();
      });
    }
    if (btnStop) {
      btnStop.addEventListener('click', async function () {
        if (ptyId && window.AthenaTauri && window.AthenaTauri.enabled) {
          await window.AthenaTauri.pty.write(ptyId, '\x03');
        } else {
          fetch('/api/kill', { method: 'POST' }).catch(function () {});
        }
      });
    }

    /* Historique flèches ↑ / ↓ et raccourci Ctrl+C */
    input.addEventListener('keydown', function (e) {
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
      }
    });

    /* Quand on ouvre l'onglet Terminal, démarrer le PTY natif si on est sous Rust */
    var observer = new MutationObserver(function () {
      if (!termVue.hidden) {
        updatePromptTitle('', getActiveDir());
        if (window.AthenaTauri && window.AthenaTauri.enabled) {
          ensureNativePty(out);
        }
        setTimeout(function () { try { input.focus(); } catch (_) {} }, 40);
      }
    });
    observer.observe(termVue, { attributes: true, attributeFilter: ['hidden'] });

    form.addEventListener('submit', async function (e) {
      e.preventDefault();
      var cmd = input.value;
      if (!cmd.trim()) return;
      input.value = '';
      history.push(cmd);
      if (history.length > 100) history.shift();
      histIdx = -1;

      if (cmd.trim() === 'clear' || cmd.trim() === 'cls') {
        out.replaceChildren();
        return;
      }

      /* Mode 1 : vrai PTY Rust (portable-pty) */
      if (window.AthenaTauri && window.AthenaTauri.enabled) {
        var ready = await ensureNativePty(out);
        if (ready && ptyId) {
          await window.AthenaTauri.pty.write(ptyId, cmd + '\r\n');
          return;
        }
      }

      /* Mode 2 : Web local-agent (avec suivi cwd + coloration ANSI) */
      var entry = document.createElement('div');
      entry.className = 'rside-term-entry';
      var cmdLine = document.createElement('div');
      cmdLine.className = 'rside-term-cmd';
      cmdLine.textContent = (getActiveDir() ? ('PS ' + getActiveDir() + '> ') : 'PS> ') + cmd;
      var bodyPre = document.createElement('pre');
      bodyPre.className = 'rside-term-body';
      bodyPre.textContent = 'Exécution…';
      entry.append(cmdLine, bodyPre);
      out.appendChild(entry);
      scrollOut(out);

      try {
        var cwdToUse = getActiveDir();
        /* Suivi persistant de `cd <dir>` en mode Web */
        var cdMatch = cmd.trim().match(/^cd\s+(.+)$/i);
        var execCmd = cdMatch
          ? ('Set-Location ' + cdMatch[1] + '; (Get-Location).Path')
          : cmd;
        var r = await fetch('/api/exec', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ commande: execCmd, confirme: true, cwd: cwdToUse || undefined }),
        });
        var d = await r.json().catch(function () { return {}; });
        bodyPre.replaceChildren();
        var merged = [d.stdout, d.stderr, d.erreur].filter(Boolean).join('\n');
        if (cdMatch && d.ok && d.stdout && d.stdout.trim()) {
          currentCwd = d.stdout.trim().split(/\r?\n/).pop().trim();
          updatePromptTitle('', currentCwd);
        }
        appendAnsi(bodyPre, merged || '(sortie vide)');
      } catch (_) {
        bodyPre.textContent = 'Agent local non connecté (127.0.0.1:3020).';
      }
      scrollOut(out);
    });
  }

  window.AthenaTerminal = { appendAnsi: appendAnsi };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
