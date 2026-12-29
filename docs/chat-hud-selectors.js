/* Athéna — docs/chat-hud-selectors.js (extrait de docs/chat-demo.js) */
/* ---------- v10.9.4 (HUD) — SÉLECTEUR DE MODÈLE DE LANGUE ----------
   Badge compact dans le header (modèle actif) + panneau overlay (sections
   Actif / Cloud / Local). Sélection persistée (localStorage
   « athena_selected_model ») et envoyée en `model_id` à /api/chat.
   - « auto » = meilleur disponible, sans relais — jamais un chemin parallèle ;
   - item down → grisé + title neutre (aucune erreur HTTP, N4) ;
   - si le modèle choisi échoue, son erreur honnête remonte (plus de repli
     silencieux) via les chemins d'appel ;
   - si aucun modèle local n'est détecté, la section Local n'est pas rendue ;
   - ↻ = rafraîchissement manuel (re-catalogue cloud + re-scan serveurs locaux
     Ollama / LM Studio / llama.cpp côté pont). */
const CLE_MODELE = 'athena_selected_model';
/* v1.2 (anti-bâclage, item 11) : efforts connus par modèle (remplis à chaque
   rendu du HUD) — pour griser le sélecteur d'effort quand il est sans effet.
   false tant que le catalogue n'a jamais chargé (on ne grise pas à l'aveugle). */
let effortsConnus = {};
let effortsDefautConnus = {};
let contextesConnus = {};
let modeleLeaderAuto = null;
let dernierModeleServi = null;
let catalogueEffortsCharge = false;
/* v1.2 (anti-bâclage) : EFFORTS lus par majBadgeEffort() dès l'init
   (initHudModele) — déclarés ici, AVANT tout usage (même piège TDZ que
   LIMITES_CTX : une const lue trop tôt tue tout le chargement). */
const CLE_EFFORT = 'athena_effort';
const EFFORTS = [
  { v: 'low', nom: 'low', aide: 'Rapide — raisonnement court' },
  { v: 'medium', nom: 'medium', aide: 'Équilibré — raisonnement moyen (défaut)' },
  { v: 'high', nom: 'high', aide: 'Approfondi — raisonnement long' },
  { v: 'xhigh', nom: 'xhigh', aide: 'Très approfondi — raisonnement très long' },
  { v: 'max', nom: 'max', aide: 'Maximal — le plus profond' },
];
/* v20261001 (perf) : défaut « medium » (avant « max ») — en max permanent,
   le raisonnement mange le budget et retarde le premier jeton sur les
   modèles gratuits (TTFB 40-46 s mesuré). Miroir de effortNvidia() côté
   shim (repli « medium » si localStorage vide). */
const EFFORT_DEFAUT = 'medium';
let effortChoisi = EFFORT_DEFAUT;

/* ---------- Effort PAR MODÈLE (cas par cas) ----------
   Relevés du banc d'essai 2026-10-05 (19 modèles openrouter free,
   prompt three.js aquatique, effort max) :
   - effort max sur petit modèle = raisonnement qui mange le budget et
     retarde le TTFB (lfm 2,6 B : « max » inutile, « low » suffit) ;
   - raisonner gratuit sous-performant : « high » produit déjà des
     réponses complètes là où « max » reste bloqué (ultra-550b) ;
   - « max » gardé là où il paie réellement (nano, lightning, qwen) ;
   - modèles sans `efforts` déclarés : effort sans effet (bouton grisé
     côté HUD — voir majBadgeEffort). */
const EFFORT_MODELES = {
  'openrouter:liquid/lfm-2.5-2.6b:free': 'low',
  'openrouter:google/gemma-4-31b-it:free': 'high',
  'openrouter:google/gemma-4-26b-a4b-it:free': 'high',
  'openrouter:qwen/qwen3.8-27b:free': 'max',
  'openrouter:nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free': 'max',
  'openrouter:nvidia/nemotron-3.5-lightning:free': 'max',
  'openrouter:nvidia/nemotron-3-super-120b-a12b:free': 'high',
  'openrouter:nvidia/nemotron-3-ultra-550b-a55b:free': 'high',
  'openrouter:poolside/laguna-s-2.1:free': 'high',
  'openrouter:poolside/laguna-xs-2.1:free': 'high',
  'openrouter:inclusionai/ling-3.1-flash': 'high',
  'openrouter:apodex/apodex-1.1-mini:free': 'medium',
  'openrouter:stealth/space-bunny-alpha': 'high',
};
/* Persistance par modèle : le choix manuel de l'utilisateur prime sur la
   recommandation et survit aux allers-retours auto ↔ modèle. */
