// @ts-check
/* ============================================================================
 * Athéna — Magasin Clés API & Contrôles Paramètres (docs/settings-ui.js)
 * Extrait de docs/chat-demo.js pour isoler la gestion des clés API, thèmes,
 * polices et contrôles de préférences.
 * ============================================================================ */
(function (root) {
  'use strict';

  const CLE_CLES_API = 'athena_api_keys';
  const POLICES_DISPO = [
    ['figtree', 'Figtree (Sans-serif)'],
    ['newsreader', 'Newsreader (Serif éditorial)'],
    ['spectral', 'Spectral (Serif fluide)'],
    ['literata', 'Literata (Serif lecture)'],
  ];

  const FOURNISSEURS_CLES = [
    { id: 'nvidia', label: 'NVIDIA NIM', placeholder: 'nvapi-…' },
    { id: 'openrouter', label: 'OpenRouter', placeholder: 'sk-or-v1-…' },
    { id: 'groq', label: 'Groq', placeholder: 'gsk_…' },
    { id: 'openai', label: 'OpenAI', placeholder: 'sk-…' },
    { id: 'deepseek', label: 'DeepSeek', placeholder: 'sk-…' },
    { id: 'mistral', label: 'Mistral', placeholder: '…' },
    { id: 'together', label: 'Together', placeholder: '…' },
    { id: 'gemini', label: 'Google Gemini', placeholder: 'AIza…' },
    { id: 'zai', label: 'Z.AI (GLM)', placeholder: '…' },
    { id: 'cerebras', label: 'Cerebras', placeholder: 'csk-…' },
    { id: 'nebius', label: 'Nebius', placeholder: '…' },
    { id: 'xai', label: 'xAI (Grok)', placeholder: 'xai-…' },
  ];

  /**
   * @param {string} nom
   * @param {string} valeur
   */
  function normaliserFournisseurCle(nom, valeur) {
    const v = String(valeur || '').trim();
    const n = String(nom || '').trim().toLowerCase().replace(/[^a-z0-9]/g, '');
    if (FOURNISSEURS_CLES.some((f) => f.id === n)) return n;
    if (n.includes('nvidia') || n.includes('nim') || /^nvapi-/i.test(v)) return 'nvidia';
    if (n.includes('openrouter') || /^sk-or-/i.test(v)) return 'openrouter';
    if (n.includes('groq') || /^gsk_/i.test(v)) return 'groq';
    if (n.includes('gemini') || n.includes('google') || /^AIza/.test(v)) return 'gemini';
    if (n.includes('xai') || n.includes('grok') || /^xai-/i.test(v)) return 'xai';
    if (n.includes('cerebras') || /^csk-/i.test(v)) return 'cerebras';
    if (n.includes('deepseek')) return 'deepseek';
    if (n.includes('mistral')) return 'mistral';
    if (n.includes('together')) return 'together';
    if (n.includes('nebius')) return 'nebius';
    if (n.includes('zai') || n.includes('glm') || n.includes('zhipu')) return 'zai';
    if (n.includes('openai') || /^sk-/i.test(v)) return 'openai';
    return n || 'nvidia';
  }

  /** @returns {Array<{ nom: string, cle: string }>} */
  function chargerClesApi() {
    /** @type {Record<string, string>} */
    const map = {};
    try {
      const legacy = localStorage.getItem('cles-api');
      if (legacy) {
        const arr = JSON.parse(legacy);
        if (Array.isArray(arr)) {
          arr.forEach((c) => {
            if (c && typeof c.cle === 'string' && c.cle.trim()) {
              map[normaliserFournisseurCle(c.nom, c.cle)] = c.cle.trim();
            }
          });
        }
        localStorage.removeItem('cles-api');
      }
      const brut = localStorage.getItem(CLE_CLES_API);
      const obj = brut ? JSON.parse(brut) : {};
      if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
        for (const [k, v] of Object.entries(obj)) {
          if (typeof v === 'string' && v.trim()) map[k.toLowerCase()] = v.trim();
        }
      }
      if (legacy && Object.keys(map).length) {
        localStorage.setItem(CLE_CLES_API, JSON.stringify(map));
      }
    } catch (_) {}
    return Object.entries(map).map(([nom, cle]) => ({ nom, cle }));
  }

  /** @param {Array<{ nom: string, cle: string }>} cles */
  function enregistrerClesApi(cles) {
    try {
      /** @type {Record<string, string>} */
      const obj = {};
      (Array.isArray(cles) ? cles : []).forEach((c) => {
        if (c && typeof c.cle === 'string' && c.cle.trim()) {
          obj[normaliserFournisseurCle(c.nom, c.cle)] = c.cle.trim();
        }
      });
      localStorage.setItem(CLE_CLES_API, JSON.stringify(obj));
      try { localStorage.removeItem('athena_pauses_providers'); } catch (_) {}
      try { localStorage.removeItem('athena_pauses_fournisseurs'); } catch (_) {}
      const w = /** @type {any} */ (window);
      try { if (w.__athenaPauses && typeof w.__athenaPauses.reset === 'function') w.__athenaPauses.reset(); } catch (_) {}
      try { if (w.AthenaDiscovery && typeof w.AthenaDiscovery.viderCache === 'function') w.AthenaDiscovery.viderCache(); } catch (_) {}
      return true;
    } catch (_) { return false; }
  }

  /**
   * @param {string} titre
   * @param {string} description
   * @param {HTMLElement} controle
   */
  function creerLigneOption(titre, description, controle) {
    const ligne = document.createElement('label');
    ligne.className = 'setting-row';
    const copy = document.createElement('span');
    copy.className = 'setting-copy';
    const nom = document.createElement('span');
    nom.textContent = titre;
    const detail = document.createElement('small');
    detail.textContent = description;
    copy.append(nom, detail);
    ligne.append(copy, controle);
    return ligne;
  }

  /**
   * @param {any} preferences
   * @param {(cle: string, val: any) => void} enregistrerPreference
   */
  function creerChoixTheme(preferences, enregistrerPreference) {
    const sel = document.createElement('select');
    sel.className = 'bui-select';
    sel.setAttribute('aria-label', 'Thème de l’interface');
    [['dark', 'Sombre'], ['light', 'Clair']].forEach(([val, lbl]) => {
      const opt = document.createElement('option');
      opt.value = val;
      opt.textContent = lbl;
      sel.appendChild(opt);
    });
    sel.value = preferences.theme === 'light' ? 'light' : 'dark';
    sel.addEventListener('change', () => enregistrerPreference('theme', sel.value));
    return creerLigneOption('Thème', 'Sombre ou clair, sur toute la page.', sel);
  }

  /**
   * @param {any} preferences
   * @param {(cle: string, val: any) => void} enregistrerPreference
   */
  function creerChoixPolice(preferences, enregistrerPreference) {
    const sel = document.createElement('select');
    sel.className = 'bui-select';
    sel.setAttribute('aria-label', 'Police d’écriture');
    POLICES_DISPO.forEach(([val, lbl]) => {
      const opt = document.createElement('option');
      opt.value = val;
      opt.textContent = lbl;
      sel.appendChild(opt);
    });
    const valCourante = POLICES_DISPO.some(([v]) => v === preferences.font) ? preferences.font : 'figtree';
    sel.value = valCourante;
    sel.addEventListener('change', () => enregistrerPreference('font', sel.value));
    return creerLigneOption('Police', 'Newsreader, Figtree, Spectral ou Literata.', sel);
  }

  const api = {
    CLE_CLES_API,
    POLICES_DISPO,
    FOURNISSEURS_CLES,
    normaliserFournisseurCle,
    chargerClesApi,
    enregistrerClesApi,
    creerLigneOption,
    creerChoixTheme,
    creerChoixPolice,
  };

  if (typeof window !== 'undefined') /** @type {any} */ (window).AthenaSettingsUI = api;
  if (typeof root !== 'undefined' && root && (typeof window === 'undefined' || root !== window)) /** @type {any} */ (root).AthenaSettingsUI = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
