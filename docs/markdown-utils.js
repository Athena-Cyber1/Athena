// @ts-check
/* ============================================================================
 * Athéna — Utilitaires Markdown & Coloration Syntaxique (docs/markdown-utils.js)
 * Extrait de docs/chat-demo.js : échappement XSS, décodage entités, inline MD
 * et coloration highlight.js bornée.
 * ============================================================================ */
(function (root) {
  'use strict';

  const COLORATION_MAX_CHAT = 20000;

  /** @type {Record<string, string>} */
  const ENTITES_MD = {
    '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&nbsp;': ' ',
    '&#39;': "'", '&#x27;': "'", '&mdash;': '—', '&ndash;': '–', '&hellip;': '…',
    '&copy;': '©', '&reg;': '®', '&rsquo;': '\u2019', '&lsquo;': '\u2018',
    '&ldquo;': '\u201C', '&rdquo;': '\u201D', '&trade;': '\u2122',
  };

  /** @type {Record<string, string>} */
  const LANGAGES_BLOC = {
    js: 'javascript', jsx: 'javascript', mjs: 'javascript', cjs: 'javascript',
    ts: 'typescript', node: 'javascript', py: 'python', pyw: 'python',
    sh: 'bash', zsh: 'bash', shell: 'bash', console: 'bash', terminal: 'bash',
    ps1: 'powershell', pwsh: 'powershell', ps: 'powershell',
    yml: 'yaml', html: 'xml', htm: 'xml', xhtml: 'xml', svg: 'xml',
    vue: 'xml', svelte: 'xml', jsonc: 'json',
    md: 'markdown', markdown: 'markdown', txt: 'plaintext', text: 'plaintext',
    toml: 'ini', ini: 'ini', cfg: 'ini', env: 'ini', conf: 'ini',
    patch: 'diff', h: 'c', cpp: 'cpp', 'c++': 'cpp', cs: 'csharp', 'c#': 'csharp',
    rs: 'rust', kt: 'kotlin', rb: 'ruby', php: 'php', go: 'go', swift: 'swift',
    r: 'r', lua: 'lua', pl: 'perl', scss: 'scss', less: 'less',
  };

  const LANGAGES_SANS_COLORATION = [
    'athena-exec', 'athena-file', 'athena-write', 'athena-edit', 'athena-patch', 'athena-run',
    'athena-browser', 'athena-read', 'athena-grep', 'athena-list', 'athena-subagent', 'athena-plan', '',
  ];

  /** @param {any} s */
  function echapperHtml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  /** @param {any} s */
  function decoderEntites(s) {
    return String(s == null ? '' : s).replace(
      /&(?:amp|lt|gt|quot|nbsp|mdash|ndash|hellip|copy|reg|rsquo|lsquo|ldquo|rdquo|trade);|&#(?:39|x27);/gi,
      (m) => {
        const cle = m.toLowerCase();
        if (cle === '&#39;' || cle === '&#x27;') return "'";
        return Object.prototype.hasOwnProperty.call(ENTITES_MD, cle) ? ENTITES_MD[cle] : m;
      }
    );
  }

  /**
   * @param {string} texte
   * @param {(nom: string) => string} [icoSvgTexte]
   */
  function markdownInline(texte, icoSvgTexte) {
    const s = echapperHtml(decoderEntites(texte));
    /** @type {string[]} */
    const codes = [];
    const marque = s.replace(/(`+)([^`]+?)\1/g, (_m, _b, contenu) => {
      codes.push('<code>' + contenu + '</code>');
      return '\x00CODE' + (codes.length - 1) + '\x00';
    });

    let t = marque;
    const checkSvg = typeof icoSvgTexte === 'function' ? icoSvgTexte('check') : '✓';
    t = t.replace(/^\s*\[([ xX])\]\s+/, (_m, coche) =>
      /[xX]/.test(coche)
        ? '<span class="md-check faite" role="img" aria-label="fait">' + checkSvg + '</span>'
        : '<span class="md-check" role="img" aria-label="à faire"></span>');

    t = t.replace(/\[([^\]]+)\]\(([^()]*)\)/g, (m, texte2, cible) => {
      const brut = cible.trim().replace(/^<([\s\S]*)>$/, '$1').trim();
      const dm = /^\s*(https?:\/\/[^\s)<]+)(?:\s+.*)?$/.exec(brut);
      if (!dm) return m;
      return '<a href="' + dm[1] + '" target="_blank" rel="noopener noreferrer">' + texte2 + '</a>';
    });

    t = t.split(/(<a\s[^>]*>[\s\S]*?<\/a>)/gi).map((frag) => {
      if (/^<a\s/i.test(frag)) return frag;
      return frag.replace(/(^|[\s(])((?:https?:\/\/)[^\s<)]+)/g, (_m, avant, url) =>
        avant + '<a href="' + url + '" target="_blank" rel="noopener noreferrer">' + url + '</a>');
    }).join('');

    t = t.replace(/\*\*([^\n]+?)\*\*(?!\*)/g, '<strong>$1</strong>');
    t = t.replace(/(^|[^*\w])\*([^\n]+?)\*(?![\w*])/g, '$1<em>$2</em>');
    t = t.replace(/~~([^~\n]+)~~/g, '<del>$1</del>');
    t = t.replace(/\x00CODE(\d+)\x00/g, (_m, i) => codes[Number(i)]);
    return t;
  }

  /**
   * @param {string} langage
   * @param {string} code
   * @returns {string | null}
   */
  function colorerCodeBloc(langage, code) {
    const src = String(code == null ? '' : code);
    const brut = String(langage || '').trim().toLowerCase();
    if (LANGAGES_SANS_COLORATION.indexOf(brut) >= 0 || !src || src.length > COLORATION_MAX_CHAT) return null;
    const h = typeof window !== 'undefined' ? /** @type {any} */ (window).hljs : null;
    if (!h || !h.getLanguage) return null;
    const nom = LANGAGES_BLOC[brut] || brut;
    if (!h.getLanguage(nom)) return null;
    try {
      const r = h.highlight(src, { language: nom, ignoreIllegals: true });
      return (r && typeof r.value === 'string' && r.value.length && r.value !== src) ? r.value : null;
    } catch (_) {
      return null;
    }
  }

  const api = {
    COLORATION_MAX_CHAT,
    LANGAGES_BLOC,
    LANGAGES_SANS_COLORATION,
    echapperHtml,
    decoderEntites,
    markdownInline,
    colorerCodeBloc,
  };

  if (typeof window !== 'undefined') /** @type {any} */ (window).AthenaMarkdownUtils = api;
  if (typeof root !== 'undefined' && root && (typeof window === 'undefined' || root !== window)) /** @type {any} */ (root).AthenaMarkdownUtils = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