const CLE_EFFORT_MODELE = 'athena_effort_modele';
function idModeleEffectif() {
  if (modeleChoisi && modeleChoisi.id) return modeleChoisi.id;
  if (dernierModeleServi && dernierModeleServi.id && (contextesConnus[dernierModeleServi.id] || effortsConnus[dernierModeleServi.id])) {
    return dernierModeleServi.id;
  }
  return modeleLeaderAuto ? modeleLeaderAuto.id : null;
}
function effortsModeleActif() {
  const id = idModeleEffectif();
  if (!id) return EFFORTS.map((e) => e.v);
  if (modeleChoisi && modeleChoisi.local) return [];
  if (catalogueEffortsCharge && Object.prototype.hasOwnProperty.call(effortsConnus, id)) {
    return Array.isArray(effortsConnus[id]) ? effortsConnus[id] : [];
  }
  if (!catalogueEffortsCharge) return EFFORTS.map((e) => e.v);
  return [];
}
function effortPourModele(id) {
  if (!id) return null;
  const autorises = Array.isArray(effortsConnus[id]) ? effortsConnus[id] : null;
  const valide = (x) => typeof x === 'string' && EFFORTS.some((e) => e.v === x) && (!autorises || autorises.includes(x));
  try {
    const v = localStorage.getItem(CLE_EFFORT_MODELE + ':' + id);
    if (valide(v)) return v;
  } catch { /* stockage optionnel */ }
  if (effortsDefautConnus[id] && valide(effortsDefautConnus[id])) return effortsDefautConnus[id];
  if (EFFORT_MODELES[id] && valide(EFFORT_MODELES[id])) return EFFORT_MODELES[id];
  if (autorises && autorises.length) {
    if (autorises.includes(EFFORT_DEFAUT)) return EFFORT_DEFAUT;
    return autorises[Math.floor(autorises.length / 2)];
  }
  return null;
}
/* Appliqué au changement de modèle (itemModeleHud), au chargement catalogue et à l'init. */
function appliquerEffortModele() {
  const id = idModeleEffectif();
  const v = id && !(modeleChoisi && modeleChoisi.local) ? effortPourModele(id) : null;
  if (v && v !== effortChoisi) {
    effortChoisi = v;
  } else if (!modeleChoisi && !v) {
    try {
      const g = localStorage.getItem(CLE_EFFORT);
      if (typeof g === 'string' && EFFORTS.some((e) => e.v === g)) effortChoisi = g;
    } catch { /* stockage optionnel */ }
  }
  majBadgeEffort();
  try { rendreHudEffort(); } catch { /* panneau fermé */ }
  try { majBadgeContexte(); } catch { /* contexte best-effort */ }
}

try {
  const brutEffort = localStorage.getItem(CLE_EFFORT);
  if (typeof brutEffort === 'string' && EFFORTS.some((e) => e.v === brutEffort)) {
    effortChoisi = brutEffort;
  }
} catch { /* stockage optionnel — « medium » par défaut */ }
/* v1.2 : limites de contexte PARTOUT avant tout usage — ces consts sont lues
   par majBadgeContexte() dès l'init (initHudModele) ; déclarées après, c'est
   une TDZ qui tue tout le chargement (boutons morts, sidebar vide).
   v20261001 : défaut 32768 → 262144 = LIMITE_DEFAUT du shim — le badge
   mentait (« 87 % ») pour tout modèle sans limite connue alors que la
   compression réelle part à 95 % de 262144. */
const LIMITE_DEFAUT_CTX = 262144;
const LIMITES_CTX = {
  'openrouter:google/gemma-4-31b-it:free': 262144, 'openrouter:google/gemma-4-26b-a4b-it:free': 262144,
  'openrouter:nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free': 262144,
  'openrouter:nvidia/nemotron-3-super-120b-a12b:free': 262144,
  'openrouter:nvidia/nemotron-3.5-lightning:free': 1048576,
  'openrouter:openrouter/free': 32768,
};
let modeleChoisi = null;
let hudCharge = false;

