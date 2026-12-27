/* =========================================================================
   Athena — Sandbox Navigateur, VFS de session, Patch chirurgical & Auto-Lint
   =========================================================================
   Permet aux modèles d'écrire, patcher, lire, chercher, vérifier la syntaxe
   et EXÉCUTER / TESTER réellement leurs fichiers (JS/TS/HTML/SVG/Python),
   même sans agent local connecté (100 % GitHub Pages).
   ========================================================================= */
(function (root) {
  'use strict';

  const PYODIDE_CDN = 'https://cdn.jsdelivr.net/pyodide/v0.27.5/full/pyodide.js';
  const PYODIDE_INDEX = 'https://cdn.jsdelivr.net/pyodide/v0.27.5/full/';
  const EXEC_TIMEOUT_MS = 10000;
  const MAX_OUT = 16000;

  function normPath(p) {
    return String(p || '')
      .trim()
      .replace(/^["'`]+|["'`]+$/g, '')
      .replace(/\\/g, '/')
      .replace(/^\.\/+/, '')
      .replace(/\/+/g, '/');
  }

  function tronquer(s, max) {
    const str = String(s || '');
    const lim = max || MAX_OUT;
    if (str.length <= lim) return str;
    const demi = Math.floor(lim / 2) - 40;
    return str.slice(0, demi) + '\n… [sortie tronquée : ' + str.length + ' car.] …\n' + str.slice(-demi);
  }

  /* Calcul propre des lignes ajoutées / supprimées (diff LCS léger borné). */
  function compterDiff(ancien, nouveau) {
    const a = ancien == null ? [] : String(ancien).replace(/\r\n/g, '\n').split('\n');
    const b = nouveau == null ? [] : String(nouveau).replace(/\r\n/g, '\n').split('\n');
    if (ancien == null) {
      return { ajouts: b.length && !(b.length === 1 && b[0] === '') ? b.length : 0, suppressions: 0 };
    }
    if (a.length * b.length > 250000) {
      // Estimation rapide pour très gros fichiers (>500 lignes x 500 lignes)
      const mapA = new Map();
      for (const l of a) mapA.set(l, (mapA.get(l) || 0) + 1);
      let commun = 0;
      for (const l of b) {
        const n = mapA.get(l) || 0;
        if (n > 0) { commun++; mapA.set(l, n - 1); }
      }
      return { ajouts: Math.max(0, b.length - commun), suppressions: Math.max(0, a.length - commun) };
    }
    // Trim prefix/suffix identiques pour aller 10× plus vite
    let start = 0;
    while (start < a.length && start < b.length && a[start] === b[start]) start++;
    let endA = a.length - 1;
    let endB = b.length - 1;
    while (endA >= start && endB >= start && a[endA] === b[endB]) { endA--; endB--; }
    const sa = a.slice(start, endA + 1);
    const sb = b.slice(start, endB + 1);
    const m = sa.length;
    const n = sb.length;
    if (m === 0) return { ajouts: n, suppressions: 0 };
    if (n === 0) return { ajouts: 0, suppressions: m };
    let prev = new Uint32Array(n + 1);
    let curr = new Uint32Array(n + 1);
    for (let i = 1; i <= m; i++) {
      for (let j = 1; j <= n; j++) {
        curr[j] = sa[i - 1] === sb[j - 1]
          ? prev[j - 1] + 1
          : (prev[j] >= curr[j - 1] ? prev[j] : curr[j - 1]);
      }
      const tmp = prev; prev = curr; curr = tmp; curr.fill(0);
    }
    const lcs = prev[n];
    return { ajouts: n - lcs, suppressions: m - lcs };
  }

  /* ---------- VFS de session (en mémoire, par onglet) ---------- */
  function creerVFS() {
    const fichiers = new Map();

    function write(chemin, contenu) {
      const p = normPath(chemin);
      if (!p || p.includes('..') || p.startsWith('/')) {
        return { ok: false, erreur: 'Chemin relatif invalide : ' + chemin };
      }
      const prev = fichiers.has(p) ? fichiers.get(p).contenu : null;
      const str = String(contenu == null ? '' : contenu);
      const stats = compterDiff(prev, str);
      const rec = {
        chemin: p,
        contenu: str,
        maj: Date.now(),
        ajouts: stats.ajouts,
        suppressions: stats.suppressions,
        cree: prev === null,
      };
      fichiers.set(p, rec);
      return { ok: true, ...rec };
    }

    function patch(chemin, recherche, remplacement, tous) {
      const p = normPath(chemin);
      if (!fichiers.has(p)) {
        return { ok: false, erreur: 'Fichier introuvable dans la session : ' + p };
      }
      const orig = fichiers.get(p).contenu;
      const needle = String(recherche == null ? '' : recherche);
      const repl = String(remplacement == null ? '' : remplacement);
      if (!needle) {
        return { ok: false, erreur: 'Texte à remplacer (OLD) vide.' };
      }
      const normOrig = orig.replace(/\r\n/g, '\n');
      const normNeedle = needle.replace(/\r\n/g, '\n');
      const first = normOrig.indexOf(normNeedle);
      if (first < 0) {
        let conseil = '';
        if (root && root.AthenaGuardrails && typeof root.AthenaGuardrails.findClosestPatchContext === 'function') {
          conseil = root.AthenaGuardrails.findClosestPatchContext(normOrig, normNeedle, 10);
        }
        return {
          ok: false,
          erreur: 'Bloc OLD introuvable dans ' + p + '. Relis le fichier avant de patcher.'
            + (conseil ? ('\n' + conseil) : ''),
        };
      }
      const second = normOrig.indexOf(normNeedle, first + 1);
      if (!tous && second >= 0) {
        return {
          ok: false,
          erreur: 'Bloc OLD ambigu (plusieurs occurrences dans ' + p + '). Fournis plus de contexte.',
        };
      }
      const normRepl = repl.replace(/\r\n/g, '\n');
      const next = tous
        ? normOrig.split(normNeedle).join(normRepl)
        : normOrig.slice(0, first) + normRepl + normOrig.slice(first + normNeedle.length);
      const stats = compterDiff(normOrig, next);
      fichiers.set(p, {
        chemin: p,
        contenu: next,
        maj: Date.now(),
        ajouts: stats.ajouts,
        suppressions: stats.suppressions,
        cree: false,
      });
      return {
        ok: true,
        chemin: p,
        contenu: next,
        ajouts: stats.ajouts,
        suppressions: stats.suppressions,
        remplacements: tous ? (normOrig.split(normNeedle).length - 1) : 1,
      };
    }

    function read(chemin, debut, fin) {
      const p = normPath(chemin);
      if (!fichiers.has(p)) {
        return { ok: false, erreur: 'Fichier introuvable : ' + p };
      }
      const contenu = fichiers.get(p).contenu;
      const lignes = contenu.replace(/\r\n/g, '\n').split('\n');
      const d = Math.max(1, parseInt(debut, 10) || 1);
      const f = Math.min(lignes.length, parseInt(fin, 10) || lignes.length);
      const tranche = lignes.slice(d - 1, f).map((l, i) => (d + i) + ': ' + l).join('\n');
      return {
        ok: true,
        chemin: p,
        contenu,
        tranche,
        debut: d,
        fin: f,
        totalLignes: lignes.length,
      };
    }

    function list(prefixe) {
      const pref = normPath(prefixe || '');
      const items = [];
      for (const [k, v] of fichiers.entries()) {
        if (!pref || k.startsWith(pref)) {
          items.push({ chemin: k, taille: v.contenu.length, lignes: v.contenu.split('\n').length });
        }
      }
      items.sort((a, b) => a.chemin.localeCompare(b.chemin));
      return { ok: true, items };
    }

    function grep(motif, cheminPrefixe) {
      const m = String(motif || '');
      if (!m) return { ok: false, erreur: 'Motif de recherche vide.' };
      let rx;
      try { rx = new RegExp(m, 'i'); } catch (_) {
        rx = new RegExp(m.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      }
      const pref = normPath(cheminPrefixe || '');
      const occurrences = [];
      for (const [k, v] of fichiers.entries()) {
        if (pref && !k.startsWith(pref)) continue;
        const lignes = v.contenu.replace(/\r\n/g, '\n').split('\n');
        for (let i = 0; i < lignes.length && occurrences.length < 120; i++) {
          if (rx.test(lignes[i])) {
            occurrences.push({ fichier: k, n: i + 1, ligne: lignes[i].trim().slice(0, 260) });
          }
        }
      }
      return { ok: true, motif: m, occurrences };
    }

    function get(chemin) {
      const p = normPath(chemin);
      return fichiers.has(p) ? fichiers.get(p) : null;
    }

    function all() {
      const out = {};
      for (const [k, v] of fichiers.entries()) out[k] = v.contenu;
      return out;
    }

    function clear() { fichiers.clear(); }

    return { write, patch, read, list, grep, get, all, clear };
  }

  /* ---------- Parser de bloc ```athena-patch ----------
     Formats acceptés :
     1) Marqueurs lisibles :
        <<<OLD
        ancien texte
        ===
        nouveau texte
        >>>NEW
     2) Alias git-conflict :
        <<<<<<< SEARCH
        ancien texte
        =======
        nouveau texte
        >>>>>>> REPLACE
     3) JSON : {"chemin":"...", "recherche":"...", "remplacement":"..."}
  */
  function parserBlocPatch(entete, corps) {
    const texte = String(corps || '');
    const h = String(entete || '');
    let chemin = '';
    const mCh = h.match(/(?:chemin|path|file|fichier)\s*=\s*(?:"([^"]+)"|'([^']+)'|(\S+))/i);
    if (mCh) chemin = mCh[1] || mCh[2] || mCh[3] || '';
    else {
      const reste = h.replace(/^athena-patch\s*/i, '').trim();
      if (reste && !reste.includes('=')) chemin = reste.replace(/^["']|["']$/g, '');
    }

    // Format JSON
    const trim = texte.trim();
    if (trim.startsWith('{') && trim.endsWith('}')) {
      try {
        const j = JSON.parse(trim);
        if (j && typeof j.recherche === 'string' && typeof j.remplacement === 'string') {
          return {
            ok: true,
            chemin: normPath(j.chemin || j.path || chemin),
            recherche: j.recherche,
            remplacement: j.remplacement,
            tous: j.tous === true,
          };
        }
      } catch (_) {}
    }

    // Format <<<OLD ... === ... >>>NEW ou <<<<<<< SEARCH ... ======= ... >>>>>>> REPLACE
    const reOldNew = /(?:<<<\s*OLD|<{4,}\s*SEARCH)\r?\n([\s\S]*?)\r?\n(?:={3,})\r?\n([\s\S]*?)\r?\n(?:>>>\s*NEW|>{4,}\s*REPLACE)/i;
    const m = texte.match(reOldNew);
    if (m) {
      return {
        ok: true,
        chemin: normPath(chemin),
        recherche: m[1],
        remplacement: m[2],
        tous: /\btous\s*=\s*true\b/i.test(h),
      };
    }

    return { ok: false, erreur: 'Format athena-patch non reconnu (attendu <<<OLD / === / >>>NEW).' };
  }

  /* ---------- Auto-lint syntaxique instantané après écriture ---------- */
  function verifierSyntaxe(chemin, contenu) {
    const p = normPath(chemin);
    const ext = (p.split('.').pop() || '').toLowerCase();
    const code = String(contenu == null ? '' : contenu);
    const erreurs = [];

    if (ext === 'json') {
      try { JSON.parse(code); } catch (e) {
        erreurs.push('JSON invalide : ' + (e && e.message ? e.message : String(e)));
      }
    } else if (ext === 'js' || ext === 'cjs') {
      try {
        // Ignore les exports/imports ESM simples pour ne pas faux-positiver
        if (!/^\s*(?:import|export)\s/m.test(code)) {
          new Function(code);
        }
      } catch (e) {
        erreurs.push('Erreur syntaxe JS : ' + (e && e.message ? e.message : String(e)));
      }
    } else if (ext === 'css') {
      const sans = code
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/"(?:[^"\\]|\\.)*"/g, '""')
        .replace(/'(?:[^'\\]|\\.)*'/g, "''");
      const ouv = (sans.match(/\{/g) || []).length;
      const fer = (sans.match(/\}/g) || []).length;
      if (ouv !== fer) {
        erreurs.push('CSS : accolades déséquilibrées (' + ouv + ' ouvrantes, ' + fer + ' fermantes).');
      }
    } else if (ext === 'html' || ext === 'htm') {
      const scripts = [...code.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/gi)];
      scripts.forEach((m, idx) => {
        const body = m[1] || '';
        if (!body.trim() || /^\s*(?:import|export)\s/m.test(body)) return;
        try { new Function(body); } catch (e) {
          erreurs.push('Erreur JS dans <script #' + (idx + 1) + '> : ' + (e && e.message ? e.message : String(e)));
        }
      });
    } else if (ext === 'py') {
      // Vérification rapide d'équilibre des délimiteurs hors chaînes/commentaires
      const sans = code
        .replace(/"""[\s\S]*?"""|'''[\s\S]*?'''/g, '""')
        .replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g, '""')
        .replace(/#.*/g, '');
      const stack = [];
      const pairs = { ')': '(', ']': '[', '}': '{' };
      for (let i = 0; i < sans.length; i++) {
        const c = sans[i];
        if (c === '(' || c === '[' || c === '{') stack.push(c);
        else if (pairs[c]) {
          if (stack.pop() !== pairs[c]) {
            erreurs.push('Syntaxe Python : délimiteur "' + c + '" non apparié.');
            break;
          }
        }
      }
      if (!erreurs.length && stack.length) {
        erreurs.push('Syntaxe Python : délimiteur "' + stack[stack.length - 1] + '" non fermé.');
      }
    }

    const feedback = (!erreurs.length)
      ? ''
      : ((root && root.AthenaGuardrails && typeof root.AthenaGuardrails.formatSyntaxFeedback === 'function')
        ? root.AthenaGuardrails.formatSyntaxFeedback(p, code, erreurs)
        : erreurs.join('\n'));
    return { ok: erreurs.length === 0, erreurs, feedback };
  }

  /* ---------- Exécution sandboxée dans le navigateur ---------- */
  function executerJsWorker(code, vfsSnapshot, timeoutMs) {
    return new Promise((resolve) => {
      if (typeof Worker !== 'function' || typeof Blob !== 'function' || typeof URL === 'undefined') {
        resolve({ ok: false, exitCode: 1, stdout: '', stderr: 'Web Worker indisponible dans cet environnement.', duree_ms: 0, moteur: 'sandbox-js' });
        return;
      }
      const t0 = Date.now();
      const harnais = `
        'use strict';
        const __vfs = ${JSON.stringify(vfsSnapshot || {})};
        const __out = [];
        const __err = [];
        function __fmt(args) {
          return Array.from(args).map((a) => {
            if (typeof a === 'string') return a;
            try { return JSON.stringify(a); } catch (_) { return String(a); }
          }).join(' ');
        }
        const console = {
          log: (...a) => __out.push(__fmt(a)),
          info: (...a) => __out.push(__fmt(a)),
          warn: (...a) => __err.push('[warn] ' + __fmt(a)),
          error: (...a) => __err.push('[error] ' + __fmt(a)),
          assert: (cond, ...a) => { if (!cond) throw new Error('Assertion failed: ' + (__fmt(a) || '')); }
        };
        function assert(cond, msg) { if (!cond) throw new Error('AssertionError: ' + (msg || 'condition fausse')); }
        function readFile(name) {
          const k = String(name || '').replace(/\\\\/g, '/').replace(/^\\.\\/+/, '');
          if (!(k in __vfs)) throw new Error('Fichier introuvable dans VFS : ' + k);
          return __vfs[k];
        }
        (async () => {
          try {
            const fn = new Function('console', 'assert', 'readFile', 'VFS', ${JSON.stringify(String(code || ''))});
            const ret = fn(console, assert, readFile, __vfs);
            if (ret && typeof ret.then === 'function') await ret;
            self.postMessage({ ok: true, exitCode: 0, stdout: __out.join('\\n'), stderr: __err.join('\\n') });
          } catch (e) {
            const msg = e && e.stack ? e.stack : String(e);
            __err.push(msg);
            self.postMessage({ ok: false, exitCode: 1, stdout: __out.join('\\n'), stderr: __err.join('\\n') });
          }
        })();
      `;
      let url = '';
      let worker = null;
      let fini = false;
      const terminer = (res) => {
        if (fini) return;
        fini = true;
        clearTimeout(timer);
        if (worker) { try { worker.terminate(); } catch (_) {} }
        if (url) { try { URL.revokeObjectURL(url); } catch (_) {} }
        resolve({
          ok: Boolean(res.ok),
          exitCode: res.exitCode != null ? res.exitCode : (res.ok ? 0 : 1),
          stdout: tronquer(res.stdout || ''),
          stderr: tronquer(res.stderr || ''),
          duree_ms: Date.now() - t0,
          moteur: 'sandbox-js',
        });
      };
      const timer = setTimeout(() => {
        terminer({ ok: false, exitCode: 124, stdout: '', stderr: 'Timeout sandbox JS (' + (timeoutMs || EXEC_TIMEOUT_MS) + ' ms dépassés).' });
      }, timeoutMs || EXEC_TIMEOUT_MS);
      try {
        url = URL.createObjectURL(new Blob([harnais], { type: 'application/javascript' }));
        worker = new Worker(url);
        worker.onmessage = (ev) => terminer(ev.data || { ok: true, exitCode: 0, stdout: '', stderr: '' });
        worker.onerror = (ev) => terminer({ ok: false, exitCode: 1, stdout: '', stderr: (ev && ev.message) || 'Erreur Worker JS' });
      } catch (e) {
        terminer({ ok: false, exitCode: 1, stdout: '', stderr: 'Impossible de démarrer le sandbox JS : ' + (e && e.message ? e.message : String(e)) });
      }
    });
  }

  function executerHtmlIframe(htmlCode, timeoutMs) {
    return new Promise((resolve) => {
      if (typeof document === 'undefined' || !document.body) {
        resolve({ ok: false, exitCode: 1, stdout: '', stderr: 'DOM indisponible pour tester HTML.', duree_ms: 0, moteur: 'sandbox-html' });
        return;
      }
      const t0 = Date.now();
      const token = 'ath_html_' + Math.random().toString(36).slice(2);
      const sonde = `<script>
(function(){
  var logs=[], errs=[];
  function send(k,m){ try{ parent.postMessage({__ath: ${JSON.stringify(token)}, k:k, m:String(m)}, '*'); }catch(_){} }
  var ol=console.log, oe=console.error, ow=console.warn;
  console.log=function(){ var s=[].map.call(arguments,String).join(' '); logs.push(s); send('log',s); if(ol) ol.apply(console,arguments); };
  console.warn=function(){ var s=[].map.call(arguments,String).join(' '); send('warn',s); if(ow) ow.apply(console,arguments); };
  console.error=function(){ var s=[].map.call(arguments,String).join(' '); errs.push(s); send('err',s); if(oe) oe.apply(console,arguments); };
  window.addEventListener('error', function(e){ send('err', (e.message||'Error') + (e.lineno ? ' (L'+e.lineno+')' : '')); });
  window.addEventListener('unhandledrejection', function(e){ send('err', 'UnhandledRejection: ' + (e.reason && e.reason.message ? e.reason.message : e.reason)); });
  window.addEventListener('load', function(){ setTimeout(function(){ send('done', document.body ? document.body.innerText.slice(0, 400) : ''); }, 250); });
})();
<\/script>`;
      const docHtml = /<head[^>]*>/i.test(htmlCode)
        ? htmlCode.replace(/<head[^>]*>/i, (m) => m + sonde)
        : sonde + htmlCode;
      const iframe = document.createElement('iframe');
      iframe.setAttribute('sandbox', 'allow-scripts');
      iframe.style.cssText = 'position:fixed;left:-9999px;top:-9999px;width:800px;height:600px;border:0;visibility:hidden;';
      const out = [];
      const err = [];
      let fini = false;
      const terminer = (domText) => {
        if (fini) return;
        fini = true;
        clearTimeout(timer);
        window.removeEventListener('message', onMsg);
        try { iframe.remove(); } catch (_) {}
        if (domText && !out.length) out.push('[DOM rendu] ' + domText.replace(/\s+/g, ' ').trim());
        resolve({
          ok: err.length === 0,
          exitCode: err.length === 0 ? 0 : 1,
          stdout: tronquer(out.join('\n')),
          stderr: tronquer(err.join('\n')),
          duree_ms: Date.now() - t0,
          moteur: 'sandbox-html',
        });
      };
      const onMsg = (ev) => {
        const d = ev && ev.data;
        if (!d || d.__ath !== token) return;
        if (d.k === 'log') out.push(d.m);
        else if (d.k === 'warn') out.push('[warn] ' + d.m);
        else if (d.k === 'err') err.push(d.m);
        else if (d.k === 'done') terminer(d.m);
      };
      window.addEventListener('message', onMsg);
      const timer = setTimeout(() => terminer(''), Math.min(timeoutMs || 3000, 4000));
      iframe.srcdoc = docHtml;
      document.body.appendChild(iframe);
    });
  }

  let pyodidePromise = null;
  function chargerPyodide() {
    if (pyodidePromise) return pyodidePromise;
    pyodidePromise = new Promise((resolve, reject) => {
      if (typeof window === 'undefined' || typeof document === 'undefined') {
        reject(new Error('Pyodide nécessite un navigateur.'));
        return;
      }
      const lancer = () => {
        if (typeof window.loadPyodide !== 'function') {
          reject(new Error('loadPyodide indisponible.'));
          return;
        }
        window.loadPyodide({ indexURL: PYODIDE_INDEX }).then(resolve, reject);
      };
      if (typeof window.loadPyodide === 'function') { lancer(); return; }
      const sc = document.createElement('script');
      sc.src = PYODIDE_CDN;
      sc.async = true;
      sc.onload = lancer;
      sc.onerror = () => {
        pyodidePromise = null;
        reject(new Error('Impossible de charger Pyodide (hors-ligne ou CDN bloqué).'));
      };
      document.head.appendChild(sc);
    });
    return pyodidePromise;
  }

  async function executerPythonPyodide(chemin, code, vfsSnapshot) {
    const t0 = Date.now();
    try {
      const py = await chargerPyodide();
      // Synchronise le VFS dans /workspace
      try { py.FS.mkdir('/workspace'); } catch (_) {}
      const tous = Object.assign({}, vfsSnapshot || {});
      tous[normPath(chemin) || 'main.py'] = code;
      for (const [rel, txt] of Object.entries(tous)) {
        const parts = normPath(rel).split('/');
        let cur = '/workspace';
        for (let i = 0; i < parts.length - 1; i++) {
          cur += '/' + parts[i];
          try { py.FS.mkdir(cur); } catch (_) {}
        }
        py.FS.writeFile('/workspace/' + normPath(rel), String(txt || ''), { encoding: 'utf8' });
      }
      const cible = '/workspace/' + (normPath(chemin) || 'main.py');
      const wrapper = `
import sys, io, os, traceback
os.chdir('/workspace')
if '/workspace' not in sys.path:
    sys.path.insert(0, '/workspace')
_out, _err = io.StringIO(), io.StringIO()
_old_out, _old_err = sys.stdout, sys.stderr
sys.stdout, sys.stderr = _out, _err
_code = 0
try:
    with open(${JSON.stringify(cible)}, 'r', encoding='utf-8') as _f:
        _src = _f.read()
    _glb = {'__name__': '__main__', '__file__': ${JSON.stringify(cible)}}
    exec(compile(_src, ${JSON.stringify(normPath(chemin) || 'main.py')}, 'exec'), _glb)
except SystemExit as _se:
    _code = int(_se.code) if isinstance(_se.code, int) else (0 if not _se.code else 1)
except Exception:
    _code = 1
    traceback.print_exc(file=_err)
finally:
    sys.stdout, sys.stderr = _old_out, _old_err
(_code, _out.getvalue(), _err.getvalue())
`;
      const res = await py.runPythonAsync(wrapper);
      const arr = res && typeof res.toJs === 'function' ? res.toJs() : [0, '', ''];
      if (res && typeof res.destroy === 'function') res.destroy();
      const exitCode = Number(arr[0] || 0);
      return {
        ok: exitCode === 0,
        exitCode,
        stdout: tronquer(arr[1] || ''),
        stderr: tronquer(arr[2] || ''),
        duree_ms: Date.now() - t0,
        moteur: 'pyodide',
      };
    } catch (e) {
      return {
        ok: false,
        exitCode: 1,
        stdout: '',
        stderr: tronquer(e && e.message ? e.message : String(e)),
        duree_ms: Date.now() - t0,
        moteur: 'pyodide',
      };
    }
  }

  async function executerFichierSandbox(chemin, opts) {
    const o = opts || {};
    const vfs = o.vfs || vfsGlobal;
    const p = normPath(chemin);
    const rec = vfs ? vfs.get(p) : null;
    const code = o.contenu != null ? String(o.contenu) : (rec ? rec.contenu : null);
    if (code == null) {
      return { ok: false, exitCode: 1, stdout: '', stderr: 'Fichier introuvable dans la session : ' + p, duree_ms: 0, moteur: 'sandbox' };
    }
    const ext = (p.split('.').pop() || '').toLowerCase();
    const snap = vfs ? vfs.all() : {};
    if (ext === 'js' || ext === 'mjs' || ext === 'cjs') {
      return executerJsWorker(code, snap, o.timeoutMs);
    }
    if (ext === 'html' || ext === 'htm' || ext === 'svg') {
      return executerHtmlIframe(code, o.timeoutMs);
    }
    if (ext === 'py') {
      return executerPythonPyodide(p, code, snap);
    }
    if (ext === 'json') {
      const lint = verifierSyntaxe(p, code);
      return {
        ok: lint.ok,
        exitCode: lint.ok ? 0 : 1,
        stdout: lint.ok ? 'JSON valide (' + code.length + ' car.)' : '',
        stderr: lint.erreurs.join('\n'),
        duree_ms: 1,
        moteur: 'sandbox-lint',
      };
    }
    return {
      ok: false,
      exitCode: 1,
      stdout: '',
      stderr: 'Exécution navigateur non prise en charge pour .' + ext + ' — connecte l’agent local (127.0.0.1:3020) pour exécuter ce langage.',
      duree_ms: 0,
      moteur: 'sandbox',
    };
  }

  const vfsGlobal = creerVFS();

  const api = {
    vfs: vfsGlobal,
    creerVFS,
    normPath,
    compterDiff,
    parserBlocPatch,
    verifierSyntaxe,
    executerFichierSandbox,
    estExecutableNavigateur: (chemin) => /\.(js|mjs|cjs|html?|svg|py|json)$/i.test(String(chemin || '')),
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.AthenaSandbox = api;
})(typeof window !== 'undefined' ? window : globalThis);
