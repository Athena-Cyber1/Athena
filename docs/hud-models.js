// @ts-check
/* ============================================================================
 * Athéna — HUD Sélecteur de Modèles par Fournisseur (docs/hud-models.js)
 * Extrait de docs/chat-demo.js :
 * - Classement strict par fournisseur (NVIDIA, OpenRouter, OpenAI, Groq, etc.).
 * - Zéro option "Auto", zéro Pollinations.
 * - Anti-flicker : empreinte JSON évitant de détruire/recréer un menu ouvert
 *   si la liste des modèles et la sélection n'ont pas changé.
 * ============================================================================ */
(function (root) {
  'use strict';

  /** @type {Record<string, string>} */
  const LABELS_FOURNISSEURS = {
    ollama: 'Ollama (Local PC)',
    lmstudio: 'LM Studio / llama.cpp (Local PC)',
    custom: 'Open-Weight (Cloud / Serveur)',
    nvidia: 'NVIDIA',
    openrouter: 'OpenRouter',
    openai: 'OpenAI',
    anthropic: 'Anthropic',
    gemini: 'Google Gemini',
    groq: 'Groq',
    deepseek: 'DeepSeek',
    mistral: 'Mistral',
    xai: 'xAI',
    together: 'Together',
    cerebras: 'Cerebras',
    nebius: 'Nebius',
    zai: 'Z.AI',
    local: 'Local',
  };

  const ORDRE_FOURNISSEURS = [
    'ollama', 'lmstudio', 'custom',
    'nvidia', 'openrouter', 'openai', 'anthropic', 'gemini', 'groq',
    'deepseek', 'mistral', 'xai', 'together', 'cerebras', 'nebius', 'zai', 'local',
  ];

  const RE_PROV_SUFFIX = /\s*·\s*(ollama|lmstudio|custom|nvidia|openrouter|openai|groq|deepseek|mistral|together|gemini|zai|cerebras|nebius|xai|anthropic)\s*$/i;

  let lastFingerprint = '';

  /** @param {string} name */
  function nettoyerNomModele(name) {
    return String(name || '').replace(RE_PROV_SUFFIX, '').trim();
  }

  /**
   * Filtre et groupe les modèles par fournisseur dans l'ordre ergonomique.
   * @param {Array<any>} modeles
   * @param {string} selectionCourante
   */
  function grouperParFournisseur(modeles, selectionCourante) {
    const bruts = (Array.isArray(modeles) ? modeles : []).filter((m) => {
      if (!m || typeof m.id !== 'string') return false;
      if (m.id === 'auto' || m.id.startsWith('pollinations:') || m.providerKey === 'pollinations') return false;
      return true;
    });
    const visible = (m) => m.chat !== false || m.id === selectionCourante;
    const tousVisibles = bruts.filter(visible);
    const dispoTous = tousVisibles.filter((m) => m.up || m.pause);
    const cloudDispo = dispoTous.filter((m) => !m.local);
    const locaux = dispoTous.filter((m) => m.local);
    const cloudIndispo = tousVisibles.filter((m) => !m.local && !m.up && !m.pause);

    /** @type {Map<string, Array<any>>} */
    const groupes = new Map();
    for (let i = 0; i < dispoTous.length; i++) {
      const m = dispoTous[i];
      const pk = String(m.providerKey || (m.local ? 'local' : (m.id.includes(':') ? m.id.split(':')[0] : 'autre'))).toLowerCase();
      if (!groupes.has(pk)) groupes.set(pk, []);
      const arr = groupes.get(pk);
      if (arr) arr.push(m);
    }

    const clesTriees = Array.from(groupes.keys()).sort((a, b) => {
      const ia = ORDRE_FOURNISSEURS.indexOf(a);
      const ib = ORDRE_FOURNISSEURS.indexOf(b);
      return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || a.localeCompare(b);
    });

    const sections = clesTriees.map((pk) => ({
      providerKey: pk,
      label: LABELS_FOURNISSEURS[pk] || (pk.charAt(0).toUpperCase() + pk.slice(1)),
      items: groupes.get(pk) || [],
    })).filter((s) => s.items.length > 0);

    return { bruts, cloudDispo, cloudIndispo, locaux, dispoTous: cloudDispo.concat(locaux), sections };
  }

  /**
   * Calcule une empreinte rapide pour éviter un re-rendu DOM inutile (anti-flicker).
   * @param {Array<any>} sections
   * @param {number} nbIndispo
   * @param {string} selectionCourante
   * @param {boolean} dispo
   * @returns {string}
   */
  function empreinteHud(sections, nbIndispo, selectionCourante, dispo) {
    const parts = [dispo ? '1' : '0', selectionCourante, String(nbIndispo)];
    for (let i = 0; i < sections.length; i++) {
      const s = sections[i];
      parts.push(s.providerKey + ':' + s.items.map((m) => m.id + (m.up ? '1' : '0') + (m.pause ? 'p' : '')).join(','));
    }
    return parts.join('|');
  }

  /**
   * Vérifie si un re-rendu du panneau est réellement nécessaire.
   * @param {HTMLElement | null} panneau
   * @param {string} fp
   * @returns {boolean}
   */
  function doitReconstruire(panneau, fp) {
    if (!panneau || !panneau.children.length || fp !== lastFingerprint) {
      lastFingerprint = fp;
      return true;
    }
    return false;
  }

  function resetEmpreinte() {
    lastFingerprint = '';
  }

  const api = {
    LABELS_FOURNISSEURS,
    ORDRE_FOURNISSEURS,
    nettoyerNomModele,
    grouperParFournisseur,
    empreinteHud,
    doitReconstruire,
    resetEmpreinte,
  };

  if (typeof window !== 'undefined') /** @type {any} */ (window).AthenaHudModels = api;
  if (typeof root !== 'undefined' && root && (typeof window === 'undefined' || root !== window)) /** @type {any} */ (root).AthenaHudModels = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