try {
  const brut = JSON.parse(localStorage.getItem(CLE_MODELE) || 'null');
  if (brut && typeof brut.id === 'string' && brut.id !== 'auto'
      && /^[A-Za-z0-9._:/\-]+$/.test(brut.id) && brut.id.length <= 120
      && typeof brut.name === 'string') {
    if (!brut.id.startsWith('tokenrouter:') && !brut.id.startsWith('pollinations:')) {
      modeleChoisi = { id: brut.id, name: brut.name.slice(0, 80), local: brut.local === true };
    } else {
      try { localStorage.removeItem(CLE_MODELE); } catch {}
    }
  }
} catch { /* stockage optionnel */ }

function majBadgeModele() {
    const el = document.getElementById('modele-actif-nom');
    if (el) el.textContent = modeleChoisi ? modeleChoisi.name : 'Modèle';
    majBadgeContexte();
    majBadgeEffort();
  }
  /* v20261007 (dh) : modèle, effort et température partagent désormais UN bouton
     et UN panneau (#btn-reglages / #hud-reglages). Les trois sections
     (#hud-modeles, #hud-efforts) sont des sous-panneaux du
     panneau commun : les fonctions de rendu existantes les remplissent sans
     changement. Choisir une valeur laisse le panneau ouvert, pour pouvoir
     régler les deux autres sans le rouvrir. */
  function panneauReglages() { return document.getElementById('hud-reglages'); }
  function boutonReglages() { return document.getElementById('btn-reglages'); }

  function fermerHud() {
    const panneau = panneauReglages();
    const bouton = boutonReglages();
    if (panneau && !panneau.hidden) {
      panneau.hidden = true;
      if (bouton) bouton.setAttribute('aria-expanded', 'false');
    }
    const pEff = document.getElementById('hud-efforts');
    const bEff = document.getElementById('btn-effort-menu');
    if (pEff && !pEff.hidden) {
      pEff.hidden = true;
      if (bEff) bEff.setAttribute('aria-expanded', 'false');
    }
    fermerHudContexte();
    /* Le navigateur est un HUD DOCKÉ (comme le rendu) : il ne ferme pas au clic
       extérieur, sinon on ne pourrait plus cliquer la conversation en naviguant.
       Il se ferme par son bouton, le bouton d'en-tête, ou Échap. */
  }

function itemModeleHud(m, selectionCourante) {
  const item = document.createElement('button');
  item.type = 'button';
  item.className = 'hud-item' + (m.id === selectionCourante ? ' actif' : '') + (m.up ? '' : ' down');
  if (!m.up) {
    /* §8.7 : la pause reste GRISÉE mais devient SÉLECTIONNABLE — l'ancien
       clic bloqué + libellé « proxy non déployé » empêchait littéralement
       d'utiliser un modèle openrouter en pause (quotidien). */
    item.title = m.pause
      ? 'En pause (quota ou erreur récente) — sélectionnable : tentative + erreur honnête.'
      : 'Momentanément indisponible.';
  }
  const point = document.createElement('span');
  point.className = 'hud-point';
  point.setAttribute('aria-hidden', 'true');
  const infos = document.createElement('span');
  infos.className = 'hud-item-infos';
  const nom = document.createElement('span');
  nom.className = 'hud-item-nom';
  const nomPropre = String(m.name || m.id).replace(/\s*·\s*(nvidia|openrouter|openai|groq|deepseek|mistral|together|gemini|zai|cerebras|nebius|xai|anthropic)\s*$/i, '').trim();
  nom.textContent = nomPropre || m.name || m.id;
  const provider = document.createElement('span');
  provider.className = 'hud-item-provider';
  provider.textContent = m.contextWindow ? formatK(m.contextWindow) + ' ctx' : (m.provider || '');
  infos.append(nom, provider);
  item.append(point, infos);
  const radio = document.createElement('span');
  radio.className = 'figma-radio' + (m.id === selectionCourante ? ' actif' : '');
  radio.setAttribute('aria-hidden', 'true');
  item.appendChild(radio);
  item.addEventListener('click', (e) => {
    e.stopPropagation();
    if (!m.up && !m.pause) return;
    modeleChoisi = { id: m.id, name: nomPropre || m.name || m.id, local: m.local === true };
    try { localStorage.setItem(CLE_MODELE, JSON.stringify(modeleChoisi)); } catch {}
    try { appliquerEffortModele(); } catch {}
    majBadgeModele();
    const panM = document.getElementById('hud-modeles');
    if (panM) {
      panM.querySelectorAll('.hud-item').forEach((el) => {
        const estActif = el === item;
        el.classList.toggle('actif', estActif);
        const rad = el.querySelector('.figma-radio');
        if (rad) rad.classList.toggle('actif', estActif);
      });
    }
  });
  return item;
}

/* v20261007 (fg) : SECTIONS PLIABLES du panneau modeles.
   Trois sections (« Actif », « Cloud », « Local ») qui ne se pliaient pas :
   sur un poste avec 12 modeles cloud, il fallait faire defiler 300 px pour
   atteindre « Local ». Un titre est donc un `<button aria-expanded>`, et son
   etat est retenue dans localStorage — un panneau qu on replie a chaque
   ouverture est un panneau qu on replie pour de bon.
   Clavier : un `<button>` herite de l'activation Espace/Entree, il n'y a donc
   rien a câbler — c'est tout l'interet de ne pas faire un `<div role="button">`,
   qui aurait exige de reconstruire Tab et Espace a la main. */
const CLE_HUD_REPLIE = 'athena_hud_replies';
function sectionsReplies() {
  try {
    const v = JSON.parse(localStorage.getItem(CLE_HUD_REPLIE) || '[]');
    return Array.isArray(v) ? v : [];
  } catch (_) { return []; }
}
function memoriserSectionReplie(cle, replie) {
  try {
    const v = sectionsReplies().filter(x => x !== cle);
    if (replie) v.push(cle);
    localStorage.setItem(CLE_HUD_REPLIE, JSON.stringify(v));
  } catch (_) { /* quota plein ou stockage interdit : sans consequence */ }
}
function sectionPliable(panneau, cle, nom, replieParDefaut = false) {
  const mem = sectionsReplies();
  const replie = replieParDefaut ? mem.indexOf('open:' + cle) < 0 : mem.indexOf(cle) >= 0;
  const titre = document.createElement('button');
  titre.type = 'button';
  titre.className = 'hud-section-titre';
  titre.setAttribute('aria-expanded', replie ? 'false' : 'true');
  const n = document.createElement('span');
  n.className = 'hud-section-nom';
  n.textContent = nom;
  const fleche = document.createElement('span');
  fleche.className = 'hud-section-fleche';
  fleche.setAttribute('aria-hidden', 'true');
  fleche.textContent = '▾';
  titre.append(n, fleche);
  const corps = document.createElement('div');
  corps.className = 'hud-section-corps';
  corps.id = 'grp-' + cle;
  corps.hidden = replie;
  titre.setAttribute('aria-controls', corps.id);
  titre.addEventListener('click', () => {
    const ouvert = titre.getAttribute('aria-expanded') === 'true';
    titre.setAttribute('aria-expanded', ouvert ? 'false' : 'true');
    corps.hidden = ouvert;
    if (replieParDefaut) memoriserSectionReplie('open:' + cle, !ouvert);
    else memoriserSectionReplie(cle, ouvert);
  });
  panneau.append(titre, corps);
  return corps;
}

function rendreHud(modeles, dispo) {
  const panneau = document.getElementById('hud-modeles');
  if (!panneau) return;
  const hm = (typeof window !== 'undefined' && window.AthenaHudModels) ? window.AthenaHudModels : null;
  effortsConnus = {};
  effortsDefautConnus = {};
  contextesConnus = {};
  modeleLeaderAuto = null;

  const prevSel = modeleChoisi ? modeleChoisi.id : '';
  const grouped = hm && typeof hm.grouperParFournisseur === 'function'
    ? hm.grouperParFournisseur(modeles, prevSel)
    : { bruts: [], cloudDispo: [], cloudIndispo: [], locaux: [], dispoTous: [], sections: [] };

  grouped.bruts.forEach((m) => {
    effortsConnus[m.id] = Array.isArray(m.efforts) && m.efforts.length ? m.efforts.slice() : null;
    if (typeof m.effortDefaut === 'string' && m.effortDefaut) effortsDefautConnus[m.id] = m.effortDefaut;
    if (typeof m.contextWindow === 'number' && m.contextWindow > 0) contextesConnus[m.id] = m.contextWindow;
    if (!modeleLeaderAuto && m.up && !m.local && m.chat !== false) {
      modeleLeaderAuto = { id: m.id, name: m.name || m.id };
    }
  });
  catalogueEffortsCharge = true;

  if ((!modeleChoisi || !grouped.dispoTous.some((m) => m.id === modeleChoisi.id)) && grouped.dispoTous.length) {
    const premier = grouped.dispoTous[0];
    const nomClean = hm ? hm.nettoyerNomModele(premier.name || premier.id) : (premier.name || premier.id);
    modeleChoisi = { id: premier.id, name: nomClean || premier.name || premier.id, local: premier.local === true };
    try { localStorage.setItem(CLE_MODELE, JSON.stringify(modeleChoisi)); } catch {}
    majBadgeModele();
  }
  try { appliquerEffortModele(); } catch { majBadgeEffort(); }
  try { majBadgeContexte(); } catch {}
  const selectionCourante = modeleChoisi ? modeleChoisi.id : '';

  /* Anti-flicker : ne détruit pas le DOM du menu ouvert si rien n'a changé */
  if (hm && typeof hm.empreinteHud === 'function' && typeof hm.doitReconstruire === 'function') {
    const fp = hm.empreinteHud(grouped.sections, grouped.cloudIndispo.length, selectionCourante, Boolean(dispo));
    if (!hm.doitReconstruire(panneau, fp)) return;
  }
  panneau.replaceChildren();

  /* Barre de recherche shadcn Model Selector */
  const searchWrap = document.createElement('div');
  searchWrap.className = 'sh-ms-search-wrap';
  const searchInput = document.createElement('input');
  searchInput.type = 'search';
  searchInput.className = 'sh-ms-search';
  searchInput.placeholder = 'Rechercher un modèle…';
  searchInput.setAttribute('aria-label', 'Filtrer les modèles');
  searchInput.addEventListener('click', (ev) => ev.stopPropagation());
  searchInput.addEventListener('input', () => {
    const q = searchInput.value.trim().toLowerCase();
    panneau.querySelectorAll('.hud-section-corps').forEach((corps) => {
      let visibles = 0;
      corps.querySelectorAll('.hud-item:not(.hud-cles-lien)').forEach((btn) => {
        const txt = (btn.textContent || '').toLowerCase();
        const cache = Boolean(q && !txt.includes(q));
        btn.hidden = cache;
        if (!cache) visibles++;
      });
      const titreBtn = corps.previousElementSibling;
      if (titreBtn && titreBtn.classList.contains('hud-section-titre')) {
        titreBtn.hidden = Boolean(q && visibles === 0);
        if (q && visibles > 0) {
          corps.hidden = false;
          titreBtn.setAttribute('aria-expanded', 'true');
        }
      }
    });
  });
  searchWrap.append(icoSvg('search'), searchInput);
  panneau.appendChild(searchWrap);

  /* Classement strict par fournisseur (délégué à docs/hud-models.js) */
  for (const sec of grouped.sections) {
    const corpsProv = sectionPliable(panneau, 'prov_' + sec.providerKey, sec.label + ' (' + sec.items.length + ')');
    for (const m of sec.items) corpsProv.appendChild(itemModeleHud(m, selectionCourante));
  }

  if (!grouped.sections.length) {
    const vide = document.createElement('p');
    vide.className = 'hud-vide';
    vide.textContent = dispo
      ? 'Aucun modèle actif — configure une clé API dans les paramètres.'
      : 'Liste momentanément indisponible.';
    panneau.appendChild(vide);
  }
}

async function chargerModelesHud(rafraichir = false) {
  try {
    const r = await fetch('/api/modeles', {
      method: rafraichir ? 'POST' : 'GET',
      cache: 'no-store',
      signal: AbortSignal.timeout(rafraichir ? 20000 : 9000),
    });
    const d = await r.json();
    if (Array.isArray(d.modeles)) rendreHud(d.modeles, d.dispo !== false);
    hudCharge = true;
  } catch { /* silencieux : le panneau garde l'ancien contenu ou « indisponible » */ }
}

(function initHudReglages() {
  const bouton = boutonReglages();
  const panneau = panneauReglages();
  if (!bouton || !panneau) return;
  majBadgeModele();
  /* Modèle restauré depuis localStorage : effort cas par cas ré-appliqué
     dès le chargement (sinon un vieux réglage global perdurait). DANS L'ORDRE
     des listeners : le try/catch garantit que l'abonnement au clic du bouton
     (ci-dessous) est TOUJOURS posé, quoi qu'il arrive à l'effort. */
  try { appliquerEffortModele(); } catch { /* effort best-effort */ }
  bouton.addEventListener('click', (e) => {
    e.stopPropagation();
    if (!panneau.hidden) { fermerHud(); return; }
    /* un seul panneau ouvert à la fois */
    fermerHud();
    /* Les trois sections sont toujours rendues : effort et température ne
       dépendent pas du catalogue, seul le modèle peut manquer (chargement). */
    rendreHudEffort();
    panneau.hidden = false;
    bouton.setAttribute('aria-expanded', 'true');
    if (!hudCharge) chargerModelesHud(false);
    setTimeout(() => {
      try {
        const s = panneau.querySelector('.sh-ms-search, input[type="search"], input[type="text"]');
        if (s && !panneau.hidden) s.focus();
      } catch (_) {}
    }, 20);
  });
  panneau.addEventListener('click', (e) => e.stopPropagation());
  document.addEventListener('click', fermerHud);
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') fermerHud();
  });
  window.addEventListener('athena-modeles-rafraichir', () => chargerModelesHud(true));
  // Pré-chargement discret (liste prête à l'ouverture du panneau).
  setTimeout(() => chargerModelesHud(false), 2500);
})();

/* ---------- HUD — SÉLECTEUR D'EFFORT DE RAISONNEMENT ----------
   Bouton posé à droite du bouton modèle (celui-ci est poussé à gauche).
   L'effort est :
   - lu par api-shim.js et injecté dans le payload NVIDIA sous le nom
     `reasoning_effort` (échelle HUD : low / medium / high / max —
     repli automatique sur l'échelon admis par le modèle choisi :
     kimi-k3 refuse « medium » → low) ;
   - persisté comme la sélection de modèle (localStorage « athena_effort »).
   Un choix n'a d'effet que sur les chemins NVIDIA sans cadrage propre
   (llama-vision / content-safety refusent l'option). */
/* EFFORTS et effortChoisi déclarés près de CLE_MODELE (anti-TDZ, voir ci-dessus). */

function majBadgeEffort() {
    const autorises = effortsModeleActif();
    const sansEffet = catalogueEffortsCharge && autorises.length === 0;
    if (autorises.length > 0 && !autorises.includes(effortChoisi)) {
      const id = idModeleEffectif();
      const rec = id ? effortPourModele(id) : null;
      effortChoisi = (rec && autorises.includes(rec)) ? rec : autorises[0];
    }
    const el = document.getElementById('effort-actif-nom');
    if (el) el.textContent = sansEffet ? '—' : effortChoisi;
    const courant = EFFORTS.find((e) => e.v === effortChoisi);
    const partie = document.querySelector('.reglage-partie-effort');
    const sep = document.querySelector('#btn-reglages .reglage-sep');
    const idEff = idModeleEffectif();
    const reco = idEff ? (effortsDefautConnus[idEff] || EFFORT_MODELES[idEff] || null) : null;
    if (partie) {
      partie.hidden = sansEffet;
      partie.classList.toggle('sans-effet', sansEffet);
      partie.title = sansEffet
        ? 'Ce modèle ne supporte pas le réglage d’effort.'
        : `Effort de raisonnement : ${effortChoisi} — ${courant ? courant.aide : ''}`
          + (reco ? ` — recommandé : ${reco}` : '');
    }
    if (sep) sep.hidden = sansEffet;
  }



function rendreHudEffort() {
  const panneau = document.getElementById('hud-efforts');
  if (!panneau) return;
  panneau.replaceChildren();
  const autorises = effortsModeleActif();
  if (catalogueEffortsCharge && autorises.length === 0) { panneau.hidden = true; return; }
  panneau.hidden = false;
  const liste = EFFORTS.filter((e) => autorises.includes(e.v));
  const steps = liste.length ? liste : EFFORTS;
  let idxActif = Math.max(0, steps.findIndex((e) => e.v === effortChoisi));

  const wrap = document.createElement('div');
  wrap.className = 'eff-slider-wrap';

  const head = document.createElement('div');
  head.className = 'eff-slider-head';
  const lbl = document.createElement('span');
  lbl.className = 'eff-slider-lbl';
  lbl.textContent = 'Effort';
  const val = document.createElement('span');
  val.className = 'eff-slider-val';
  val.textContent = (steps[idxActif] && steps[idxActif].v) || effortChoisi || 'medium';
  head.append(lbl, val);

  const poles = document.createElement('div');
  poles.className = 'eff-slider-poles';
  const pFast = document.createElement('span');
  pFast.textContent = 'Faster';
  const pSmart = document.createElement('span');
  pSmart.textContent = 'Smarter';
  poles.append(pFast, pSmart);

  const track = document.createElement('div');
  track.className = 'eff-slider-track';
  track.style.gridTemplateColumns = 'repeat(' + steps.length + ', 1fr)';

  const fill = document.createElement('div');
  fill.className = 'eff-slider-fill';
  const thumb = document.createElement('div');
  thumb.className = 'eff-slider-thumb';

  const pctPourIdx = (i) => (steps.length > 1 ? ((i + 0.5) / steps.length) * 100 : 50);
  const poserPosition = (pct) => {
    const p = Math.max(6, Math.min(94, pct));
    fill.style.width = p.toFixed(2) + '%';
    thumb.style.left = p.toFixed(2) + '%';
  };
  poserPosition(pctPourIdx(idxActif));
  track.append(fill, thumb);

  const appliquerIndex = (idx, sauver) => {
    const borne = Math.max(0, Math.min(steps.length - 1, idx));
    idxActif = borne;
    const step = steps[borne];
    if (!step) return;
    val.textContent = step.v;
    if (sauver) {
      effortChoisi = step.v;
      const id = idModeleEffectif();
      try {
        localStorage.setItem(CLE_EFFORT, step.v);
        if (id) localStorage.setItem(CLE_EFFORT_MODELE + ':' + id, step.v);
      } catch (_) {}
      majBadgeEffort();
    }
  };

  steps.forEach((step, idx) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'eff-slider-step';
    b.title = step.v + ' — ' + (step.detail || '');
    b.setAttribute('aria-label', 'Effort ' + step.v);
    const tick = document.createElement('span');
    tick.className = 'eff-slider-tick';
    b.appendChild(tick);
    track.appendChild(b);
  });

  /* Glisser fluide (pointerdown + pointermove + pointerup) + clic direct */
  let glisse = false;
  const majDepuisPointeur = (clientX, finaliser) => {
    const rect = track.getBoundingClientRect();
    if (!rect.width) return;
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const idx = Math.min(steps.length - 1, Math.floor(ratio * steps.length));
    if (finaliser) {
      poserPosition(pctPourIdx(idx));
      appliquerIndex(idx, true);
    } else {
      poserPosition(ratio * 100);
      appliquerIndex(idx, false);
    }
  };
  track.addEventListener('pointerdown', (ev) => {
    ev.stopPropagation();
    ev.preventDefault();
    glisse = true;
    track.classList.add('dragging');
    try { track.setPointerCapture(ev.pointerId); } catch (_) {}
    majDepuisPointeur(ev.clientX, false);
  });
  track.addEventListener('pointermove', (ev) => {
    if (!glisse) return;
    ev.stopPropagation();
    majDepuisPointeur(ev.clientX, false);
  });
  const finirGlisse = (ev) => {
    if (!glisse) return;
    ev.stopPropagation();
    glisse = false;
    track.classList.remove('dragging');
    try { track.releasePointerCapture(ev.pointerId); } catch (_) {}
    majDepuisPointeur(ev.clientX, true);
  };
  track.addEventListener('pointerup', finirGlisse);
  track.addEventListener('pointercancel', finirGlisse);

  wrap.append(head, poles, track);
  panneau.appendChild(wrap);
}

/* 2e menu indépendant shadcn Model Selector (#btn-effort-menu -> #hud-efforts) */
(function initHudEffortSepare() {
  const btn = document.getElementById('btn-effort-menu');
  const pan = document.getElementById('hud-efforts');
  if (!btn || !pan) return;
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    const etaitOuvert = !pan.hidden;
    fermerHud();
    if (!etaitOuvert) {
      rendreHudEffort();
      pan.hidden = false;
      btn.setAttribute('aria-expanded', 'true');
      if (typeof rendreHudEffort === 'function') rendreHudEffort();
    }
  });
  pan.addEventListener('click', (e) => e.stopPropagation());
})();

/* Composeur structuré en 2 zones fixes (haut : saisie, bas : fonctionnalités) */
function majLayoutComposeur() {
  const carte = document.querySelector('.composeur-carte');
  if (!carte) return;
  carte.dataset.layout = 'pill';
}
if (saisieEl) {
  saisieEl.addEventListener('input', majLayoutComposeur);
  majLayoutComposeur();
}
