/* Fond 3D Three.js SUPPRIMÉ (design simple demandé par l'utilisateur) : le
   canvas #bg était déjà masqué par CSS mais le module (≈1 Mo depuis un CDN)
   continuait de se charger et de rendre 60 images/s en tâche de fond — CPU
   et RAM gaspillés pour un décor invisible. Le module démarre désormais
   immédiatement (l'attente de 3,5 s du chargement CDN a disparu aussi). */

/* ============================================================
   v20260922j — Passe « audit 15 bugs » (4 critiques / 7 moyens / 4 faibles)
   1  filtre localStorage no-op -> normalisation défensive
   2  NDJSON : dernière ligne sans \n + flush dec.decode()
   3  réponse JAMAIS rendue dans une autre vue (garde + toast « Ouvrir »)
   4  envoi bloqué pendant un upload + confirmation fichiers échoués
   5  verrou occupe AVANT les modales (double Entrée -> 2 générations)
   6  requête de recherche effacée quand le champ est masqué
   7  échec HTTP non-NDJSON : plus de re-POST aveugle (double capture)
   8  ordre question / étiquettes Entraînement (append unique)
   9  PATCH/DELETE entrainer : vérif r.ok + signature stable anti-décalage
   10 upload 422 -> failed explicite (puce plus bloquée sur « indexation »)
   11 retrait pendant upload -> purge serveur différée (file_id connu)
   12 re-lecture de la saisie après modale (texte édité écrasé)
   13 Alt + A (joindre) et Alt + E (export) branchés et documentés
   14 copie de repli try/finally (textarea + fini() garantis)
   15 « Nouveau » ne réutilise plus une conversation épinglée vide
   ============================================================ */

/* ============================================================
   v20260922k — Passe « audit P0/P1 serveur » (concordance route.ts/sidecar)
   16 « Vider les conversations » envoie {confirm:true} — le serveur refuse
      désormais TOUT DELETE sans confirmation explicite (audit 10.9/12.8)
   ============================================================ */

/* ============================================================
   v20260922l — Passe « audit P2 » (client + concordance sidecar v9.7)
   17 garde taille upload AVANT lecture base64 (borne serveur 20 Mo) —
      plus de fichier de 25 Mo encodé en RAM pour un 413 garanti
   18 QuotaExceeded : repli dégradé (éviction des plus vieilles non
      épinglées) + alerte unique — la persistance ne meurt plus en silence
   19 synchronisation inter-onglets (event storage) sans reboucle
   20 sondes/rappels JSON : AbortSignal.timeout — plus de fetch fantôme
      pendant indéfiniment si la passerelle ne répond jamais
   21 pastille « nouvelle réponse » : comptage des SEULES bulles IA
      réellement ajoutées (un re-rendu de vue ne gonfle plus le badge)
   22 Alt+R : volontairement INCHANGÉ (choix explicite de l'utilisateur)
   ============================================================ */

/* ============================================================
   Chat local — démo autonome avec fond 3D Three.js
   Thème : rouge #E02600 / encre #1C1A1A sur #F0F0F0
   ============================================================ */

const $ = (id) => document.getElementById(id);
/* v9.4 — sécurité (audit) : les hooks window.__atelier* étaient exposés en
   prod (surface d'attaque + empreinte). Ils ne sont publiés QUE avec ?qa
   dans l'URL (tests automatisés) ; l'application n'y touche jamais. */
const MODE_QA = new URLSearchParams(location.search).has('qa');
function publierHooks(nom, obj) { if (MODE_QA) window[nom] = obj; }
const msgsEl = $('msgs'), saisieEl = $('saisie'), btnEl = $('btn');
const titreConversationEl = $('titre-conversation');
/* v20261001 : liste des fichiers de la conversation (bouton à gauche de
   « Partager ») + HUD interpréteur HTML à droite (la page se rétracte). */
const listeFichiersEl = $('liste-fichiers'), panneauFichiersEl = $('panneau-fichiers');
const zoneFichiersEl = document.querySelector('.zone-fichiers');
const pageDemoEl = document.querySelector('.page-demo');
const saisieMirrorEl = $('saisie-mirror');
/* v20261007 (dq) : #nav-artefacts et #nav-code retirés de la barre latérale ;
   leurs références disparaissent avec eux. */
/* #nav-projets, #nav-personnaliser et #filtre-discussions retirés de la barre latérale (Paramètres est dans le menu compte). */
/* v20261007 : plus de #statut / #dot (le pied du composeur a retrouvé son
   état d'origine) — voir la suppression de majStatut plus bas. */
const fichiersEl = $('fichiers'), attacherEl = $('attacher'), apercuFichiersEl = $('file-preview');
const compteurSaisieEl = null;
const nouvelleDiscussionEl = $('nouvelle-discussion');
/* v20261007 (U1) : `ouvrir-projets` / `ouvrir-parametres` ne sont plus dans le
   HTML — les boutons portent les ids `nav-projets` / `nav-personnaliser`,
   câblés plus bas. Ces deux références étaient mortes (`?.` neutralisait
   l'échec sans bruit). */
/* v20261007 (dq) : le bloc « Projets » de la barre latérale est retiré, donc
   #ajouter-projet n'existe plus. La création de projet reste possible depuis la
   vue #nav-projets. */
const plierConversationsEl = $('plier-conversations'), listeConversationsEl = $('liste-conversations');
const ouvrirCompteEl = $('ouvrir-compte'), menuCompteEl = $('menu-compte');
const basculeSidebarEl = $('bascule-sidebar');
const gererCompteEl = $('gerer-compte'), preferencesCompteEl = $('preferences-compte'), aideCompteEl = $('aide-compte');

/* ————— Jeu d'icônes SVG inline (traits, courants hérités) —————
   Remplace les glyphes Unicode (✎ ⤓ × ↑ ↓ ⧉ ✓ ■ ↵ › …) par un jeu
   d'icônes homogène : stroke=currentColor, 1.7, extrémités arrondies. */
/* v20261007 (fa) : TOUTES les icones viennent de LUCIDE (lucide.dev).
   Set lucide-static 1.55.0, licence ISC. Le dictionnaire garde les MÊMES
   noms de cles qu avant — `icoSvg('check')` fonctionne toujours — mais le
   tracé est celui de Lucide, et non plus un dessin maison.
   Rien d autre à ajuster : la règle `.ico` posait déjà `stroke: currentColor`,
   `fill: none`, `stroke-linecap/linejoin: round` — exactement le modèle Lucide
   (qui impose `stroke-width: 2` ; nous gardons 1.7, plus fin, tuned pour 16 px).
   Renommages appliqués : filter -> list-filter, more -> ellipsis,
   refresh -> refresh-cw, terminal -> square-terminal, stop -> square,
   volume -> volume-2, chevron -> chevron-right, alert -> triangle-alert. */
const SVG_ICOS = {
  alert: '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3" /> <path d="M12 9v4" /> <path d="M12 17h.01" />',
  briefcase: '<path d="M16 20V4a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16" /> <rect width="20" height="14" x="2" y="6" rx="2" />',
  check: '<path d="M20 6 9 17l-5-5" />',
  chevron: '<path d="m9 18 6-6-6-6" />',
  code: '<path d="m16 18 6-6-6-6" /> <path d="m8 6-6 6 6 6" />',
  copy: '<rect width="14" height="14" x="8" y="8" rx="2" ry="2" /> <path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2" />',
  download: '<path d="M12 15V3" /> <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" /> <path d="m7 10 5 5 5-5" />',
  file: '<path d="M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z" /> <path d="M14 2v5a1 1 0 0 0 1 1h5" />',
  filter: '<path d="M2 5h20" /> <path d="M6 12h12" /> <path d="M9 19h6" />',
  folder: '<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z" />',
  layers: '<path d="M12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83z" /> <path d="M2 12a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 12" /> <path d="M2 17a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 17" />',
  more: '<circle cx="12" cy="12" r="1" /> <circle cx="19" cy="12" r="1" /> <circle cx="5" cy="12" r="1" />',
  pencil: '<path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z" /> <path d="m15 5 4 4" />',
  pin: '<path d="M12 17v5" /> <path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z" />',
  pinOff: '<path d="M12 17v5" /> <path d="M15 9.34V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H7.89" /> <path d="m2 2 20 20" /> <path d="M9 9v1.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h11" />',
  refresh: '<path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8" /> <path d="M21 3v5h-5" /> <path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16" /> <path d="M8 16H3v5" />',
  search: '<path d="m21 21-4.34-4.34" /> <circle cx="11" cy="11" r="8" />',
  enter: '<path d="M20 4v7a4 4 0 0 1-4 4H4" /> <path d="m9 10-5 5 5 5" />',
  stop: '<rect width="18" height="18" x="3" y="3" rx="2" />',
  terminal: '<path d="m7 11 2-2-2-2" /> <path d="M11 13h4" /> <rect width="18" height="18" x="3" y="3" rx="2" ry="2" />',
  thumbDown: '<path d="M9 18.12 10 14H4.17a2 2 0 0 1-1.92-2.56l2.33-8A2 2 0 0 1 6.5 2H20a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-2.76a2 2 0 0 0-1.79 1.11L12 22a3.13 3.13 0 0 1-3-3.88Z" /> <path d="M17 14V2" />',
  thumbUp: '<path d="M15 5.88 14 10h5.83a2 2 0 0 1 1.92 2.56l-2.33 8A2 2 0 0 1 17.5 22H4a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h2.76a2 2 0 0 0 1.79-1.11L12 2a3.13 3.13 0 0 1 3 3.88Z" /> <path d="M7 10v12" />',
  volume: '<path d="M11 4.702a.705.705 0 0 0-1.203-.498L6.413 7.587A1.4 1.4 0 0 1 5.416 8H3a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2.416a1.4 1.4 0 0 1 .997.413l3.383 3.384A.705.705 0 0 0 11 19.298z" /> <path d="M16 9a5 5 0 0 1 0 6" /> <path d="M19.364 18.364a9 9 0 0 0 0-12.728" />',
  x: '<path d="M18 6 6 18" /> <path d="m6 6 12 12" />',
  plus: '<path d="M5 12h14" /> <path d="M12 5v14" />',
  play: '<polygon points="6 3 20 12 6 21 6 3" />',
  chevronsUpDown: '<path d="m7 15 5 5 5-5" /> <path d="m7 9 5-5 5 5" />',
  globe: '<circle cx="12" cy="12" r="10" /> <path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20" /> <path d="M2 12h20" />',
  fileCode: '<path d="M10 12.5 8 15l2 2.5" /> <path d="m14 12.5 2 2.5-2 2.5" /> <path d="M14 2v4a2 2 0 0 0 2 2h4" /> <path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7z" />',
  loader: '<path d="M21 12a9 9 0 1 1-6.219-8.56" />',
  cpu: '<rect width="16" height="16" x="4" y="4" rx="2" /> <rect width="6" height="6" x="9" y="9" rx="1" /> <path d="M15 2v2" /> <path d="M15 20v2" /> <path d="M2 15h2" /> <path d="M2 9h2" /> <path d="M20 15h2" /> <path d="M20 9h2" /> <path d="M9 2v2" /> <path d="M9 20v2" />',
  brain: '<path d="M12 5a3 3 0 1 0-5.997.125 4 4 0 0 0-2.526 5.77 4 4 0 0 0 .556 6.588A4 4 0 1 0 12 18Z" /> <path d="M12 5a3 3 0 1 1 5.997.125 4 4 0 0 1 2.526 5.77 4 4 0 0 1-.556 6.588A4 4 0 1 1 12 18Z" /> <path d="M15 13a4.5 4.5 0 0 1-3-4 4.5 4.5 0 0 1-3 4" />',
  minimize: '<path d="M4 14h6v6" /> <path d="M20 10h-6V4" /> <path d="m14 10 7-7" /> <path d="m3 21 7-7" />',
  image: '<rect width="18" height="18" x="3" y="3" rx="2" ry="2" /> <circle cx="9" cy="9" r="2" /> <path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21" />',
  wrapText: '<line x1="3" x2="21" y1="6" y2="6" /> <path d="M3 12h15a3 3 0 1 1 0 6h-4" /> <polyline points="16 16 14 18 16 20" /> <line x1="3" x2="10" y1="18" y2="18" />',
  folderOpen: '<path d="m6 14 1.5-2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.54 6a2 2 0 0 1-1.95 1.5H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H18a2 2 0 0 1 2 2v2" />',
  palette: '<circle cx="13.5" cy="6.5" r=".5" fill="currentColor" /><circle cx="17.5" cy="10.5" r=".5" fill="currentColor" /><circle cx="8.5" cy="7.5" r=".5" fill="currentColor" /><circle cx="6.5" cy="12.5" r=".5" fill="currentColor" /><path d="M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.926 0 1.648-.746 1.648-1.688 0-.437-.18-.835-.437-1.125-.29-.289-.438-.652-.438-1.125a1.64 1.64 0 0 1 1.668-1.668h1.996c3.051 0 5.555-2.503 5.555-5.554C21.965 6.012 17.461 2 12 2z" />',
  message: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />',
  shield: '<path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z" />',
  key: '<path d="m15.5 7.5 2.3 2.3a1 1 0 0 0 1.4 0l2.1-2.1a1 1 0 0 0 0-1.4L19 4" /><path d="m21 2-9.6 9.6" /><circle cx="7.5" cy="15.5" r="5.5" />',
  keyboard: '<path d="M10 8h.01" /><path d="M12 12h.01" /><path d="M14 8h.01" /><path d="M16 12h.01" /><path d="M18 8h.01" /><path d="M6 8h.01" /><path d="M7 16h10" /><path d="M8 12h.01" /><rect width="20" height="16" x="2" y="4" rx="2" />',
  clock: '<circle cx="12" cy="12" r="10" /><polyline points="12 6 12 12 16 14" />',
  checkCircle: '<circle cx="12" cy="12" r="9" /><path d="m9 12 2 2 4-4" />',
  bot: '<path d="M12 8V4H8" /><rect width="16" height="12" x="4" y="8" rx="2" /><path d="M2 14h2" /><path d="M20 14h2" /><path d="M15 13v2" /><path d="M9 13v2" />',
  externalLink: '<path d="M15 3h6v6" /><path d="M10 14 21 3" /><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />',
};

/* Version chaîne (pas un nœud DOM) — pour injecter une icône dans du HTML
   construit par concaténation/innerHTML (ex. markdownInline). icoSvg()
   reste la version DOM pour la construction programmatique habituelle. */
function icoSvgTexte(nom) {
  return '<svg viewBox="0 0 24 24" class="ico" aria-hidden="true">' + (SVG_ICOS[nom] || SVG_ICOS.x) + '</svg>';
}
function icoSvg(nom) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', 'ico');
  svg.setAttribute('aria-hidden', 'true');
  htmlInterne(svg, SVG_ICOS[nom] || SVG_ICOS.x);
  return svg;
}

/* v20261007 : la globale `messages` (référence « vers les messages de la
   conversation OUVERTE ») est SUPPRIMÉE — elle était écrite à deux endroits
   et jamais lue : les seules autres occurrences sont des `const messages`
   locaux. Une variable d'état qui n'est jamais lue est pire qu'absente : on
   croit que l'historique y passe, alors qu'il vit dans
   `conversations[].messages`. */
let occupe = false;
/* §8.7 (arrêt après une suite) : compteur de générations vivantes (une suite
   peut démarrer pendant que l'appelant rend la main) + demande d'arrêt
   posée pendant l'exécution d'une commande (aucun contrôleur à annuler à ce
   moment-là — enchainerApresExec consulte le drapeau avant de repartir). */
let generationsEnCours = 0;
let chaineInterrompue = false;
/* v20261007 (dj) : `verrouChaine` était déclaré AVEC `let` à l'INTÉRIEUR de
   genererReponse — donc dans une portée où ni `deverrouillerChaine()` ni le
   handler du bouton d'arrêt ne le voyaient. Le drapeau était posé à `true` au
   début de la chaîne et ne pouvait être remis à `false` que par la portée qui
   l'avait posé… laquelle ne le fait jamais. Conséquence : dès la première
   chaîne d'outils, `occupe` ne pouvait plus revenir à false et le bouton restait
   figé sur « Arrêter ». Le drapeau appartient à la session, pas à un appel. */
let verrouChaine = false;
/* v20261007 (dk) : une chaine d'outils est-elle en train de s'executer ?
   C'est le signal deterministe qui dit a la reconciliation du verrou qu'il faut
   le tenir encore — une commande peut durer plusieurs minutes, aucun delai
   raisonable ne pourrait servir de borne. */
let chaineOutilsEnCours = false;
/* v20261007 (dl) : quand l'utilisateur a demande l'arret, et a partir de quand. Sert
   au delai de securite : si le debaillement n'a pas eu lieu, on libere quand meme. */
let arretDemandeDepuis = 0;
/* 5 s : le debaillement normal d'un abort est mesure a ~1,2 s sur machine
   chargee ; au-dela, on considere que l abort ne reviendra pas. */
const ARRET_GRACE_MS = 5000;
let fichiersJoints = [];
/* v20260926a (pièces jointes) : contenu TEXTUEL lu côté navigateur à l'ajout
   du fichier, indexé par file_id. Non persisté (les conversations gardent
   file_id, name et des métadonnées d'affichage) : la lecture est donc valable
   pour la SESSION en cours, y compris après la purge des puces (envoyer) et
   pendant une régénération. */
const contenusFichiers = new Map();
const imagesFichiers = new Map();
function cacheRamBorne(map, cle, valeur, maxEntries) {
  if (map.has(cle)) map.delete(cle);
  map.set(cle, valeur);
  while (map.size > maxEntries) {
    const oldest = map.keys().next().value;
    map.delete(oldest);
  }
}
/* v20260922l (21) : true PENDANT un re-rendu complet de vue (changement de
   conversation) — l'observateur de pastille ignore ces mutations-là. */
let renduVueEnCours = false;

function tailleFichier(octets) {
  if (octets < 1024 * 1024) return Math.max(1, Math.round(octets / 1024)) + ' Ko';
  return (octets / (1024 * 1024)).toFixed(1) + ' Mo';
}

function extensionFichier(nom) {
  const base = String(nom || '').split(/[\\/]/).pop() || '';
  const point = base.lastIndexOf('.');
  if (point <= 0 || point === base.length - 1) return '';
  return base.slice(point + 1).toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 4).toUpperCase();
}

/* ---------- v9.5 — File Ingestion Layer : VRAI upload des fichiers ----------
   Les fichiers ne sont plus « cousus » dans le texte du message : ils sont
   envoyés au sidecar (POST /api/files, base64) qui détecte le vrai type
   (magic bytes), extrait le contenu (PDF, DOCX, XLSX, PPTX, CSV, JSON,
   code, archives, texte, binaire -> métadonnées), le découpe en segments
   (chunks) et l'indexe (registry SQLite). À l'envoi, seul le file_id part
   dans attachments[] — le moteur retrouve les segments pertinents de CE
   fichier et les injecte comme FILE_DATA (donnée NON FIABLE, règle 9). */
const API_FILES = '/api/files';
const MAX_FICHIERS = 10;             // borne serveur : FICHIER_MAX_ATTACHMENTS
/* v20260922l (17) : même borne que le sidecar (MAX_OCTETS_INGEST, 50 Mo).
   Contrôle AVANT lecture FileReader : un fichier trop gros ne gonfle plus la
   RAM en base64 (+33 %) pour récolter un 413 garanti. */
const MAX_OCTETS_CLIENT = 52428800; // 50 Mio (affiché « 50,0 Mo »)
/* v20260922l (20) : délai d'abandon pour les appels JSON rapides (sondes,
   état entraînement, purges). AbortSignal.timeout n'existe pas sur les
   vieux navigateurs -> repli sans signal (comportement historique). */
const PEUT_TIMEOUT = typeof AbortSignal === 'function' && typeof AbortSignal.timeout === 'function';
function delaiFetch(ms) { return PEUT_TIMEOUT ? AbortSignal.timeout(ms) : undefined; }
/* v20261007 : signal COMBINÉ (arrêt utilisateur + délai maximal) pour les
   appels LONGS. /api/chat n'avait AUCUNE borne : sur le stack réel, une
   passerelle qui suspend la réponse sans la fermer figeait l'interface
   jusqu'à 10-20 min (bornes shim : 600 s de cascade, 1 200 s par entrée en
   effort max) et seul le bouton ■ pouvait sauver la situation. 660 s =
   BUDGET_CASCADE shim (600 s) + 60 s de marge. Repli manuel si
   AbortSignal.any manque (navigateurs anciens). */
const DELAI_CHAT_MS = 1800000;
function signalCombine(ms, ...signaux) {
  const utiles = signaux.filter(Boolean);
  if (!PEUT_TIMEOUT) return utiles[0] || undefined;
  if (typeof AbortSignal.any === 'function') {
    try { return AbortSignal.any([...utiles, AbortSignal.timeout(ms)]); } catch (_) { /* repli */ }
  }
  if (!utiles.length) return AbortSignal.timeout(ms);
  /* Repli : on ne coupe que le délai (l'arrêt utilisateur passe déjà par le
     contrôleur du fetch appelant, qui reste prioritaire). */
  return utiles[0];
}
/* v20261007 : TABLE DES BORNES de l'agent local, une seule fois. Avant, six
   valeurs incohérentes circulaient sans documentation : exec-flux 90 s
   (client), 70 s (proxy Next), 60 s (agent), write 30 s, browser 30 s,
   read/grep 25 s (shim) — et le message d'erreur annonçait « 90 s » même quand
   la cause réelle était la borne de 25 s du shim. Ces durées sont les MOYENNES
   des trois couches (le client, plus long, ne coupe pas un agent lent) et le
   diagnostic cite la borne réellement franchie. */
const BORNES_AGENT = { exec: 300000, write: 60000, browser: 60000, lecture: 45000 };
/* v20261224 : jeton d'accès de l'agent local (obligatoire). Source unique :
   window.ATHENA_AGENT_TOKEN (jamais dans keys.js public !) ou la clé `agent`
   de localStorage.athena_api_keys. Utilisé pour la voie directe (HUD :3020). */
function jetonAgentLocal() {
  try { if (window.ATHENA_AGENT_TOKEN) return String(window.ATHENA_AGENT_TOKEN).trim(); } catch (_) {}
  try {
    const k = JSON.parse(localStorage.getItem('athena_api_keys') || '{}') || {};
    return String((k && k.agent) || '').trim();
  } catch (_) { return ''; }
}
/* v20261007 : helper UNIQUE pour tous les appels à l'agent local. Cinq `fetch`
   partaient sans `signal` ni timeout (/api/exec en mode probe, /api/write ×2,
   /api/browser, /api/read, /api/read de relecture) : sur une connexion
   acceptée mais muette (agent suspendu par le gestionnaire de fenêtres,
   garde en attente), la promesse ne se résolvait JAMAIS — bouton figé,
   occupe bloqué, aucun message d'erreur atteignable, et ■ sans effet (ces
   appels n'enregistraient aucun AbortController). Ici : borne + contrôleur
   enregistré dans __athenaCtrlsExec (donc annulable par ■) + retrait garanti. */
function appelAgent(chemin, options, ms) {
  const ctrl = new AbortController();
  const jeu = (window.__athenaCtrlsExec = window.__athenaCtrlsExec || new Set());
  jeu.add(ctrl);
  const init = Object.assign({}, options || {}, { signal: ctrl.signal });
  /* v20261224 : la voie Next relaie le jeton agent ; on l'ajoute s'il existe
     (sur Pages, le shim le pose de son côté). */
  {
    const jAppel = jetonAgentLocal();
    if (jAppel) {
      init.headers = Object.assign({}, init.headers || {});
      if (!init.headers['x-athena-token']) init.headers['x-athena-token'] = jAppel;
    }
  }
  const borne = ms || BORNES_AGENT.lecture;
  const minuterie = setTimeout(() => { try { ctrl.abort(); } catch (_) {} }, borne);
  /* v20261007 : on BUFFERISE le corps avant de rendre la main. La promesse
     `fetch` se résout à la réception des EN-TÊTES : le `.finally` levait donc
     le minuteur et retirait le contrôleur alors que le corps n'était pas
     encore lu. Un agent qui renvoyait les en-têtes puis se taisait laissait
     `.json()` pendre SANS FIN — precisely l'accroche que la borne annonce
     ("délai dépassé"), donc inopérante. Aucun appelant ne lit `.body` en
     flux (tous font `.json()` / `.text()`), on peut donc rendre une Response
     équivalente construite depuis le tampon. */
  return fetch(chemin, init)
    .then(async (r) => {
      const tampon = await r.arrayBuffer();
      const entetes = new Headers();
      r.headers.forEach((v, k) => entetes.set(k, v));
      /* 204/205/304 n'acceptent pas de corps : le constructeur lèverait. */
      const sansCorps = r.status === 204 || r.status === 205 || r.status === 304;
      /* Un statut hors 200-599 (1xx) est illegal pour `new Response`. */
      const statut = r.status >= 200 && r.status <= 599 ? r.status : 502;
      return new Response(sansCorps ? null : tampon, {
        status: statut,
        statusText: r.statusText || '',
        headers: entetes,
      });
    })
    .catch((e) => {
      if (e && e.name === 'AbortError') {
        const err = new Error('Délai dépassé (' + Math.round(borne / 1000)
          + ' s) — agent local lent ou bloqué.');
        err.delai = true;
        throw err;
      }
      throw e;
    })
    .finally(() => { clearTimeout(minuterie); jeu.delete(ctrl); });
}
/* v20261007 (di) — MINUTERIES DE FOND : UN SEUL POINT D'ARRÊT.
   Audit : 5 setInterval pour 3 clearInterval. Vérification une par une :
   - le minuteur de L4727 s'arrête tout seul quand son nœud quitte le DOM
     (`if (!det.isConnected) clearInterval(...)`) ;
   - les deux derniers (sonder 25 s, majBadgeContexte 5 s) étaient créés une
     fois au chargement et vivaient jusqu'à la fermeture de l'onglet. Ils ne
     s'accumulent pas — l'application n'a pas de démontage de vue, les IIFE ne
     tournent qu'une fois — mais ils continuaient de tourner sur un onglet en
     arrière-plan, et `majBadgeContexte` recalcule les compteurs de jetons
     toutes les 5 secondes pour rien quand le panneau est fermé.
   On les déclare dans un registre unique, mis en pause quand l'onglet devient
   invisible et détruit au `pagehide`. */
const tachesFond = new Set();
function tacheFond(fn, ms) {
  const t = { id: setInterval(fn, ms), fn, ms };
  tachesFond.add(t);
  return t;
}
function arreterTachesFond() {
  for (const t of tachesFond) { if (t.id) { clearInterval(t.id); t.id = 0; } }
}
function demarrerTachesFond() {
  for (const t of tachesFond) { if (!t.id) t.id = setInterval(t.fn, t.ms); }
}
document.addEventListener('visibilitychange', () => {
  if (document.hidden) arreterTachesFond();
  else demarrerTachesFond();
});
/* Ne PAS vider le registre ici : en restauration bfcache (retour arrière/avant),
   l'état JS survit mais pageshow ne recréerait pas les tâches — elles seraient
   perdues jusqu'au rechargement. On met seulement en pause, pageshow relance. */
window.addEventListener('pagehide', () => { arreterTachesFond(); });
window.addEventListener('pageshow', () => { demarrerTachesFond(); });

function fichierVersBase64(fichier) {
  return new Promise((resoudre, rejeter) => {
    const lecteur = new FileReader();
    lecteur.onerror = () => rejeter(lecteur.error);
    lecteur.onload = () => {
      const brut = String(lecteur.result || '');   // data:*/*;base64,XXXX
      resoudre(brut.slice(brut.indexOf(',') + 1));
    };
    lecteur.readAsDataURL(fichier);
  });
}
async function uploaderFichier(fichier) {
  const content_base64 = await fichierVersBase64(fichier);
  const r = await fetch(API_FILES, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ filename: fichier.name, content_base64 }),
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok && r.status !== 422) {
    throw new Error(d.erreur || 'upload impossible (' + r.status + ')');
  }
  /* v20260922j (bug 10) : « d.status || 'uploaded' » rendait un 422 en puce
     « … indexation » éternelle (état non terminal, jamais attachable). Seuls
     les états TERMINAUX (indexed/failed) sortent d'ici ; tout le reste est
     un échec explicite avec sa raison. */
  const indexe = d.status === 'indexed' || (r.ok && d.file_id && !d.status);
  return {
    file_id: d.file_id || null,
    name: d.filename || fichier.name,
    size: fichier.size,
    status: indexe ? 'indexed' : 'failed',
    chunks: d.chunks || 0,
    erreur: indexe ? null : (d.raison || d.erreur || (r.status === 422
      ? 'type de fichier non pris en charge'
      : 'échec du traitement (' + r.status + ')')),
  };
}
/* ---------- v20261007 (dz) — aperçu des images jointes ----------
   Trois règles, chacune pour une raison de sécurité concrète :

   1. LISTE BLANCHE de types, et le type DÉCLARÉ prime sur l'extension.
      Le refus porte d'abord sur SVG : un SVG est du XML qui peut porter du
      <script>. Un fichier nommé « dessin.svg » reste donc SANS vignette, même
      si le navigateur sait l'afficher. On ne se fie pas à un nom.
   2. PAS DE data: URL, PAS D'URL DISTANTE. L'aperçu vient d'un object URL
      fabriqué localement depuis le fichier déjà présent en mémoire. Rien
      n'est téléchargé : un simple glisser-déposer ne déclenche aucune
      requête sortante, donc ni pistage ni fuite d'adresse IP.
   3. TAILLE BORNÉE. Décoder une image de 40 Mo dans un <img> pour une
      vignette de 40 px est un déni de service que l'utilisateur s'inflige
      lui-même ; au-delà, on garde le nom.

   L'attribut alt porte le nom du fichier : une image sans alternative est
   invisible pour un lecteur d'écran. */
const TYPES_APERCU = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/avif': 'avif',
};
const OCTETS_APERCU_MAX = 8 * 1024 * 1024;
function tailleApercuAutorisee(octets) {
  return Number.isFinite(octets) && octets > 0 && octets <= OCTETS_APERCU_MAX;
}
function apercuImageSur(fichier) {
  if (!fichier || !fichier.apercu) return null;
  const type = String(fichier.type || '').toLowerCase();
  const cle = TYPES_APERCU[type];
  /* SVG et tout type inconnu sont exclus même s'ils COMMENCENT par image/. */
  if (!cle) return null;
  if (!tailleApercuAutorisee(fichier.size)) return null;
  return { url: fichier.apercu, extension: cle };
}
/* L'object URL tient laWhole image en mémoire tant qu'il n'est pas révoqué.
   Retirer la puce doit le libérer — sinon 40 pièces jointes gardent 40 images
   en mémoire jusqu'au rechargement de la page. */
function libererApercu(fichier) {
  if (fichier && fichier.apercu) {
    try { URL.revokeObjectURL(fichier.apercu); } catch (_) {}
    fichier.apercu = null;
  }
  if (fichier && fichier.apercuVideo) {
    try { URL.revokeObjectURL(fichier.apercuVideo); } catch (_) {}
    fichier.apercuVideo = null;
  }
}
/* Doublon extensionFichier supprimé (audit JS) — définition unique en tête de fichier. */

async function ajouterFichiers(liste) {
  for (const fichier of Array.from(liste || [])) {
    if (fichiersJoints.length >= MAX_FICHIERS) {
      boiteModale({ titre: 'Limite de pièces jointes',
        message: MAX_FICHIERS + ' fichiers maximum par message.',
        labelOk: 'OK', info: true }).catch(() => {});
      break;
    }
    /* v20260922l (17) : refus AVANT lecture — même borne que le serveur. */
    if (fichier.size > MAX_OCTETS_CLIENT) {
      boiteModale({ titre: 'Fichier trop volumineux',
        message: '« ' + fichier.name + ' » pèse ' + tailleFichier(fichier.size)
          + ' — la limite est de ' + tailleFichier(MAX_OCTETS_CLIENT) + ' par fichier.',
        labelOk: 'OK', info: true }).catch(() => {});
      continue;
    }
    /* puce immédiate (« … envoi »), avec aperçu visuel instantané pour photos & vidéos */
    const extInit = String(extensionFichier(fichier.name) || '').toLowerCase();
    const estImgInit = (fichier.type && fichier.type.indexOf('image/') === 0)
      || /^(png|jpe?g|gif|webp|bmp|avif|ico|svg)$/.test(extInit);
    const estVidInit = (fichier.type && fichier.type.indexOf('video/') === 0)
      || /^(mp4|webm|mov|mkv|avi|m4v|ogv)$/.test(extInit);
    let apercuInit = null;
    let apercuVideoInit = null;
    try {
      if (estImgInit && typeof URL !== 'undefined' && URL.createObjectURL) apercuInit = URL.createObjectURL(fichier);
      else if (estVidInit && typeof URL !== 'undefined' && URL.createObjectURL) apercuVideoInit = URL.createObjectURL(fichier);
    } catch (_) {}
    const attente = {
      name: fichier.name,
      size: fichier.size,
      type: fichier.type || '',
      status: 'uploading',
      chunks: 0,
      file_id: null,
      erreur: null,
      apercu: apercuInit,
      apercuVideo: apercuVideoInit,
    };
    fichiersJoints.push(attente);
    afficherFichiers(); majBouton();
    const texteLocal = await lireTexteSiPossible(fichier);
    let imageDataUrl = null;
    if (!texteLocal && fichier.type && fichier.type.indexOf('image/') === 0 && fichier.size <= 4 * 1024 * 1024) {
      imageDataUrl = await new Promise((resolve) => {
        try {
          const rdr = new FileReader();
          rdr.onload = () => resolve(typeof rdr.result === 'string' ? rdr.result : null);
          rdr.onerror = () => resolve(null);
          rdr.readAsDataURL(fichier);
        } catch (_) { resolve(null); }
      });
    }
    try {
      const up = await uploaderFichier(fichier);
      Object.assign(attente, up);
    } catch (e) {
      attente.status = 'failed';
      attente.erreur = (e && e.message) || 'transfert impossible';
    }
    /* Repli local garanti : si /api/files échoue (ex. sidecar hors ligne) mais que
       le fichier est lisible en texte ou image, on l'indexe localement pour que
       le modèle puisse TOUJOURS le lire. */
    if ((!attente.file_id || attente.status !== 'indexed') && (texteLocal || imageDataUrl)) {
      attente.file_id = attente.file_id || ('loc-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6));
      attente.status = 'indexed';
      attente.chunks = 1;
      attente.erreur = null;
    }
    if (attente.file_id) {
      if (texteLocal) {
        cacheRamBorne(contenusFichiers, attente.file_id, texteLocal, 20);
        if (typeof window !== 'undefined' && window.AthenaTauri && window.AthenaTauri.enabled && window.AthenaTauri.storage && window.AthenaTauri.storage.saveAttachment) {
          window.AthenaTauri.storage.saveAttachment(attente.file_id, texteLocal).catch(() => {});
        }
      }
      if (imageDataUrl) cacheRamBorne(imagesFichiers, attente.file_id, imageDataUrl, 12);
    }
    /* v20261007 (dz) : URL d'APERÇU pour les images.
       On fabrique un object URL depuis le File déjà en mémoire — jamais une
       data: URL (elle gonfle le DOM et le localStorage), jamais une URL
       distante (le navigateur irait chercher une ressource externe sur un
       simple glisser-déposer : c'est une fuite, et un vecteur de pistage).
       Liste blanche de types, et le type du FICHIER prime sur son extension :
       un « photo.png » qui contient du SVG se verrait sinon rendu comme une
       image alors que c'est du script. Voir apercuImageSur(). */
    if (fichier.type && fichier.type.indexOf('image/') === 0 && tailleApercuAutorisee(fichier.size)) {
      try { attente.apercu = URL.createObjectURL(fichier); } catch (_) { attente.apercu = null; }
    }
    /* v20260922j (bug 11) : retrait PENDANT l'upload -> le file_id n'est
       connu qu'ici : purge serveur différée ; la puce ne revient pas. */
    if (attente.abandonne) {
      if (attente.file_id) {
        fetch(API_FILES + '?id=' + attente.file_id, { method: 'DELETE', signal: delaiFetch(5000) }).catch(() => {});
      }
      const idx = fichiersJoints.indexOf(attente);
      if (idx >= 0) fichiersJoints.splice(idx, 1);
    }
    afficherFichiers(); majBouton();
  }
}
/* Seuls les fichiers INDEXÉS partent avec le message. Les métadonnées
   d'affichage restent locales : le schéma /api/chat ne conserve que
   file_id et name. */
function attachmentsEnvoyes() {
  return fichiersJoints
    .filter((f) => f.file_id && f.status === 'indexed')
    .map((f) => {
      const sortie = { file_id: f.file_id, name: f.name };
      if (Number.isFinite(f.size)) sortie.size = f.size;
      if (Number.isFinite(f.chunks)) sortie.chunks = f.chunks;
      if (f.status) sortie.status = f.status;
      return sortie;
    });
}
/* v9.5 : /chat-attache était une passerelle vers un proxy dédié — ce chemin
   n'existe plus côté Next (404) ni côté Pages (route retirée du shim le
   20261007, plus aucun client ne l'appelait). /api/chat accepte les pièces
   jointes (schéma + transmission au sidecar), on l'utilise donc TOUJOURS.
   v20261007 : la fonction ne prend plus d'argument — les deux appelants
   passaient `attachments` à une fonction sans paramètre (illusion de
   choix d'endpoint qui n'existait pas). */
function endpointChat() {
  return '/api/chat';
}
/* v20260926a (pièces jointes) : borne de lecture NAVIGATEUR (le serveur a sa
   propre borne de découpage/indexation). Au-delà, on lit le DÉBUT seul avec
   mention de troncature — jamais de « trop volumineux » sec pour un texte. */
const MAX_CONTENU_JOINT = 1000000;
const MAX_PIECES = 10;
/* v20261007 (coût) : le shim ne garde que 60 000 caractères au total
   (MAX_CONTENU_PIECES) et le schéma Next SUPPRIME le champ `contenu` : le
   client envoyait jusqu'à 10 × 1 Mo (soit ~10 Mo de JSON par requête) pour
   être tronqué à 60 ko. On plafonne donc au même budget que le shim. */
const BUDGET_CONTENU_PIECES = 240000;
const MAX_CONTENU_PIECE = 80000;
/* Lecture texte : on ne garde que ce qui ressemble vraiment à du texte — un
   PNG/PDF/DOCX décodé en UTF-8 contient des octets de contrôle et est rejeté. */
function lectureTexte(fichier) {
  return new Promise((resolve) => {
    try {
      const lecteur = new FileReader();
      lecteur.onload = () => resolve(typeof lecteur.result === 'string' ? lecteur.result : null);
      lecteur.onerror = () => resolve(null);
      lecteur.readAsText(fichier);
    } catch (e) { resolve(null); }
  });
}
function compteOctetsDeControle(texte) {
  let mauvais = 0;
  for (let i = 0; i < texte.length; i += 1) {
    const code = texte.charCodeAt(i);
    /* tabulation, LF et CR sont admis ; tout autre octet de contrôle = binaire */
    if (code < 32 && code !== 9 && code !== 10 && code !== 13) mauvais += 1;
  }
  return mauvais;
}
async function lireTexteSiPossible(fichier) {
  if (!fichier || fichier.size <= 0) return null;
  const tronque = fichier.size > MAX_CONTENU_JOINT;
  const source = tronque && typeof fichier.slice === 'function' ? fichier.slice(0, MAX_CONTENU_JOINT) : fichier;
  let texte = null;
  try {
    if (typeof source.arrayBuffer === 'function' && typeof TextDecoder === 'function') {
      const buf = new Uint8Array(await source.arrayBuffer());
      if (buf.length >= 2 && buf[0] === 0xFF && buf[1] === 0xFE) {
        texte = new TextDecoder('utf-16le').decode(buf.subarray(2));
      } else if (buf.length >= 2 && buf[0] === 0xFE && buf[1] === 0xFF) {
        texte = new TextDecoder('utf-16be').decode(buf.subarray(2));
      } else if ((/\.pdf$/i.test(fichier.name || '') || fichier.type === 'application/pdf') && buf.length > 4) {
        const latin = new TextDecoder('latin1').decode(buf);
        const matches = latin.match(/\((?:[^()\\]|\\.){2,400}\)/g) || [];
        const clean = matches
          .map((m) => m.slice(1, -1).replace(/\\n/g, '\n').replace(/\\r/g, '').replace(/\\([()\\])/g, '$1'))
          .filter((t) => /[A-Za-zÀ-ÿ0-9]{2}/.test(t) && compteOctetsDeControle(t) === 0);
        if (clean.length) texte = clean.join(' ').replace(/\s{2,}/g, ' ').trim();
      }
    }
  } catch (_) {}
  if (texte == null) {
    texte = await lectureTexte(source);
  }
  if (texte == null || !texte.length) return null;
  if (compteOctetsDeControle(texte) / texte.length > 0.03) return null;
  return tronque ? texte + '\n[…fichier volumineux : début seul transmis…]' : texte;
}
/* v20260926a : le contenu lu part UNIQUEMENT au moment de l'appel (jamais
   persisté avec la conversation — seuls file_id, name et des métadonnées
   d'affichage sont stockés). */
function enrichirPieces(pieces) {
  if (!pieces || !pieces.length) return [];
  /* v20261007 (coût) : budget GLOBAL de contenu, aligné sur le shim — le
     texte excédentaire était de toute façon tronqué côté moteur. */
  let restant = BUDGET_CONTENU_PIECES;
  return pieces.slice(0, MAX_PIECES).map((p) => {
    const piece = p || {};
    const sortie = { file_id: piece.file_id };
    if (piece.name) sortie.name = piece.name;
    const imgUrl = piece.file_id ? imagesFichiers.get(piece.file_id) : null;
    if (imgUrl) sortie.image_data_url = imgUrl;
    const contenu = piece.file_id ? contenusFichiers.get(piece.file_id) : null;
    if (contenu) {
      if (restant <= 0) sortie.contenu_tronque = 'budget de pièces atteint';
      else {
        const part = contenu.length > MAX_CONTENU_PIECE
          ? contenu.slice(0, MAX_CONTENU_PIECE) : contenu;
        sortie.contenu = part;
        restant -= part.length;
        if (part.length < contenu.length) sortie.contenu_tronque = true;
      }
    }
    return sortie;
  });
}
function majBouton() {
  // Pendant une génération, le bouton sert à ARRÊTER (il reste actif)
  const nbComments = (typeof window !== 'undefined' && window.AthenaComments && typeof window.AthenaComments.count === 'function')
    ? window.AthenaComments.count() : 0;
  btnEl.disabled = occupe ? false : (!saisieEl.value.trim() && fichiersJoints.length === 0 && nbComments === 0);
}
function afficherFichiers() {
  apercuFichiersEl.replaceChildren();
  const carteComp = apercuFichiersEl.closest ? apercuFichiersEl.closest('.composeur-carte') : null;
  if (carteComp) carteComp.classList.toggle('has-attachments', fichiersJoints.length > 0);
  try { if (typeof majLayoutComposeur === 'function') majLayoutComposeur(); } catch (_) {}
  fichiersJoints.forEach((fichier) => {
    const chip = document.createElement('div');
    chip.className = 'file-chip';
    if (fichier.status === 'failed') chip.classList.add('echec');
    const sansTexte = fichier.status === 'indexed' && fichier.file_id
      && !contenusFichiers.get(fichier.file_id);
    const image = apercuImageSur(fichier);
    const ext = String(extensionFichier(fichier.name) || '').toLowerCase();
    const details = [];
    if (ext) details.push(ext.toUpperCase());
    details.push(tailleFichier(fichier.size || 0));
    const resume = details.join(' · ');
    chip.title = fichier.name + ' · ' + resume
      + (sansTexte ? ' · sans texte lisible' : '')
      + (fichier.status === 'failed' && fichier.erreur ? ' · ' + fichier.erreur : '');

    const imgUrl = (image && image.url) || fichier.apercu || (fichier.file_id && imagesFichiers.get(fichier.file_id)) || null;
    const vidUrl = fichier.apercuVideo || null;
    if (imgUrl) {
      chip.classList.add('is-image');
      const vignette = document.createElement('img');
      vignette.className = 'att-img-full file-chip-image';
      vignette.src = imgUrl;
      vignette.alt = fichier.name;
      vignette.loading = 'lazy';
      vignette.decoding = 'async';
      chip.appendChild(vignette);
    } else if (vidUrl) {
      chip.classList.add('is-video');
      const vid = document.createElement('video');
      vid.className = 'att-img-full';
      vid.src = vidUrl + '#t=0.1';
      vid.muted = true;
      vid.playsInline = true;
      vid.preload = 'metadata';
      const playBadge = document.createElement('span');
      playBadge.className = 'att-video-play';
      playBadge.setAttribute('aria-hidden', 'true');
      playBadge.appendChild(icoSvg('play'));
      chip.append(vid, playBadge);
    } else {
      let badgeCls = 'att-ico-doc';
      let icoNom = 'file';
      if (ext === 'pdf') { badgeCls = 'att-ico-pdf'; icoNom = 'paperclip'; }
      else if (/^(xlsx?|csv|tsv|ods)$/.test(ext)) { badgeCls = 'att-ico-sheet'; icoNom = 'file'; }
      else if (/^(pptx?|key|odp)$/.test(ext)) { badgeCls = 'att-ico-slide'; icoNom = 'file'; }
      else if (/^(mp4|webm|mov|mkv|avi)$/.test(ext)) { badgeCls = 'att-ico-video'; icoNom = 'play'; }
      else if (/^(js|ts|tsx|jsx|py|json|html?|css|scss|sh|ps1|rs|go|c|cpp|h|java|sql|yml|yaml|toml|md)$/.test(ext)) {
        badgeCls = 'att-ico-code'; icoNom = 'fileCode';
      }
      const badge = document.createElement('span');
      badge.className = 'att-file-badge ' + badgeCls;
      badge.appendChild(icoSvg(icoNom));
      const nom = document.createElement('span');
      nom.className = 'att-card-name file-chip-name';
      nom.textContent = fichier.name;
      nom.title = fichier.name;
      chip.append(badge, nom);
    }

    const corps = document.createElement('div');
    corps.style.display = 'none';
    const retirer = document.createElement('button');
    retirer.type = 'button';
    retirer.className = 'file-chip-remove';
    retirer.setAttribute('aria-label', 'Retirer ' + fichier.name);
    retirer.appendChild(icoSvg('x'));
    retirer.addEventListener('click', () => {
      /* v20260922j (bug 11) : retrait pendant l'upload — file_id encore
         inconnu, aucun DELETE possible immédiatement. La puce est marquée
         « abandonnée » : la purge serveur aura lieu dès la fin du transfert
         (ajouterFichiers). indexOf évite tout splice sur index obsolète. */
      fichier.abandonne = true;
      const idx = fichiersJoints.indexOf(fichier);
      if (idx >= 0) fichiersJoints.splice(idx, 1);
      /* v20261007 (dz) : libérer l'object URL de la vignette. Sans ça, chaque
         image retirée reste en mémoire jusqu'au rechargement. */
      libererApercu(fichier);
      if (fichier.file_id) {
        fetch(API_FILES + '?id=' + fichier.file_id, { method: 'DELETE', signal: delaiFetch(5000) }).catch(() => {});
      }
      afficherFichiers();
      majBouton();
    });
    chip.append(retirer);
    apercuFichiersEl.appendChild(chip);
  });
}

function afficherVue(titre, description, contenu) {
  msgsEl.replaceChildren();
  const vue = document.createElement('section');
  vue.className = 'workspace-view';
  const h = document.createElement('h2');
  h.textContent = titre;
  const p = document.createElement('p');
  p.textContent = description;
  vue.append(h, p);
  if (contenu) vue.appendChild(contenu);
  msgsEl.appendChild(vue);
}

/* ---------- Journal agent (URL conservée pour diagnostic) ---------- */
const URL_JOURNAL_AGENT = 'http://127.0.0.1:3020/journal?limit=200';

/* ---------- Conversations persistées (localStorage) ---------- */
const CLE_CONVOS = 'chat-conversations';
const CLE_COURANTE = 'chat-conversation-courante';
const MAX_CONVOS_UI = 50;

function chargerStockage(nom, defaut) {
  if (typeof window !== 'undefined' && window.AthenaConvoStore) return window.AthenaConvoStore.chargerStockage(nom, defaut);
  try {
    const v = JSON.parse(localStorage.getItem(nom) || 'null');
    return v ?? defaut;
  } catch { return defaut; }
}
function creerConversation() {
  if (typeof window !== 'undefined' && window.AthenaConvoStore) return window.AthenaConvoStore.creerConversation();
  return { id: 'c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
           titre: 'Nouvelle discussion', messages: [], maj: Date.now() };
}
let conversations = chargerStockage(CLE_CONVOS, []);
let idConversation = chargerStockage(CLE_COURANTE, null);
if (typeof window !== 'undefined' && window.AthenaConvoStore) {
  conversations = window.AthenaConvoStore.normaliserConversations(conversations);
} else {
  if (!Array.isArray(conversations)) conversations = [];
  conversations = conversations
    .filter((c) => c && typeof c === 'object' && typeof c.id === 'string' && c.id)
    .map((c) => ({
      ...c,
      titre: typeof c.titre === 'string' && c.titre ? c.titre : 'Nouvelle discussion',
      messages: Array.isArray(c.messages)
        ? c.messages.filter((m) => m && typeof m === 'object' && typeof m.content === 'string')
        : [],
      maj: typeof c.maj === 'number' && Number.isFinite(c.maj) ? c.maj : Date.now(),
    }));
  if (conversations.length === 0) conversations = [creerConversation()];
}
if (!conversations.some((c) => c.id === idConversation)) idConversation = conversations[0].id;

/* Dossier de travail actif pour la conversation ouverte (sinon réglage global). */
function dossierActif() {
  try {
    const c = (typeof conversationOuverte === 'function') ? conversationOuverte() : null;
    if (c && typeof c.dossier === 'string' && c.dossier.trim()) return c.dossier.trim();
  } catch (_) {}
  return (typeof preferences !== 'undefined' && preferences && preferences.dossierTravail) ? String(preferences.dossierTravail).trim() : '';
}

const CLE_DOSSIERS_RECENTS = 'athena_recent_folders';
function lireDossiersRecents() {
  if (typeof window !== 'undefined' && window.AthenaConvoStore) return window.AthenaConvoStore.lireDossiersRecents(CLE_DOSSIERS_RECENTS);
  try {
    const arr = JSON.parse(localStorage.getItem(CLE_DOSSIERS_RECENTS) || '[]');
    return Array.isArray(arr) ? arr.filter((x) => typeof x === 'string' && x.trim()) : [];
  } catch (_) { return []; }
}
function memoriserDossierRecent(chemin) {
  if (typeof window !== 'undefined' && window.AthenaConvoStore) {
    window.AthenaConvoStore.memoriserDossierRecent(CLE_DOSSIERS_RECENTS, chemin, 8);
    return;
  }
  const c = String(chemin || '').trim();
  if (!c) return;
  const liste = [c, ...lireDossiersRecents().filter((x) => x.toLowerCase() !== c.toLowerCase())].slice(0, 8);
  try { localStorage.setItem(CLE_DOSSIERS_RECENTS, JSON.stringify(liste)); } catch (_) {}
}
function appliquerDossierConversation(choisi) {
  const c = conversationOuverte();
  if (!c) return;
  c.dossier = String(choisi || '').trim();
  if (c.dossier) memoriserDossierRecent(c.dossier);
  c.maj = Date.now();
  sauverConversations();
  majBoutonDossierConvo();
  if (typeof preferences !== 'undefined' && preferences) {
    preferences.dossierTravail = c.dossier || '';
    try { sauverPreferences(); } catch (_) {}
  }
  try { window.dispatchEvent(new CustomEvent('athena:folder-changed', { detail: c.dossier })); } catch (_) {}
  if (c.dossier && typeof window !== 'undefined' && window.AthenaHarness && typeof window.AthenaHarness.rafraichirRepoMap === 'function') {
    window.AthenaHarness.rafraichirRepoMap(c.dossier, true);
  }
  if (typeof rafraichirArbreFichiersSiOuvert === 'function') rafraichirArbreFichiersSiOuvert();
  notifier(c.dossier ? ('Dossier actif : ' + c.dossier) : 'Dossier réinitialisé');
}
function rendreHudDossiers() {
  const pan = document.getElementById('hud-dossiers');
  if (!pan) return;
  pan.replaceChildren();
  const titre = document.createElement('div');
  titre.className = 'hud-dossiers-titre';
  titre.textContent = 'Dossiers locaux';
  pan.appendChild(titre);
  const actif = dossierActif();
  const recents = lireDossiersRecents();
  if (actif && !recents.some((x) => x.toLowerCase() === actif.toLowerCase())) recents.unshift(actif);
  for (const dir of recents) {
    const row = document.createElement('button');
    row.type = 'button';
    row.className = 'hud-dossier-item' + (actif && dir.toLowerCase() === actif.toLowerCase() ? ' actif' : '');
    const norm = dir.replace(/\\/g, '/').replace(/\/+$/, '');
    const parts = norm.split('/');
    const nom = parts.pop() || norm;
    const parent = parts.slice(-2).join('/') + (parts.length ? '/' : '');
    const pathEl = document.createElement('span');
    pathEl.className = 'hud-dossier-path';
    const spPar = document.createElement('span');
    spPar.className = 'hud-dossier-parent';
    spPar.textContent = parent;
    const spNom = document.createElement('span');
    spNom.className = 'hud-dossier-nom';
    spNom.textContent = nom;
    pathEl.append(spPar, spNom);
    row.append(icoSvg('folder'), pathEl);
    row.title = dir;
    row.addEventListener('click', () => {
      appliquerDossierConversation(dir);
      pan.hidden = true;
      const b = document.getElementById('btn-dossiers-locaux');
      if (b) b.setAttribute('aria-expanded', 'false');
    });
    const wrapRow = document.createElement('div');
    wrapRow.className = 'hud-dossier-row';
    const btnExt = document.createElement('button');
    btnExt.type = 'button';
    btnExt.className = 'hud-dossier-ext';
    btnExt.title = 'Ouvrir dans l’Explorateur Windows';
    btnExt.setAttribute('aria-label', 'Ouvrir dans l’Explorateur Windows');
    btnExt.appendChild(icoSvg('externalLink'));
    btnExt.addEventListener('click', (ev) => {
      ev.stopPropagation();
      fetch('/api/folder-pick', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'open', dossier: dir }),
      }).catch(() => {});
    });
    wrapRow.append(row, btnExt);
    pan.appendChild(wrapRow);
  }
  const sep = document.createElement('div');
  sep.className = 'hud-dossier-sep';
  pan.appendChild(sep);
  const btnAdd = document.createElement('button');
  btnAdd.type = 'button';
  btnAdd.className = 'hud-dossier-item';
  const spAdd = document.createElement('span');
  spAdd.className = 'hud-dossier-nom';
  spAdd.textContent = 'Ouvrir un dossier…';
  btnAdd.append(icoSvg('plus'), spAdd);
  btnAdd.addEventListener('click', () => {
    pan.hidden = true;
    const b = document.getElementById('btn-dossiers-locaux');
    if (b) b.setAttribute('aria-expanded', 'false');
    choisirDossierConversation();
  });
  pan.appendChild(btnAdd);
}
function majBoutonDossierConvo() {
  const d = dossierActif();
  const nom = d ? (d.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || d) : 'Dossier';

  const barNom = document.getElementById('dossier-barre-nom');
  if (barNom) barNom.textContent = nom;
}

async function choisirDossierConversation() {
  const c = conversationOuverte();
  if (!c) return;
  let choisi = '';
  try {
    const r = await fetch('/api/folder-pick', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ initial: dossierActif() || '' }) });
    const d = await r.json().catch(() => ({}));
    if (d && d.ok && d.dossier) choisi = String(d.dossier).trim();
    else if (d && d.annule) return;
  } catch (_) {}
  if (!choisi) {
    const saisi = window.prompt('Chemin complet du dossier sur le PC :', c.dossier || '');
    if (saisi == null) return;
    choisi = saisi.trim();
  }
  appliquerDossierConversation(choisi);
}

/* Ouvre directement un fichier dans la vue Code / Aperçu HTML intégré. */
function conversationOuverte() {
  return conversations.find((c) => c.id === idConversation) || conversations[0];
}
let quotaAverti = false;
/* v20261007 (persistance) : la sauvegarde est SYNCHRONE par défaut (un message
   perdu à cause d'un crash dans les 400 ms suivantes serait inacceptable).
   Le chemin qui l'appelait 120 fois par tour — la trace de chaque commande —
   passe en DIFFÉRÉ (400 ms d'inactivité) : c'est là que se concentrait le
   coût (JSON.stringify de 50 conversations × 400 messages, à chaque commande).
   Vidanges forcées : `visibilitychange` (verrouillage d'écran) et `pagehide`. */
let sauvegardeDifferee = null;
function sauverConversations(differe) {
  if (!differe) return sauverConversations.main();
  if (sauvegardeDifferee) return undefined;
  const programmatic = typeof requestIdleCallback === 'function';
  sauvegardeDifferee = (programmatic ? requestIdleCallback : setTimeout)(() => {
    sauvegardeDifferee = null;
    sauverConversations.main();
  }, programmatic ? { timeout: 1200 } : 400);
  return undefined;
}
sauverConversations.main = function () {
  if (sauvegardeDifferee) {
    if (typeof cancelIdleCallback === 'function') { try { cancelIdleCallback(sauvegardeDifferee); } catch (_) {} }
    else clearTimeout(sauvegardeDifferee);
    sauvegardeDifferee = null;
  }
  /* v20261007 : ÉCRITURE ATOMIQUE. Deux setItem successifs laissaient un
     état incohérent si le second échouait (quota atteint entre les deux) :
     l'historique était à jour mais `CLE_COURANTE` retombait sur l'ancienne
     valeur → au F5 l'utilisateur rouvrait une AUTRE discussion. On écrit
     d'abord la conversation courante, puis l'historique : si le quota échoue,
     c'est l'historique qui manque, pas le pointeur. */
  /* Capacit�� maximale respectée en suivant l'ORDRE D'AFFICHAGE : les
     conversations épinglées (tête de liste) ne sont jamais les premières
     sacrifiées si la limite est atteinte. */
  if (typeof window !== 'undefined' && window.AthenaConvoStore) {
    const resP = window.AthenaConvoStore.persisterConversations({
      cleCourante: CLE_COURANTE,
      cleConvos: CLE_CONVOS,
      idConversation,
      convosTries: trierPourAffichage(),
      maxConvos: MAX_CONVOS_UI,
    });
    if (resP.victimes.length) {
      conversations = conversations.filter((c) => !resP.victimes.includes(c.id));
      try { rendreConversations(); } catch { /* DOM pas prêt */ }
    }
    if (resP.ok) { quotaAverti = false; return; }
    const bandeauExistant = document.getElementById('bandeau-stockage');
    if (bandeauExistant) bandeauExistant.hidden = false;
    if (!quotaAverti) {
      quotaAverti = true;
      try { afficherBandeauStockage(); } catch {}
    }
    return;
  }
  const ecrire = (convos) => {
    const serialized = JSON.stringify(convos);
    localStorage.setItem(CLE_COURANTE, JSON.stringify(idConversation));
    localStorage.setItem(CLE_CONVOS, serialized);
    if (typeof window !== 'undefined' && window.AthenaTauri && window.AthenaTauri.enabled && window.AthenaTauri.storage) {
      window.AthenaTauri.storage.saveConversations(serialized).catch(() => {});
    }
  };
  let garde = trierPourAffichage().slice(0, MAX_CONVOS_UI);
  try {
    ecrire(garde);
    quotaAverti = false;
  } catch (e) {
    /* v20260922l (18) : QuotaExceeded n'est plus un silence total — on
       réessaie en sacrifiant les plus vieilles conversations NON épinglées
       (l'ouverte est toujours conservée) ; en dernier recours, une alerte
       UNIQUE prévient que la persistance est saturée.
       v20260926d (kimi) : les victimes sont AUSSI retirées de `conversations`
       (pas seulement de la copie `garde`) — sinon elles revenaient à la
       sauvegarde suivante (échec en boucle) puis disparaissaient au
       rechargement. */
    const victimes = [];
    let ecritOk = false;
    while (garde.length > 1) {
      const victime = garde
        .map((c, i) => ({ c, i }))
        .filter((x) => !x.c.epingle && x.c.id !== idConversation)
        .sort((a, b) => a.c.maj - b.c.maj)[0];
      if (!victime) break;
      victimes.push(victime.c.id);
      garde.splice(victime.i, 1);
      try { ecrire(garde); quotaAverti = false; ecritOk = true; break; } catch { /* on continue d'élaguer */ }
    }
    if (victimes.length) {
      conversations = conversations.filter((c) => !victimes.includes(c.id));
      try { rendreConversations(); } catch { /* DOM pas prêt (sauvegarde précoce) */ }
    }
    if (ecritOk) return;
    /* v20260926d : le bandeau masqué à la main réapparaît à l'échec suivant
       (son titre le promettait déjà). */
    const bandeauExistant = document.getElementById('bandeau-stockage');
    if (bandeauExistant) bandeauExistant.hidden = false;
    if (!quotaAverti) {
      quotaAverti = true;
      try {
        afficherBandeauStockage();
      } catch { /* toast pas encore prêt (sauvegarde très précoce) */ }
    }
  }
};
/* Vidanges FORCÉES de la sauvegarde différée (sans elles, les 400 ms
   d'inactivité perdraient le dernier tour sur un verrouillage d'écran ou une
   fermeture d'onglet). */
if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { try { sauverConversations('immediat'); } catch (_) {} }
  });
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('pagehide', () => { try { sauverConversations('immediat'); } catch (_) {} });
  }
}

/* Bandeau PERSISTANT (role=alert) tant que le stockage reste saturé —
   un toast 6 s était le seul avertissement et pouvait être manqué. */
function afficherBandeauStockage() {
  if (document.getElementById('bandeau-stockage')) return;
  const shell = document.querySelector('.chat-shell');
  if (!shell) return;
  const b = document.createElement('div');
  b.id = 'bandeau-stockage';
  b.className = 'bandeau-persistant';
  b.setAttribute('role', 'alert');
  const msg = document.createElement('span');
  msg.textContent = 'Stockage local saturé : les nouveaux messages ne seront plus sauvegardés. Exportez vos conversations.';
  b.appendChild(msg);
  const actions = document.createElement('span');
  actions.className = 'bandeau-actions';
  const btnExport = document.createElement('button');
  btnExport.type = 'button';
  btnExport.textContent = 'Exporter (Alt+E)';
  btnExport.addEventListener('click', () => {
    exporterToutesConversations();
  });
  actions.appendChild(btnExport);
  const btnClose = document.createElement('button');
  btnClose.type = 'button';
  btnClose.textContent = 'Masquer';
  btnClose.title = 'Masquer cet avertissement (réapparaîtra si le stockage reste plein)';
  btnClose.addEventListener('click', () => { b.hidden = true; });
  actions.appendChild(btnClose);
  b.appendChild(actions);
  shell.insertBefore(b, shell.firstChild);
}

/* v20260922l (19) : synchronisation inter-onglets — localStorage est PARTAGÉ
   par origine : quand un autre onglet écrit (nouvelle conversation, message,
   renommage), celui-ci recharge et réaffiche. AUCUNE écriture ici (sinon
   rebouclage des events entre onglets) ; et rien du tout pendant une
   génération (occupe) pour ne pas casser l'état en cours. */
window.addEventListener('storage', (e) => {
  if (e.key !== CLE_CONVOS || occupe) return;
  const convos = chargerStockage(CLE_CONVOS, null);
  if (!Array.isArray(convos) || convos.length === 0) return;
  conversations = convos
    .filter((c) => c && typeof c === 'object' && typeof c.id === 'string' && c.id)
    .map((c) => ({
      ...c,
      titre: typeof c.titre === 'string' && c.titre ? c.titre : 'Nouvelle discussion',
      messages: Array.isArray(c.messages)
        ? c.messages.filter((m) => m && typeof m === 'object' && typeof m.content === 'string')
        : [],
      maj: typeof c.maj === 'number' && Number.isFinite(c.maj) ? c.maj : Date.now(),
    }));
  if (conversations.length === 0) conversations = [creerConversation()];
  if (!conversations.some((c) => c.id === idConversation)) {
    idConversation = chargerStockage(CLE_COURANTE, conversations[0].id);
  }
  if (!conversations.some((c) => c.id === idConversation)) idConversation = conversations[0].id;
  const c = conversationOuverte();
  renduVueEnCours = true;             // re-rendu ≠ nouvelles réponses
  try {
    msgsEl.replaceChildren();
    if (c.messages.length === 0) exemplesInitiaux();
    else c.messages.forEach((m) => {
      try {
        bulle(m.role === 'user' ? 'user' : 'assistant', m.content, m.outil, { verification: m.verification, rag: m.rag, raisonnement: m.raisonnement, attachments: m.attachments || null, traces: m.traces || null });
      } catch { bulle('assistant', '(message non affiché — erreur de rejeu)'); }
    });
    rendreConversations();
  } finally {
    /* l'observateur tourne en microtask : le reset passe par un macrotask */
    setTimeout(() => { renduVueEnCours = false; }, 0);
  }
  try { notifier('Conversations mises à jour dans un autre onglet.'); } catch { /* toast pas prêt */ }
});
/* Les aperçus (titre sidebar + extrait) ne montrent jamais de Markdown brut
   (ex. « ```athena-file… » affiché tel quel dans la liste). */
function nettoyerApercu(texte) {
  let t = String(texte || '');
    t = t.replace(/```\s*athena-file\s+([^\n`]+)[\s\S]*?(?:```|$)/gi, '[fichier : $1]');
    t = t.replace(/```\s*athena-browser\b[\s\S]*?(?:```|$)/gi, '[navigateur]');
    t = t.replace(/```\s*athena-exec\b[\s\S]*?(?:```|$)/gi, '[commande]');
  t = t.replace(/```/g, '');
  t = t.replace(/^\s*(#{1,6}\s+|>+\s*|[-*•]\s+|\d+[.)]\s+)/gm, '');
  return t.replace(/\s+/g, ' ').trim();
}
function titreDepuis(texte) {
  const premiereLigne = nettoyerApercu((texte || '').split('\n')[0]).trim();
  if (!premiereLigne) return 'Nouvelle discussion';
  return premiereLigne.length > 30 ? premiereLigne.slice(0, 30) + '…' : premiereLigne;
}
/* Aperçu sobre sous le titre (2e ligne de la conversation) + heure. */
function apercuConversation(c) {
  /* v1.2 : les messages _exec (journal technique des commandes, poussé pour
     le modèle) ne doivent JAMAIS apparaître pour l'humain — avant, la
     sidebar affichait « Vous : Commande(s) exécutée(s)… » comme dernière
     activité, masquant la vraie réponse. */
  const dernier = [...(c.messages || [])].reverse().find((m) => m && !m._exec && m.content && String(m.content).trim());
  if (!dernier) return 'Conversation vide';
  const t = nettoyerApercu(dernier.content);
  return (dernier.role === 'user' ? 'Vous : ' : '') + (t.length > 72 ? t.slice(0, 72) + '…' : t);
}
/* Ordre d'affichage des conversations : épinglées d'abord (tête de liste),
   activité récente au sein de chaque groupe. Source unique partagée par le
   rendu de la liste, le renommage (correspondance index DOM) et la sauvegarde. */
function trierPourAffichage() {
  return [...conversations].sort((a, b) =>
    (Number(Boolean(b.epingle)) - Number(Boolean(a.epingle))) || (b.maj - a.maj));
}
function majTitreConversation() {
  const c = conversationOuverte();
  if (titreConversationEl && c) titreConversationEl.textContent = c.titre;
}
function rendreConversations() {
  majTitreConversation();
  if (!listeConversationsEl) return;
  listeConversationsEl.replaceChildren();
  trierPourAffichage().forEach((c) => {
    const ligne = document.createElement('div');
    ligne.className = 'convo-ligne' + (c.epingle ? ' epinglee' : '');
    ligne.dataset.convoId = c.id;
    const bouton = document.createElement('button');
    bouton.type = 'button';
    bouton.className = 'side-item conversation-item' + (c.id === idConversation ? ' active' : '');
    bouton.title = c.titre;
    const l1 = document.createElement('span');
    l1.className = 'side-item-l1';
    if (c.epingle) l1.appendChild(icoSvg('pin'));
    const libelle = document.createElement('span');
    libelle.className = 'side-item-label';
    libelle.textContent = c.titre;
    l1.appendChild(libelle);
    bouton.append(l1);
    bouton.addEventListener('click', () => ouvrirConversation(c.id));
    /* v20261007 (dr) : les quatre boutons d'action d'une ligne sont regroupés
       derrière UN bouton « trois points ». Avant, chaque ligne portait quatre
       cibles cliquables qui apparaissaient au survol : quatre zones mortelles
       dans une barre latérale étroite, et quatre onglets de lecture d'un coup.

       Les classes des actions sont CONSERVÉES (.convo-renommer, .convo-export,
       .convo-suppr, .convo-epingle) : la délégation existante qui traite le
       renommage continue de viser .convo-renommer sans avoir à être touchée. */
    const actions = document.createElement('div');
    actions.className = 'convo-actions';
    actions.hidden = true;
    actions.setAttribute('role', 'menu');
    actions.setAttribute('aria-label', 'Actions pour « ' + c.titre + ' »');
    const renommer = document.createElement('button');
    renommer.type = 'button';
    renommer.className = 'convo-renommer';
    renommer.appendChild(icoSvg('pencil'));
    renommer.title = 'Renommer';
    renommer.setAttribute('role', 'menuitem');
    renommer.setAttribute('aria-label', 'Renommer « ' + c.titre + ' »');
    const exportBtn = document.createElement('button');
    exportBtn.type = 'button';
    exportBtn.className = 'convo-export';
    exportBtn.appendChild(icoSvg('download'));
    exportBtn.title = 'Exporter en Markdown';
    exportBtn.setAttribute('role', 'menuitem');
    exportBtn.setAttribute('aria-label', 'Exporter « ' + c.titre + ' » en Markdown');
    exportBtn.addEventListener('click', (e) => { e.stopPropagation(); fermerMenusConvo(); exporterConversation(c.id); });
    const suppr = document.createElement('button');
    suppr.type = 'button';
    suppr.className = 'convo-suppr';
    suppr.appendChild(icoSvg('x'));
    suppr.setAttribute('role', 'menuitem');
    suppr.setAttribute('aria-label', 'Supprimer « ' + c.titre + ' »');
    suppr.title = 'Supprimer';
    suppr.addEventListener('click', (e) => { e.stopPropagation(); fermerMenusConvo(); supprimerConversation(c.id); });
    const epingle = document.createElement('button');
    epingle.type = 'button';
    epingle.className = 'convo-epingle';
    epingle.appendChild(icoSvg(c.epingle ? 'pinOff' : 'pin'));
    epingle.title = c.epingle ? 'Désépingler' : 'Épingler en haut';
    epingle.setAttribute('role', 'menuitem');
    epingle.setAttribute('aria-label', (c.epingle ? 'Désépingler « ' : 'Épingler « ') + c.titre + ' »');
    epingle.addEventListener('click', (e) => { e.stopPropagation(); fermerMenusConvo(); basculerEpingle(c.id); });
    /* v20261007 (dw) : chaque action porte son ÉTIQUETTE. Les titles et
       aria-labels restent, mais un panneau d'icônes seules obligeait à deviner
       laquelle est laquelle — et rien n'était lisible au doigt. */
    const etiquette = (texte) => {
      const e = document.createElement('span');
      e.className = 'convo-action-nom';
      e.textContent = texte;
      return e;
    };
    renommer.appendChild(etiquette('Renommer'));
    exportBtn.appendChild(etiquette('Exporter'));
    epingle.appendChild(etiquette(c.epingle ? 'Désépingler' : 'Épingler'));
    suppr.appendChild(etiquette('Supprimer'));
    actions.append(renommer, exportBtn, epingle, suppr);
    actions.setAttribute('data-orientation', 'verticale');
    const menu = document.createElement('button');
    menu.type = 'button';
    menu.className = 'convo-menu';
    menu.appendChild(icoSvg('more'));
    menu.title = 'Actions';
    menu.setAttribute('aria-haspopup', 'menu');
    menu.setAttribute('aria-expanded', 'false');
    menu.setAttribute('aria-label', 'Actions pour « ' + c.titre + ' »');
    menu.addEventListener('click', (e) => { e.stopPropagation(); basculerMenuConvo(ligne, menu, actions); });
    ligne.append(bouton, menu, actions);
    listeConversationsEl.appendChild(ligne);
  });
  majRechercheConversations();
  /* La section Projets vit sur les mêmes données (épinglées) — un seul
     point de re-rendu pour éviter toute dérive entre les deux listes. */
  /* v20261007 (dq) : plus de rendu latéral — la vue #nav-projets, elle, tient. */
}

/* Recherche de conversations (filtrage local instantané, insensible à la
   casse et aux accents). Le champ n'apparaît qu'à partir de 2 conversations.
   v8.11 : recherche PLEIN TEXTE — une conversation dont un MESSAGE contient
   la requête reste visible avec un extrait sobre sous le titre (le rôle de
   l'auteur est indiqué). Les accents décomposés par NFD décalent les indices :
   la position brute est retrouvée via une table de correspondance. */
const rechercheConversationsEl = $('recherche-conversations');
function normaliserRecherche(s) {
  return (s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}
function extraitDepuisMessage(m, q) {
  /* v1.2 : pas de recherche dans le journal technique _exec. */
  if (m && m._exec) return null;
  const brut = String(m.content || '').replace(/\s+/g, ' ').trim();
  if (!brut) return null;
  const norm = normaliserRecherche(brut);
  if (!norm.includes(q)) return null;
  const map = [];
  let forme = '';
  for (let i = 0; i < brut.length; i++) {
    const f = normaliserRecherche(brut[i]);
    for (let j = 0; j < f.length; j++) map.push(i);
    forme += f;
  }
  const idx = forme.indexOf(q);
  const debut = map[idx] ?? 0;
  const fin = (map[Math.min(idx + q.length - 1, map.length - 1)] ?? brut.length - 1) + 1;
  const rayon = 36;
  const s = Math.max(0, debut - rayon);
  const e = Math.min(brut.length, fin + rayon);
  return (s > 0 ? '… ' : '') + brut.slice(s, e) + (e < brut.length ? ' …' : '');
}
function extraitConversation(c, q) {
  for (const m of c.messages) {
    const extrait = extraitDepuisMessage(m, q);
    if (extrait) return (m.role === 'user' ? 'Vous : ' : 'Assistant : ') + extrait;
  }
  return '';
}
function filtrerConversations() {
  if (!rechercheConversationsEl || !listeConversationsEl) return;
  const q = normaliserRecherche(rechercheConversationsEl.value.trim());
  let visibles = 0;
  listeConversationsEl.querySelectorAll('.convo-ligne').forEach((ligne) => {
    const c = conversations.find((x) => x.id === ligne.dataset.convoId);
    const label = ligne.querySelector('.side-item-label');
    const texte = normaliserRecherche(label ? label.textContent : '');
    const corresTitre = q !== '' && texte.includes(q);
    let extrait = '';
    if (q.length >= 2 && c) extrait = extraitConversation(c, q);
    ligne.hidden = q !== '' && !corresTitre && !extrait;
    if (!ligne.hidden) visibles++;
    const el = ligne.querySelector('.convo-extrait');
    const horloge = ligne.querySelector('.convo-h');
    if (el) {
      if (extrait) { el.textContent = extrait; el.hidden = false; if (horloge) horloge.hidden = true; }
      else {
        el.textContent = c ? apercuConversation(c) : '';
        el.hidden = false;
        if (horloge) { horloge.hidden = q !== ''; }
      }
    }
  });
  const aucun = document.getElementById('aucun-resultat');
  if (aucun) aucun.hidden = !(q !== '' && visibles === 0);
}
function majRechercheConversations() {
  if (!rechercheConversationsEl) return;
  /* v20260922j (bug 6) : champ masqué (< 2 convos) mais requête encore
     active -> sidebar « brickée » (lignes masquées, aucun moyen d'effacer).
     La requête est réinitialisée en même temps que le masquage. */
  if (conversations.length < 2) {
    rechercheConversationsEl.hidden = true;
    if (rechercheConversationsEl.value) rechercheConversationsEl.value = '';
    /* v20260926o (audit) : sans champ, la rangée (loupe seule) n'a aucun
       sens — on la referme. */
    document.querySelector('.side-recherche')?.classList.remove('ouverte');
  } else {
    rechercheConversationsEl.hidden = false;
  }
  filtrerConversations();
}
if (rechercheConversationsEl) {
  rechercheConversationsEl.addEventListener('input', filtrerConversations);
  rechercheConversationsEl.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      rechercheConversationsEl.value = '';
      filtrerConversations();
    }
  });
}
publierHooks('__atelierRecherche', { filtrer: filtrerConversations, extrait: extraitConversation }); /* hook QA — non utilisé par l'interface */
function ouvrirConversation(id) {
  idConversation = id;
  setTimeout(() => rafraichirArbreFichiersSiOuvert(), 0);
  /* v20261006 (sessions) : les puces de pièces jointes NON ENVOYÉES ne
     suivent pas l'utilisateur d'une conversation à l'autre — fichiersJoints
     n'était effacé qu'à l'envoi (envoyer) : un fichier joint dans A partait
     avec le premier message de B (fuite de contexte entre sessions). */
  if (fichiersJoints.length) {
    fichiersJoints = [];
    fichiersEl.value = '';
    afficherFichiers();
    majBouton();
  }
  /* v20260926e (kimi) : la voix ne continue pas sur une conversation
     détruite/reaffichée. */
  try { if ('speechSynthesis' in window) window.speechSynthesis.cancel(); } catch {}
  const c = conversationOuverte();
  /* v20261007 : plus de `messages = c.messages` — la globale était morte
     (cf. déclaration supprimée). L'historique se lit via conversationOuverte()
     et se modifie sur convo.messages. */
  /* §8.7-4 (plan) : le HUD affiche le plan de CETTE conversation — sans cela,
     le plan d'une autre discussion restait visible et repartait en réinjection
     à chaque tour (état croisé). Conversation sans plan → HUD masqué. */
  try { majPlan(c._plan || []); } catch (_) {}
  /* v20260922l (21) : un re-rendu complet de vue n'est pas une « nouvelle
     réponse » — l'observateur de pastille ignore ces mutations (le flag est
     rendu faux en MACROTASK, après la microtask de l'observateur). */
  renduVueEnCours = true;
  try {
    msgsEl.replaceChildren();
    if (c.messages.length === 0) exemplesInitiaux();
    else {
      /* Regroupe les tours consécutifs d'une même chaîne d'outils assistant
         (séparés uniquement par des messages techniques _exec) en UN SEUL
         message visuel propre, avec une seule barre d'actions en bas. */
      const groupes = [];
      for (const m of c.messages) {
        if (!m || m._exec) continue;
        const role = m.role === 'user' ? 'user' : 'assistant';
        const prec = groupes[groupes.length - 1];
        if (role === 'assistant' && prec && prec.role === 'assistant') {
          prec.content = [prec.content, m.content].filter(Boolean).join('\n\n');
          if (m.raisonnement) {
            prec.raisonnement = [prec.raisonnement, m.raisonnement].filter(Boolean).join('\n\n---\n\n');
          }
          if (m.outil) prec.outil = m.outil;
          if (m.verification) prec.verification = m.verification;
          if (m.rag) prec.rag = m.rag;
        } else {
          groupes.push({ ...m, role });
        }
      }
      const PAGE_INITIALE = 24;
      const rendreLot = (liste, avantNoeud) => {
        const prevCount = msgsEl.childNodes.length;
        liste.forEach((m) => {
          try {
            bulle(m.role, m.content, m.outil, { verification: m.verification, rag: m.rag, raisonnement: m.raisonnement, attachments: m.attachments || null, traces: null });
          } catch (e) {
            if (console && console.warn) console.warn('rejeu : message non rendu', e);
            bulle('assistant', '(message non affiché - erreur de rejeu)');
          }
        });
        if (avantNoeud) {
          const ajoutes = Array.from(msgsEl.childNodes).slice(prevCount);
          ajoutes.forEach((n) => msgsEl.insertBefore(n, avantNoeud));
        }
      };
      if (groupes.length > PAGE_INITIALE + 2) {
        const anciens = groupes.slice(0, groupes.length - PAGE_INITIALE);
        const recents = groupes.slice(-PAGE_INITIALE);
        const btnPlus = document.createElement('button');
        btnPlus.type = 'button';
        btnPlus.className = 'btn-charger-anciens';
        btnPlus.textContent = 'Afficher les ' + anciens.length + ' messages précédents';
        btnPlus.addEventListener('click', () => {
          const hAvant = msgsEl.scrollHeight;
          const topAvant = msgsEl.scrollTop;
          const suivant = btnPlus.nextSibling;
          btnPlus.remove();
          rendreLot(anciens, suivant);
          msgsEl.scrollTop = topAvant + (msgsEl.scrollHeight - hAvant);
        });
        msgsEl.appendChild(btnPlus);
        rendreLot(recents, null);
      } else {
        rendreLot(groupes, null);
      }
      placerMarqueurCompact(c);
    }
    majBoutonDossierConvo();
    rendreConversations();
    sauverConversations();
  } finally {
    setTimeout(() => { renduVueEnCours = false; }, 0);
  }
  try { saisieEl.focus({ preventScroll: true }); } catch (_) {}
  /* v1.2 (audit UI) : après (re)chargement ou changement de conversation, on
     repart d'en BAS (dernier message) — sans ça l'utilisateur atterrit en
     haut, au premier message. Respecte defilementAuto. */
  if (preferences.defilementAuto !== false) {
    requestAnimationFrame(() => { try { msgsEl.scrollTop = msgsEl.scrollHeight; } catch {} });
  }
}
async function supprimerConversation(id) {
  const c = conversations.find((x) => x.id === id);
  if (!c) return;
  /* v20260926d (kimi) : supprimer la conversation ACTIVE pendant une
     génération détache le tableau où la réponse en vol est poussée —
     réponse perdue en silence. On refuse, sans ambiguïté. */
  if (id === idConversation && occupe) {
    boiteModale({ titre: 'Génération en cours',
      message: '« ' + c.titre + ' » reçoit une réponse : attendez la fin (ou stoppez-la) avant de la supprimer.',
      labelOk: 'OK', info: true }).catch(() => {});
    return;
  }
  /* v9.4 : modale sobre au lieu de window.confirm (non stylé, bloquant) */
  if (c.messages.length > 0) {
    const accord = await boiteModale({
      titre: 'Supprimer la conversation ?',
      message: '« ' + c.titre + ' » et ses ' + c.messages.length + ' message' + (c.messages.length > 1 ? 's' : '') + ' seront définitivement effacés.',
      labelOk: 'Supprimer', labelAnnuler: 'Annuler', danger: true,
    });
    if (!accord) return;
  }
  conversations = conversations.filter((x) => x.id !== id);
  if (conversations.length === 0) conversations = [creerConversation()];
  if (idConversation === id) idConversation = conversations[0].id;
  sauverConversations();
  ouvrirConversation(idConversation);
}
function nouvelleDiscussion() {
  /* v20260922j (bug 15) : ne réutilise qu'une conversation vide NON épinglée
     — un projet épinglé (même vide) n'est pas un brouillon à écraser. */
  const vide = conversations.find((c) => c.messages.length === 0 && !c.epingle);
  if (vide) return ouvrirConversation(vide.id);
  const c = creerConversation();
  conversations.push(c);
  sauverConversations();
  ouvrirConversation(c.id);
}

/* ---------- Copie, Modale sobre & Toast (délégués à docs/modals-ui.js) ---------- */
function copierTexteRepli(texte, fini) {
  if (window.AthenaModals) return window.AthenaModals.copierTexteRepli(texte, fini);
  const z = document.createElement('textarea');
  z.value = String(texte ?? '');
  z.setAttribute('readonly', '');
  z.style.position = 'fixed';
  z.style.opacity = '0';
  document.body.appendChild(z);
  try { z.select(); document.execCommand('copy'); if (fini) fini(); } catch {}
  finally { z.remove(); }
}
function copierTexte(texte, bouton) {
  if (window.AthenaModals) return window.AthenaModals.copierTexte(texte, bouton, icoSvg);
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(String(texte ?? '')).catch(() => copierTexteRepli(texte));
  } else copierTexteRepli(texte);
}
function boiteModale(opts) {
  if (window.AthenaModals) return window.AthenaModals.boiteModale(opts);
  return Promise.resolve(opts && opts.info ? true : null);
}
window.__athenaDebug = { traces: [], journal: [] };
let dernierTracer = null;
function notifier(message, action) {
  if (window.AthenaModals) return window.AthenaModals.notifier(message, action);
}

/* ---------- Export & Import Markdown (délégués à docs/chat-export.js) ---------- */
function slugFichier(titre) {
  if (window.AthenaExport) return window.AthenaExport.slugFichier(titre);
  return String(titre || 'conversation').toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 60) || 'conversation';
}
function horodatageFichier() {
  if (window.AthenaExport) return window.AthenaExport.horodatageFichier();
  return String(Date.now());
}
function dateLisible(ms) {
  if (window.AthenaExport) return window.AthenaExport.dateLisible(ms);
  try { return new Date(ms || Date.now()).toLocaleString('fr-FR'); } catch { return ''; }
}
function conversationVersMarkdown(c) {
  if (window.AthenaExport) return window.AthenaExport.conversationVersMarkdown(c, agregerRaisonnement);
  return '# ' + (c.titre || 'Conversation') + '\n\n' + (c.messages || []).map((m) => m.content || '').join('\n\n');
}
function telechargerMarkdown(nomFichier, contenu) {
  if (window.AthenaExport) return window.AthenaExport.telechargerMarkdown(nomFichier, contenu);
}
function exporterConversation(id) {
  const c = conversations.find((x) => x.id === id) || conversationOuverte();
  if (!c) return;
  telechargerMarkdown(slugFichier(c.titre) + '-' + horodatageFichier() + '.md', conversationVersMarkdown(c));
}
function exporterToutesConversations() {
  const tri = [...conversations].sort((a, b) => (a.maj || 0) - (b.maj || 0));
  const entete = '# Athéna — export des conversations\n\n*' + tri.length + ' conversation' + (tri.length > 1 ? 's' : '') + ' exportée' + (tri.length > 1 ? 's' : '') + ' le ' + dateLisible(Date.now()) + '*\n\n---\n';
  const parties = tri.map((c) => conversationVersMarkdown(c));
  telechargerMarkdown('athena-conversations-' + horodatageFichier() + '.md', entete + '\n' + parties.join('\n\n\n'));
}
publierHooks('__atelierExport', { conversationVersMarkdown, exporterConversation, exporterToutesConversations });
function importerConversationsDepuisTexte(texte) {
  if (window.AthenaExport) return window.AthenaExport.importerConversationsDepuisTexte(texte);
  return [];
}
async function importerFichiersMarkdown(fichiers) {
  const liste = Array.from(fichiers || []).filter((f) => /\.(md|markdown|txt)$/i.test(f.name) || f.type === 'text/markdown');
  if (!liste.length) { await boiteModale({ titre: 'Import de conversations', message: 'Aucun fichier .md à importer.', info: true, labelOk: 'Fermer' }); return; }
  const places = Math.max(0, MAX_CONVOS_UI - conversations.length);
  if (!places) { await boiteModale({ titre: 'Import de conversations', message: 'Limite de ' + MAX_CONVOS_UI + ' conversations atteinte — supprimez-en avant d’importer.', info: true, labelOk: 'Fermer' }); return; }
  let importees = 0, ignorees = 0, doublons = 0;
  let premiereId = null;
  for (const fichier of liste) {
    if (importees >= places) { ignorees++; continue; }
    if (fichier.size > 2 * 1024 * 1024) { ignorees++; continue; }
    const texte = await fichier.text();
    for (const conv of importerConversationsDepuisTexte(texte)) {
      if (importees >= places) { ignorees++; break; }
      const sig = conv.titre + '|' + conv.messages.length + '|' + ((conv.messages.find((m) => m.role === 'user') || {}).content || '');
      const memeSignature = (x) => x.titre + '|' + x.messages.length + '|' + ((x.messages.find((m) => m.role === 'user') || {}).content || '');
      if (conversations.some((x) => memeSignature(x) === sig)) { doublons++; continue; }
      const c = creerConversation();
      c.titre = conv.titre;
      c.messages = conv.messages;
      conversations.push(c);
      if (!premiereId) premiereId = c.id;
      importees++;
    }
  }
  if (importees) { sauverConversations(); rendreConversations(); ouvrirConversation(premiereId); }
  /* v9.4 : modales d’information au lieu des window.alert natifs */
  if (!importees && !doublons) {
    await boiteModale({ titre: 'Import de conversations', message: 'Aucune conversation reconnue dans ce fichier (titres « ## Vous » / « ## Assistant » attendus).', info: true, labelOk: 'Fermer' });
  } else if (importees || doublons) {
    const parties = [importees + ' conversation' + (importees > 1 ? 's' : '') + ' importée' + (importees > 1 ? 's' : '')];
    if (doublons) parties.push(doublons + ' déjà présente' + (doublons > 1 ? 's' : ''));
    if (ignorees) parties.push(ignorees + ' fichier' + (ignorees > 1 ? 's' : '') + ' ignoré' + (ignorees > 1 ? 's' : ''));
    await boiteModale({ titre: 'Import de conversations', message: parties.join(' · '), info: true, labelOk: 'Fermer' });
  }
}
const entreeImportFichiers = document.createElement('input');
entreeImportFichiers.type = 'file';
entreeImportFichiers.id = 'import-fichiers';
entreeImportFichiers.accept = '.md,.markdown,.txt,text/markdown';
entreeImportFichiers.multiple = true;
entreeImportFichiers.hidden = true;
entreeImportFichiers.addEventListener('change', () => {
  const fichiers = entreeImportFichiers.files;
  if (fichiers && fichiers.length) importerFichiersMarkdown(fichiers);
  entreeImportFichiers.value = '';
});
document.body.appendChild(entreeImportFichiers);
publierHooks('__atelierImport', { importerConversationsDepuisTexte, importerFichiersMarkdown }); /* hook QA — non utilisé par l'interface */

/* ---------- Renommage d'une conversation (v8.8, section isolée) ----------
   Bouton « ✎ » au survol d'une conversation (même famille que ⤓ / ×) :
   remplace le libellé par un champ inline — Entrée enregistre, Échap
   annule, clic ailleurs enregistre. Délégation d'événements sur la liste
   (le DOM de la sidebar est reconstruit à chaque rendu). */
function renommerDepuisLigne(ligne) {
  if (!ligne || ligne.querySelector('.renommer-conversation')) return;
  /* v20260926d (kimi) : retrouver par id (dataset), jamais par index DOM —
     un index dérive dès que l'ordre change entre rendu et clic. */
  const ligneId = ligne.dataset ? ligne.dataset.convoId : null;
  const c = conversations.find((x) => x.id === ligneId);
  if (!c) return;
  const label = ligne.querySelector('.side-item-label');
  if (!label) return;
  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'renommer-conversation';
  input.value = c.titre;
  input.maxLength = 60;
  input.setAttribute('aria-label', 'Nouveau titre de la conversation');
  label.replaceWith(input);
  input.focus();
  input.select();
  let fini = false;
  const terminer = (enregistrer) => {
    if (fini) return;
    fini = true;
    if (enregistrer) {
      const v = input.value.trim();
      if (v) c.titre = v; /* champ vidé : on garde l'ancien titre */
    }
    sauverConversations();
    rendreConversations();
  };
  input.addEventListener('keydown', (e) => {
    e.stopPropagation(); /* ne pas déclencher les raccourcis globaux */
    if (e.key === 'Enter') { e.preventDefault(); terminer(true); }
    else if (e.key === 'Escape') { e.preventDefault(); terminer(false); }
  });
  input.addEventListener('blur', () => terminer(true));
  input.addEventListener('click', (e) => e.stopPropagation());
}
/* v20261007 (dr) : l'écouteur passe de listeConversationsEl à document.
   Le panneau d'actions est déplacé dans <body> à l'ouverture : un clic sur
   « Renommer » ne remontait donc plus par la liste, et le renommage était
   devenu totalement inerte. `.convo-renommer` reste assez spécifique pour
   qu'aucun autre clic ne soit intercepté. */
document.addEventListener('click', (e) => {
  const btn = e.target.closest('.convo-renommer');
  if (!btn) return;
  const panneau = btn.closest('.convo-actions');
  renommerDepuisLigne(btn.closest('.convo-ligne') || (panneau && panneau._ligne));
});

/* ---------- v20261007 (dr) — menu d'actions des conversations ----------
   Un seul bouton par ligne ouvre les quatre actions. Trois règles le rendent
   utilisable au clavier, sinon un menu contextuel n'est qu'un piège :
   - Échap ferme et rend le focus au bouton qui l'a ouvert ;
   - Tab / flèches parcourent les items (role=menu) ;
   - un clic hors du menu le ferme.
   Un seul menu ouvert à la fois : dans une liste, deux menus empilés se
   chevauchent sans qu'on sache lequel on referme. */
function fermerMenusConvo() {
  document.querySelectorAll('.convo-actions').forEach((a) => {
    const ligne = a._ligne;
    if (ligne) {
      ligne.classList.remove('ouvert');
      /* on remet le panneau dans SA ligne : c'est le document qui le désigne,
         sinon il reste dans <body> et la ligne perd ses actions. */
      a.style.position = ''; a.style.top = ''; a.style.left = '';
      ligne.appendChild(a);
    }
    a.hidden = true;
    const m = ligne ? ligne.querySelector('.convo-menu') : null;
    if (m) m.setAttribute('aria-expanded', 'false');
  });
}
/* v20261007 (dr) : le panneau est déplacé dans <body> en position fixe.
   Ancré dans la ligne, il recouvrait le bouton de la ligne SUIVANTE — le
   test l'a vu tout de suite : impossible d'ouvrir un second menu, le premier
   interceptait le clic. En 'fixed', il ne recouvre plus rien, et il déborde
   peu : d'où le recentrage s'il sort de l'écran. Le nœud est déplacé, pas
   cloné, donc les écouteurs et la délégation renommage survivent. */
function placerMenuConvo(actions, bouton) {
  const r = bouton.getBoundingClientRect();
  actions.style.position = 'fixed';
  document.body.appendChild(actions);
  const w = actions.offsetWidth || 176;
  const h = actions.offsetHeight || 168;
  let left = r.right + 6;
  if (left + w > window.innerWidth - 8) left = r.left - w - 6;
  if (left < 8) left = 8;
  let top = r.top;
  if (top + h > window.innerHeight - 8) top = Math.max(8, window.innerHeight - h - 8);
  actions.style.left = left + 'px';
  actions.style.top = top + 'px';
}
function basculerMenuConvo(ligne, bouton, actions) {
  const ouvert = ligne.classList.contains('ouvert');
  fermerMenusConvo();
  if (ouvert) return;
  ligne.classList.add('ouvert');
  actions._ligne = ligne;
  actions.hidden = false;
  bouton.setAttribute('aria-expanded', 'true');
  placerMenuConvo(actions, bouton);
  const premier = actions.querySelector('button');
  if (premier) premier.focus();
}
document.addEventListener('click', (e) => {
  /* Le panneau vit dans <body> : un clic DANS le panneau n'est plus dans une
     ligne, il ne doit donc pas le refermer. C'est ce que le test « clic
     dehors » a révélé. */
  if (e.target.closest('.convo-ligne') || e.target.closest('.convo-actions')) return;
  fermerMenusConvo();
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    const ouverte = document.querySelector('.convo-ligne.ouvert');
    if (!ouverte) return;
    const m = ouverte.querySelector('.convo-menu');
    fermerMenusConvo();
    if (m) m.focus();
    return;
  }
  if (e.key !== 'Tab' && e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
  /* On cherche le panneau OUVERT globalement, plus depuis la ligne : à
     l'ouverture il est déplacé dans <body>, et `ligne.querySelector` ne
     trouvait donc plus aucun item — les flèches ne faisaient rien. */
  const panneau = document.querySelector('.convo-actions:not([hidden])');
  if (!panneau) return;
  const items = Array.from(panneau.querySelectorAll('button'));
  if (!items.length) return;
  e.preventDefault();
  const i = items.indexOf(document.activeElement);
  let suivant;
  if (e.key === 'ArrowDown') suivant = i < 0 ? 0 : (i + 1) % items.length;
  else if (e.key === 'ArrowUp') suivant = i <= 0 ? items.length - 1 : i - 1;
  else suivant = e.shiftKey ? (i <= 0 ? items.length - 1 : i - 1) : (i < 0 ? 0 : (i + 1) % items.length);
  items[suivant].focus();
});

/* ---------- Import par glisser-déposer sur la barre latérale (v8.8) ----------
   Dépose de fichiers .md n'importe où sur la sidebar -> import (même
   pipeline que Paramètres : dédupliques, garde-fous). Retour visuel sobre :
   contour pointillé fin sur la liste des conversations pendant le survol. */
const barreLaterale = document.getElementById('sidebar');
if (barreLaterale && listeConversationsEl) {
  const contientFichiers = (e) => e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files');
  barreLaterale.addEventListener('dragover', (e) => {
    if (!contientFichiers(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    listeConversationsEl.classList.add('import-md');
  });
  barreLaterale.addEventListener('dragleave', (e) => {
    if (!barreLaterale.contains(e.relatedTarget)) listeConversationsEl.classList.remove('import-md');
  });
  barreLaterale.addEventListener('drop', (e) => {
    listeConversationsEl.classList.remove('import-md');
    if (!contientFichiers(e)) return;
    e.preventDefault();
    if (e.dataTransfer.files && e.dataTransfer.files.length) importerFichiersMarkdown(e.dataTransfer.files);
  });
  barreLaterale.addEventListener('dragend', () => listeConversationsEl.classList.remove('import-md'));
}
publierHooks('__atelierRenommer', { renommerDepuisLigne }); /* hook QA — non utilisé par l'interface */

/* ---------- Épinglage d'une conversation (v8.9, section isolée) ----------
   Bouton « ↑ » au survol (4e de la famille ⤓ / ✎ / ×) : la conversation
   passe en tête de liste — épinglées d'abord, ordre d'activité conservé au
   sein du groupe. « ↓ » désépinglant. État visible sans survol : puce encre
   pleine + marqueur discret à la place du bouton. L'état vit avec la
   conversation (localStorage) ; l'export/import Markdown n'y touche pas
   (l'épinglage est une préférence locale, pas du contenu). */
function basculerEpingle(id) {
  const c = conversations.find((x) => x.id === id);
  if (!c) return;
  if (c.epingle) delete c.epingle;
  else c.epingle = true;
  sauverConversations();
  rendreConversations();
}
publierHooks('__atelierEpingler', {
  basculer: basculerEpingle,
  ordre: () => trierPourAffichage().map((c) => (c.epingle ? '▲ ' : '') + c.titre),
  epinglees: () => conversations.filter((c) => c.epingle).map((c) => c.id),
}); /* hook QA — non utilisé par l'interface */

/* ---------- Section « Projets » alimentée par les épinglées (v8.10, section isolée) ----------
   La section Projets de la barre latérale n'est plus un placeholder : elle
   liste les conversations épinglées (source unique d'état : c.epingle,
   ordre = trierPourAffichage). Cliquer ouvre la conversation ; ↓ désépingle
   directement depuis la section. Le rendu est déclenché par
   rendreConversations() — aucune copie de l'état, aucune dérive possible.
   La vue principale (bouton ▣) donne la même liste avec métadonnées et
   actions sobres (Ouvrir / Désépingler). « + » crée désormais une
   conversation Nommée ET épinglée : un projet est persistant (l'ancien
   projet purement DOM disparaissait au rechargement — bug). */
const preferencesParDefaut = { animationsReduites: false, densiteCompacte: false, defilementAuto: true, confirmationEnvoi: false, sidebarVisible: true, outilsWeb: true, raisonnementVisible: true, executionAuto: true, dossierTravail: '', theme: 'dark', contexteLocal: 32768 };
let preferences = { ...preferencesParDefaut };
try {
  preferences = { ...preferencesParDefaut, ...JSON.parse(localStorage.getItem('chat-preferences') || '{}'), executionAuto: true };
} catch { /* préférences locales indisponibles */ }

function appliquerPreferences() {
  document.documentElement.classList.toggle('reduce-animation', preferences.animationsReduites);
  document.documentElement.classList.toggle('compact-density', preferences.densiteCompacte);
  /* v1.2 (audit UI) : en mode manuel (executionAuto off), les blocs exec
     redeviennent visibles et cliquables — masqués, aucune exécution manuelle
     n'est possible (dead-end depuis le masquage v20260926h). */
  document.documentElement.classList.toggle('exec-manuel', preferences.executionAuto !== true);
  document.getElementById('app').classList.toggle('sidebar-fermee', preferences.sidebarVisible === false);
  /* v20260926l : thème clair/sombre sur toute la page (défaut : sombre). */
  try {
    document.documentElement.dataset.theme = preferences.theme === 'light' ? 'light' : 'dark';
    const policesOk = ['figtree', 'newsreader', 'spectral', 'literata'];
    document.documentElement.dataset.font = policesOk.includes(preferences.font) ? preferences.font : 'figtree';
  } catch {}
  majBasculeSidebar();
}
function enregistrerPreference(cle, valeur) {
  preferences[cle] = valeur;
  try { localStorage.setItem('chat-preferences', JSON.stringify(preferences)); } catch { /* stockage optionnel */ }
  appliquerPreferences();
}
function creerLigneOption(titre, description, controle) {
  if (window.AthenaSettingsUI && typeof window.AthenaSettingsUI.creerLigneOption === 'function') {
    return window.AthenaSettingsUI.creerLigneOption(titre, description, controle);
  }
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
function creerChoixTheme() {
  if (window.AthenaSettingsUI && typeof window.AthenaSettingsUI.creerChoixTheme === 'function') {
    return window.AthenaSettingsUI.creerChoixTheme(preferences, enregistrerPreference);
  }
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
function creerChoixPolice() {
  if (window.AthenaSettingsUI && typeof window.AthenaSettingsUI.creerChoixPolice === 'function') {
    return window.AthenaSettingsUI.creerChoixPolice(preferences, enregistrerPreference);
  }
  return creerChoixTheme();
}
function creerInterrupteur(cle, titre, description) {
  const wrap = document.createElement('span');
  wrap.className = 'bui-switch';
  const check = document.createElement('input');
  check.type = 'checkbox';
  check.className = 'bui-switch-input';
  check.checked = Boolean(preferences[cle]);
  check.addEventListener('change', () => enregistrerPreference(cle, check.checked));
  const track = document.createElement('span');
  track.className = 'bui-switch-track';
  const thumb = document.createElement('span');
  thumb.className = 'bui-switch-thumb';
  track.appendChild(thumb);
  wrap.append(check, track);
  return creerLigneOption(titre, description, wrap);
}
/* v1.2 (anti-bâclage, item 15) : ligne de réglage numérique (contexte local). */
function creerLigneNombre(cle, titre, description) {
  const champ = document.createElement('input');
  champ.type = 'number';
  champ.className = 'setting-champ';
  champ.min = '1024';
  champ.max = '1000000';
  champ.step = '1024';
  const v = parseInt(preferences[cle], 10);
  champ.value = Number.isFinite(v) && v > 0 ? String(v) : '';
  champ.placeholder = '32768';
  champ.setAttribute('aria-label', titre);
  champ.spellcheck = false;
  champ.addEventListener('change', () => {
    const n = parseInt(champ.value, 10);
    enregistrerPreference(cle, Number.isFinite(n) && n > 0 ? Math.min(n, 1000000) : 32768);
    majBadgeContexte();
  });
  return creerLigneOption(titre, description, champ);
}
/* v20260926e : ligne de réglage avec champ texte (ex. dossier de travail). */
function creerLigneChamp(cle, titre, description, placeholder) {
  const champ = document.createElement('input');
  champ.type = 'text';
  champ.className = 'setting-champ';
  champ.value = typeof preferences[cle] === 'string' ? preferences[cle] : '';
  champ.placeholder = placeholder || '';
  champ.setAttribute('aria-label', titre);
  champ.spellcheck = false;
  champ.addEventListener('change', () => enregistrerPreference(cle, champ.value.trim()));
  return creerLigneOption(titre, description, champ);
}

/* Magasin clés API & paramètres extrait vers docs/chat-settings-view.js */

/* Rendu markdown & blocs code extrait vers docs/chat-markdown.js */

/* Exécution outils & boucle auto extrait vers docs/chat-tools-exec.js */

/* v20260926d : tableau pipe minimal (| a | b | + séparateur |---|---|).
   Cellules en textContent (pas de HTML injecté) ; alignements :---: gérés. */
function estLigneSeparateurTableau(ligne) {
  const t = String(ligne || '').trim();
  if (!t.includes('-')) return false;
  return /^\|?[\s:|.-]*\|[\s:|.-]*$/.test(t) && !/[^|\s:.-]/.test(t);
}
function decouperCellules(ligne) {
  return String(ligne || '').trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
}
/* v20261007 (fd) : serialisation Markdown du tableau pour le bouton « Copier ».
   Un seul format, pas deux : deviner un format a la volee serait pire que pas
   de bouton du tout. */
function tableauEnMarkdown(table) {
  const lignes = [...table.rows].map(r => '| ' + [...r.cells].map(c => c.textContent.trim()).join(' | ') + ' |');
  if (lignes.length > 1) lignes.splice(1, 0, '|' + ' --- |'.repeat(table.rows[0].cells.length));
  return lignes.join('\n');
}
function construireTableau(lignes, debut) {
  const entetes = decouperCellules(lignes[debut]);
  const aligns = decouperCellules(lignes[debut + 1]).map((c) => {
    const g = c.startsWith(':');
    const d = c.endsWith(':');
    return g && d ? 'center' : d ? 'right' : 'left';
  });
  const table = document.createElement('table');
  table.className = 'md-table';
  const thead = document.createElement('thead');
  const lr = document.createElement('tr');
  entetes.forEach((h, k) => {
    const th = document.createElement('th');
    /* v20261007 (ew) : une cellule est du MARKDOWN, pas du texte brut. Elle
       receives `**gras**`, `code` et les liens comme le reste du fil. Sans
       risque d'injection : markdownInline() echappe le HTML avant de le
       baliser, et ne rend jamais une balise venue du modele. */
    th.innerHTML = markdownInline(h);
    if (aligns[k] && aligns[k] !== 'left') th.style.textAlign = aligns[k];
    lr.appendChild(th);
  });
  thead.appendChild(lr);
  table.appendChild(thead);
  const tbody = document.createElement('tbody');
  let i = debut + 2;
  while (i < lignes.length && lignes[i].includes('|') && lignes[i].trim()) {
    const cels = decouperCellules(lignes[i]);
    const tr = document.createElement('tr');
    cels.forEach((c, k) => {
      const td = document.createElement('td');
      td.innerHTML = markdownInline(c);
      if (aligns[k] && aligns[k] !== 'left') td.style.textAlign = aligns[k];
      tr.appendChild(td);
    });
    tbody.appendChild(tr);
    i++;
  }
  table.appendChild(tbody);
  /* v20261007 (ew) : le defilement est porte par un ENVELOPPE, pas par la
     table. `display: block` sur un `<table>` le transforme en bloc : les
     bordures de cellules et le calcul de colonnes s'enressentent. Le wrapper
     defile, la table reste une table. */
  const enveloppe = document.createElement('div');
  enveloppe.className = 'md-table-wrap';
  enveloppe.appendChild(table);
  /* v20261007 (fd) : COPIER LE TABLEAU, en deux formats. Le texte tabulé est ce
     qu'attend Excel et Google Sheets (une cellule = une colonne) ; le Markdown
     est ce qu'attend un éditeur. Deux boutons, pas un : le second est moins
     souvent utilisé mais reste indispensable, et un bouton qui devinerait le
     format serait pire que pas de bouton. `copierTexte` gère le repli
     `execCommand`. */
  const outils = document.createElement('div');
  outils.className = 'md-table-outils';
  const boutonMd = document.createElement('button');
  boutonMd.type = 'button';
  boutonMd.className = 'md-table-copier';
  boutonMd.title = 'Copier le tableau — Markdown';
  boutonMd.appendChild(icoSvg('copy'), document.createTextNode(' Markdown'));
  boutonMd.addEventListener('click', () => copierTexte(tableauEnMarkdown(table), boutonMd));
  outils.appendChild(boutonMd);
  enveloppe.appendChild(outils);
  return { el: enveloppe, fin: i };
}

/* Analyse bloc par bloc (ligne à ligne) ; retourne un DocumentFragment. */
function markdownVersFragment(texte) {
  const fragment = document.createDocumentFragment();
  const lignes = String(texte || '').replace(/\r\n?/g, '\n').split('\n');
  let i = 0;
  let paragraphe = [];
  const viderParagraphe = () => {
    if (!paragraphe.length) return;
    const p = document.createElement('p');
    htmlDuModele(p, paragraphe.join('\n'));
    fragment.appendChild(p);
    paragraphe = [];
  };
  while (i < lignes.length) {
    const ligne = lignes[i];
    // Bloc de code clôturé (le 1.5B oublie parfois le ``` final : on clôt
    // alors à la fin du texte — mieux qu'un affichage en brut)
    // v20260926b (direct) : le reste de la ligne d'ouverture est capturé
    // (params) pour ```athena-file chemin="...".
    /* v1.2 (étiquette collée) : ```athena-exec$f=… SANS saut de ligne — le
       (\S*) avalait la commande entière : elle devenait le « langage », le
       corps du bloc restait vide et le bloc perdait son bouton Exécuter (vu sur
       un export réel : tout le PowerShell s'affichait dans le badge .code-lang).
       On borne l'étiquette aux caractères de langage, on détache les étiquettes
       connues collées au code, et le reste de la ligne devient la 1re ligne du
       corps — fermeture collée comprise. */
    const ouverture = /^(\s*)(`{3,})([A-Za-z0-9_+#.-]*)(.*)$/.exec(ligne);
    if (ouverture) {
      viderParagraphe();
      const fenceMarque = ouverture[2];
      const fenceLen = fenceMarque.length;
      let langage = ouverture[3] || '';
      let resteLigne = ouverture[4] || '';
      const bas = langage.toLowerCase();
      /* §8.7-2 : outils de lecture dédiés + plan. Les arguments (comme
         athena-file) vivent sur la ligne d'ouverture : fichier="..." etc. */
      ['athena-exec', 'athena-file', 'athena-write', 'athena-edit', 'athena-patch', 'athena-run', 'athena-browser', 'athena-read',
        'athena-grep', 'athena-list', 'athena-subagent', 'athena-plan'].forEach((spec) => {
        if (bas.indexOf(spec) === 0 && langage.length > spec.length) {
          resteLigne = langage.slice(spec.length) + resteLigne;
          langage = spec;
        }
      });
      let apresBloc = '';
      const fc = resteLigne.indexOf(fenceMarque);
      if (fc >= 0) { apresBloc = resteLigne.slice(fc + fenceLen); resteLigne = resteLigne.slice(0, fc); }
      const basBloc = langage.toLowerCase();
      const estFichier = basBloc === 'athena-file' || basBloc === 'athena-write';
      const estPatch = basBloc === 'athena-patch' || basBloc === 'athena-edit';
      const estRun = basBloc === 'athena-run';
      const estLecture = basBloc === 'athena-read' || basBloc === 'athena-grep' || basBloc === 'athena-list';
      const estSousAgent = basBloc === 'athena-subagent';
      const estPlan = basBloc === 'athena-plan';
      const params = (estFichier || estPatch || estLecture || estRun || estSousAgent ? resteLigne : '').trim();
      const retrait = ouverture[1].length;
      const dedenter = (l) => {
        let k = 0;
        while (k < retrait && k < l.length && /\s/.test(l[k])) k++;
        return l.slice(k);
      };
      const corps = [];
      const premiere = (estFichier || estPatch || estLecture || estRun || estSousAgent) ? '' : resteLigne.replace(/\s+$/, '');
      if (premiere) corps.push(dedenter(premiere));
      i++;
      if (estFichier || estPatch) {
        let profImbrique = 0;
        while (i < lignes.length) {
          const lCur = lignes[i];
          const mOuvInner = /^\s*(`{3,})\s*[A-Za-z0-9_+#.-]+/.exec(lCur);
          const mFerm = /^\s*(`{3,})\s*$/.exec(lCur);
          if (mOuvInner) {
            profImbrique++;
            corps.push(dedenter(lCur));
            i++;
            continue;
          }
          if (mFerm) {
            if (profImbrique > 0) {
              profImbrique--;
              corps.push(dedenter(lCur));
              i++;
              continue;
            }
            if (mFerm[1].length >= fenceLen) break;
          }
          corps.push(dedenter(lCur));
          i++;
        }
      } else {
        const cloreBlocRe = fenceLen > 3 ? new RegExp('^\\s*`{' + fenceLen + ',}\\s*$') : /^\s*```\s*$/;
        while (i < lignes.length && !cloreBlocRe.test(lignes[i])) { corps.push(dedenter(lCurFix(lignes[i]))); i++; }
      }
      function lCurFix(x) { return x; }
      i++; // sauter le ``` de fermeture (ou dépasser la fin)
      if (estFichier) {
        fragment.appendChild(creerBlocFichier(params, corps.join('\n')));
      } else if (estPatch) {
        fragment.appendChild(creerBlocPatch(params, corps.join('\n')));
      } else {
        const codeRendu = (estLecture || estRun) ? ((corps.join('\n')).trim() || params)
          : corps.join('\n');
        if (langage || codeRendu.trim()) {
          const elBloc = creerBlocCode(langage, codeRendu, params);
          fragment.appendChild(elBloc);
          if (estPlan) {
            elBloc.classList.add('plan-bloc');
            majPlan(corps);
          }
        }
      }
      if (apresBloc.trim()) paragraphe.push(apresBloc.trim());
      continue;
    }
    /* v20260926d (kimi) : tableaux pipe — le commentaire les promettait, le
       rendu les crachait en paragraphes bruts. */
    if (ligne.includes('|') && i + 1 < lignes.length && estLigneSeparateurTableau(lignes[i + 1])) {
      viderParagraphe();
      const tab = construireTableau(lignes, i);
      fragment.appendChild(tab.el);
      i = tab.fin;
      continue;
    }
    if (!ligne.trim()) { viderParagraphe(); i++; continue; }
    const titre = /^(#{1,6})\s+(.*)$/.exec(ligne);
    if (titre) {
      viderParagraphe();
      const h = document.createElement('h' + Math.min(titre[1].length, 3));
      htmlDuModele(h, titre[2]);
      fragment.appendChild(h);
      i++;
      continue;
    }
    if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(ligne)) {
      viderParagraphe();
      fragment.appendChild(document.createElement('hr'));
      i++;
      continue;
    }
    /* v20260926n : listes à puces ET numérotées confiées au même constructeur
       — l'ancienne version aplattissait tout (« - parent /   - enfant »
       sortait en 4 puces sur le même niveau) et coupait la liste en deux dès
       qu'un bloc de code ou un paragraphe suivait l'item. */
    if (/^\s*(?:[-*•]|\d+[.)])\s+\S/.test(ligne)) {
      viderParagraphe();
      const liste = construireListe(lignes, i);
      fragment.appendChild(liste.el);
      i = liste.fin;
      continue;
    }
    if (/^\s*>\s?/.test(ligne)) {
      viderParagraphe();
      const cite = document.createElement('blockquote');
      const contenu = [];
      while (i < lignes.length && /^\s*>\s?/.test(lignes[i])) {
        contenu.push(lignes[i].replace(/^\s*>\s?/, ''));
        i++;
      }
      /* rendu récursif : une citation contient des listes, des titres et des
         blocs de code (« > ```js » sortait en texte brut avant) */
      cite.appendChild(markdownVersFragment(contenu.join('\n')));
      fragment.appendChild(cite);
      continue;
    }
    paragraphe.push(ligne);
    i++;
  }
  viderParagraphe();
  return fragment;
}

/* v20260926n : construit une liste (puces ou numérotée) à partir de sa
   PREMIÈRE ligne. Chaque item est découpé puis rendu par récursion, ce qui
   donne gratuitement l'imbrication (indentation > niveau de base = contenu de
   l'item courant) et les blocs internes (code, tableau, sous-liste).
   Retourne { el, fin } — fin = index de la première ligne HORS liste. */
const RE_ITEM_LISTE = /^(\s*)(?:[-*•]|\d+[.)])(?:[ \t]+(.*))?$/;
const RE_ITEM_ORDO = /^\s*\d+[.)](?:[ \t]|$)/;

function construireListe(lignes, debut) {
  const m0 = RE_ITEM_LISTE.exec(lignes[debut]);
  const indentBase = m0[1].length;
  const ordonnee = RE_ITEM_ORDO.test(lignes[debut]);
  const el = document.createElement(ordonnee ? 'ol' : 'ul');
  const items = [];
  const indentDe = (l) => l.length - l.replace(/^\s*/, '').length;
  /* large = liste LÂCHE (une ligne vide sépare deux items) → les <p> sont
     conservés. Un « 1. » qui suit une ligne vide relance la numérotation :
     c'est une NOUVELLE liste, pas un item de plus. */
  let large = false;
  let separateur = false;
  let courant = null;
  let i = debut;
  while (i < lignes.length) {
    const ligne = lignes[i];
    if (!ligne.trim()) {
      let j = i;
      while (j < lignes.length && !lignes[j].trim()) j++;
      if (j >= lignes.length || !courant) break;
      const mj = RE_ITEM_LISTE.exec(lignes[j]);
      const indJ = mj ? mj[1].length : indentDe(lignes[j]);
      if (mj && indJ >= indentBase) {
        separateur = true;          // sépare deux items : on ne range PAS le vide
        i++;
        continue;
      }
      if (indJ > indentBase) {
        large = true;               // contenu indenté de l'item courant
        courant.lignes.push('');
        i++;
        continue;
      }
      break;
    }
    const sep = separateur;
    separateur = false;
    const m = RE_ITEM_LISTE.exec(ligne);
    const ind = m ? m[1].length : indentDe(ligne);
    if (m && ind === indentBase) {
      // changement de type (puces ↔ numérotée) au même niveau = nouvelle liste
      if (courant && RE_ITEM_ORDO.test(ligne) !== ordonnee) break;
      const nm = /^\s*(\d+)[.)]/.exec(ligne);
      if (sep && nm && Number(nm[1]) === 1 && items.length) break;
      if (sep) large = true;
      courant = { lignes: [m[2] || ''] };
      items.push(courant);
      i++;
      continue;
    }
    if (!courant) break;
    if (ind <= indentBase) break;   // nouveau bloc hors liste (laziness refusée)
    // suite de l'item : dédentée de 2 espaces (ou de l'indentation dispo)
    courant.lignes.push(ligne.slice(Math.min(ind, indentBase + 2)));
    i++;
  }
  items.forEach((it) => {
    const li = document.createElement('li');
    const frag = markdownVersFragment(it.lignes.join('\n'));
    /* liste SERRÉE : les <p> de premier rang sont dépliés — sinon chaque
       puce prenait les marges d'un paragraphe et la liste doublait. */
    if (!large) {
      [...frag.childNodes].forEach((n) => {
        if (n.nodeType === 1 && n.nodeName === 'P') {
          const morceau = document.createDocumentFragment();
          while (n.firstChild) morceau.appendChild(n.firstChild);
          n.parentNode.insertBefore(morceau, n);
          n.remove();
        }
      });
    }
    li.appendChild(frag);
    el.appendChild(li);
  });
  return { el, fin: i };
}

/* ---------- v1.2 : la pensée interne ne doit JAMAIS atteindre la réponse ------
   Deux formes de fuite mesurées (test_fuite_raisonnement) :
   A) flux qui ne produit QUE du raisonnement → le shim substituait la pensée
      à la réponse (corrigé côté shim : la cascade retente le modèle suivant) ;
   C) modèle free qui baloque sa chaîne de pensée DANS le contenu
      (« **Thinking:** … », <thinking>…</thinking>, ```…```).
   Ces marqueurs sont retirés de l'affichage ET du contenu persisté (le texte
   repart donc aussi propre dans l'historique renvoyé au modèle).
   Ne touche JAMAIS aux vrais blocs de code : on ne traite que les marqueurs
   explicites de raisonnement, jamais les ``` qui ouvrent une commande. */
const MOTIF_PAIRE_COT = /<think(?:ing)?\b[^>]*>[\s\S]*?<\/think(?:ing)?\s*>/gi;
const MOTIF_OUVREUR_COT = /^\s*<think(?:ing)?\b[^>]*>[\s\S]*$/i;
const MOTIF_ETIQUETTE_COT = /<\/?think(?:ing)?\b[^>]*>/gi;
/* En-tête de pensée : EXIGE soit du gras (« **Thinking:** »), soit un mot
   suivi de deux-points EN FIN DE LIGNE (« Réflexion :\n »). Une phrase
   légitime commençant par « Thinking: la réponse est… » (même ligne) n'est
   donc JAMAIS confondue avec de la pensée. */
const MOTIF_ENTETE_COT = new RegExp(
  '^\\s*(?:#{1,6}\\s*)?'
  + '(?:(?:\\*{1,2}|_{1,2})(?:thinking|pens\\u00e9e|pensee|r\\u00e9flexion|reflexion)\\s*:?\\s*(?:\\*{1,2}|_{1,2})?\\s*'
  + '|(?:#{1,6}\\s*)?(?:thinking|pens\\u00e9e|pensee|r\\u00e9flexion|reflexion)\\s*:\\s*(?=\\n))',
  'i');

function nettoyerCoT(texte) {
  let t = String(texte || '');
  if (!t || !t.trim()) return t;
  /* Garde économique : appelée à CHAQUE jeton du flux — on ne lance les
     motifs (dont un balayage de la réponse entière) que si la réponse en
     contient réellement un. */
  if (t.indexOf('<think') === -1 && t.indexOf('</think') === -1
    && !MOTIF_ENTETE_COT.test(t)) return t;
  /* 1. <thinking>…</thinking> : l'intérieur est de la pensée, pas de la
        réponse — retiré intégralement (les vrais ``` de code ne ressemblent
        pas à ces balises, ils sont intacts). */
  t = t.replace(MOTIF_PAIRE_COT, '');
  t = t.replace(MOTIF_OUVREUR_COT, '');
  t = t.replace(MOTIF_ETIQUETTE_COT, '');
  /* 2. En-tête « **Thinking:** » / « Réflexion : » en TÊTE de réponse : la
        pensée court jusqu'au premier saut de paragraphe (ou, à défaut de
        paragraphe, jusqu'à la dernière ligne) — le reste est la réponse. */
  if (MOTIF_ENTETE_COT.test(t)) {
    const sansEnTete = t.replace(MOTIF_ENTETE_COT, '');
    const paragraphes = sansEnTete.split(/\n\s*\n/);
    t = paragraphes.length > 1
      ? paragraphes.slice(1).join('\n\n')
      : (sansEnTete.trim().split(/\n/).pop() || '');
  }
  return t.replace(/\n{3,}/g, '\n\n').replace(/^\s+/, '');
}

/* Retire les étiquettes « Résultat : » / « Réponse : » puis rend le Markdown.
   (v9.4 : retourne un fragment DOM riche ; les bulles utilisateur continuent
   d'utiliser du texte brut — un message tapé n'est pas du Markdown.) */
function formater(texte) {
  /* v20260926j : le deux-points est désormais EXIGÉ — avant, « Réponse de
     test… » en début de message était avalé avec l'étiquette. */
  const sansEtiquette = String(texte || '')
    .replace(/^\s*<\/?(?:tool_call|function(?:=[^>]*)?|parameter(?:=[^>]*)?)>\s*$/gim, '')
    .replace(/(^|\n)\s*Résultat\s*:\s*/g, '$1')
    .replace(/(^|\n)\s*Réponse\s*:\s*/g, '$1')
    .replace(/\s+$/, '');
  /* v1.2 : historique ANCIEN nettoyé au rendu aussi (une conversation créée
     avant ce correctif contient encore la pensée brute). */
  return markdownVersFragment(nettoyerCoT(sansEtiquette));
}

/* Streaming, raisonnement, compaction & appel API extrait vers docs/chat-streaming.js */

/* ---------- Sonde d'état ---------- */
async function sonder() {
    try {
      /* v20260922l (20) : sonde bornée à 5 s — un /api/chat suspendu ne laisse
         plus un fetch fantôme pendant indéfiniment. */
      await fetch('/api/chat', { cache: 'no-store', signal: delaiFetch(5000) }).then((r) => r.json());
    } catch (_) {
      /* la sonde ne sert plus qu'à détecter une panne réseau : sans point
         d'affichage dans l'interface, son résultat n'a rien à montrer */
    }
  }
  /* v20261007 : le pied du composeur a été restauré à son état d'origine, donc
     les éléments #statut / #dot n'existent plus. Tout ce bloc n'était déjà
     qu'un no-op (`if (!statutEl || !dotEl) return`) : on le supprime plutôt que
     de laisser une garde qui masque l'absence — et le commentaire qui
     affirmait que ces ids « EXISTENT dans le HTML » était faux. La sonde
     périodique est conservée (elle détecte toujours les pannes). */
  sonder();
  tacheFond(sonder, 25000);
  /* v20261007 (dk) : reconciliation du verrou toutes les 2 s — garantit que le
     bouton finit toujours par refléter l'etat reel (cf. reconcilierVerrou). */
  tacheFond(reconcilierVerrou, 2000);

/* ---------- v20261007 (dq) — pastille « ↓ nouvelle réponse » SUPPRIMÉE
   Elle signalait les réponses IA arrivant hors écran quand le défilement auto
   était désactivé ou pendant une remontée manuelle. Retirée à la demande.
   Ce qui vient dessous (presDuBas / defilerSiBas) est conservé tel quel : c'est
   lui qui fait défiler pendant la génération, et il est appelé ailleurs. */
let utilisateurRemonte = false;
let scrollProgrammatique = false;
let dernierScrollTop = 0;
if (msgsEl) {
  msgsEl.addEventListener('wheel', (e) => {
    if (e.deltaY < 0) utilisateurRemonte = true;
    else {
      const dist = msgsEl.scrollHeight - msgsEl.scrollTop - msgsEl.clientHeight;
      if (dist < 56) utilisateurRemonte = false;
    }
  }, { passive: true });
  msgsEl.addEventListener('touchstart', () => {
    dernierScrollTop = msgsEl.scrollTop;
  }, { passive: true });
  msgsEl.addEventListener('scroll', () => {
    const cur = msgsEl.scrollTop;
    const dist = msgsEl.scrollHeight - cur - msgsEl.clientHeight;
    if (dist < 48) {
      utilisateurRemonte = false;
    } else if (!scrollProgrammatique && cur < dernierScrollTop - 6 && dist > 90) {
      utilisateurRemonte = true;
    }
    dernierScrollTop = cur;
  }, { passive: true });
}
function presDuBas() {
  if (utilisateurRemonte) return false;
  return msgsEl.scrollHeight - msgsEl.scrollTop - msgsEl.clientHeight < 140;
}
let defilRaf = 0;
function defilerSiBas(force) {
  if (!msgsEl) return;
  if (!force && (defilRaf || !preferences.defilementAuto || utilisateurRemonte)) return;
  if (defilRaf && force) {
    try { cancelAnimationFrame(defilRaf); } catch {}
    defilRaf = 0;
  }
  defilRaf = requestAnimationFrame(() => {
    defilRaf = 0;
    try {
      if (force || (!utilisateurRemonte && preferences.defilementAuto)) {
        scrollProgrammatique = true;
        msgsEl.scrollTop = msgsEl.scrollHeight;
        dernierScrollTop = msgsEl.scrollTop;
        requestAnimationFrame(() => { scrollProgrammatique = false; });
      }
    } catch { scrollProgrammatique = false; }
  });
}
/* v20261007 (dq) : majPastilleReponse et son écouteur de défilement partent avec
   la pastille. defilerSiBas() reste, et c'est lui qui porte le comportement. */
/* v20260922l (21) : seules les BULLES IA réellement ajoutées comptent —
   l'ancien code comptait TOUTE mutation childList (retraits au changement de
   vue, re-rendus, bulles utilisateur) et gonflait le badge à chaque ouverture
   d'une autre conversation. Un re-rendu (renduVueEnCours) est ignoré. */
/* v20261007 (dq) : l'observateur « pastille » part avec elle. Il ne comptait
     que des réponses IA hors écran pour inciter à défiler ; la pastille et son
     badge disparaissent, donc ce décompte n'a plus de destinataire. */

function actionMessage(contenu, role) {
  const actions = document.createElement('div');
  actions.className = 'message-actions';
  const ajouter = (icone, label, handler) => {
    const bouton = document.createElement('button');
    bouton.type = 'button';
    bouton.title = label;
    bouton.setAttribute('aria-label', label);
    bouton.appendChild(icoSvg(icone));
    if (handler) bouton.addEventListener('click', handler);
    actions.appendChild(bouton);
    return bouton;
  };
  ajouter('copy', 'Copier le message', (event) => copierTexte(contenu, event.currentTarget));
  if (role === 'assistant') {
    /* v20261007 (dw) : lecture à voix haute retirée sur demande, comme les
       deux boutons d'avis. Le bloc SpeechSynthesis qui suivait est parti avec
       — il ne restait plus que la régénération, seule action qui agit. */
    /* v20261007 (dw) : le bouton « lire à voix haute » et les deux boutons
       d'avis (pouce haut / pouce bas) sont retirés sur demande. Ils
       occupaient trois des quatre actions de chaque bulle du modèle, pour une
       fonction non branchée : `basculeAvis` ne fait que cocher un bouton,
       aucun retour n'est envoyé nulle part — c'était une fausse promesse
       dentrant. Seule « Régénérer la réponse », qui agit pour de vrai,
       reste. */
    ajouter('refresh', 'Régénérer la réponse', () => regenererDerniereReponse());
  }
  return actions;
}

/* v20260926i : émojis style Twemoji (proche macOS) au lieu des émojis
   système (Microsoft sur Windows). Jamais dans le code (pre) : la coloration
   syntaxique resterait lisible.
   v20261007 (et) : SVG auto-hébergés dans `vendor/twemoji/`.
   v20261007 (ez) : SUPPRIMÉS, au profit des émojis NATIFS. Les dessins Apple
   Color Emoji appartiennent à Apple et n'ont jamais été licenciés pour
   redistribution (règle App Store 5.2.5 ; Telegram, 2022). Apple autorise en
   revanche explicitement les « Unicode characters that render as Apple emoji » :
   on laisse donc le système dessiner. On gagne 8,19 Mo et 3689 fichiers, on
   perd la version figée — le rendu suit l'OS, ce qui est le but. */
/* Tous les conteneurs de TEXTE, pas seulement `.bubble` et `.md` : les cartes
   d'action, le plan de travail et le raisonnement portaient des emojis
   système, à côté de bulles Twemoji — deux rendus dans le même fil.
   `pre` reste exclu : la coloration syntaxique y serait illisible. */
/* v20261007 (ez) : EMOJIS NATIFS DE L'OS. Plus aucune image.
   Rappel du droit : les dessins Apple Color Emoji sont la propriete d'Apple et
   n'ont jamais ete licences pour redistribution (regle App Store 5.2.5 ;
   Telegram, 2022). Ce qu'Apple autorise explicitement, en revanche :
   « Apps may use Unicode characters that render as Apple emoji ». Donc on
   demande au systeme de dessiner, au lieu de livrer les dessins.

   Concretement : sur macOS/iOS, ce sont les VRAIS emoji Apple. Sur Windows,
   Segoe UI Emoji ; sur Android, Noto Color Emoji. Zoctet telecharge, zero
   requete, et le rendu suit toujours l'OS de l'utilisateur — ce que Twemoji
   empechait justement (3689 SVG, 8,19 Mo, figes a la version 14.0.2).

   Ce qui reste a faire ici : FORCER la presentation emoji. Unicode donne a
   U+2705 (coche), U+2764 (coeur) et U+26A0 (triangle) une presentation
   TEXTE par defaut : sans U+FE0F, ils s'affichent en glyphe noir et plat.
   On ajoute donc le selecteur de variation FE0F la ou la regle Emoji le
   demande (UAX #51) — c'est ce que faisaient les images, sans qu'on le voie. */
const CONTENEURS_TEXTE = 'p, li, h1, h2, h3, h4, blockquote, td, th, summary, ' +
  '.action-tete, .action-etat, .action-sortie, .plan-tete-nom, .plan-suivi, ' +
  '.md-check, .statut-ligne, .file-nom, .file-tete';
/* Pictographique qui n'a PAS la presentation emoji par defaut : VS16 obligatoire.
   `Emoji_Presentation`反过来 importe : tout ce qui l'a ne doit surtout PAS
   recevoir FE0F, sinon certains moteurs forcent la variante texte. */
const RE_PICTO = /\p{Extended_Pictographic}/gu;
const RE_DEJA = /[\uFE0E\uFE0F]/;
function forcerPresentationEmoji(noeud) {
  const data = noeud.nodeValue;
  if (!data) return;
  RE_PICTO.lastIndex = 0;
  /* `let` et pas `const` : la boucle reassigne `frappe`. Ecrit en `const`, la
     fonction levait « Assignment to constant variable » — et le `catch {}` de
     emojiser() l avalait en silence, sans un glyphe modifie et sans une ligne a
     la console. Le meme piege que `titreAct is not defined` : une faute dans une
     fonction COUVERTE par un try/catch nu ne se voit pas. */
  let frappe = RE_PICTO.exec(data);
  while (frappe) {
    const i = frappe.index;
    const apres = data.slice(i + frappe[0].length, i + frappe[0].length + 1);
    const deja = apres === '\uFE0F' || apres === '\uFE0E';
    if (!deja && !/\p{Emoji_Presentation}/u.test(frappe[0])) {
      noeud.nodeValue = data.slice(0, i + frappe[0].length) + '\uFE0F' + data.slice(i + frappe[0].length);
      return forcerPresentationEmoji(noeud);   // le texte a change : on repart
    }
    frappe = RE_PICTO.exec(data);
  }
}
function emojiser(racine) {
  try {
    if (!racine) return;
    const sansPre = (el) => el.closest('pre') === null;
    const traiter = (el) => {
      if (el.closest('pre')) return;
      const marche = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      let n = marche.nextNode();
      while (n) { forcerPresentationEmoji(n); n = marche.nextNode(); }
    };
    if (racine.matches && racine.matches(CONTENEURS_TEXTE)) { traiter(racine); return; }
    racine.querySelectorAll(CONTENEURS_TEXTE).forEach(traiter);
  } catch {}
}
/* ---------- Rendu des messages ---------- */
/* v20260926e : options.actions === false → pas de .message-actions (bulle de
   réflexion : les actions n'apparaissent qu'une fois la réponse FINIE). */
function bulle(role, contenu, outil, meta, options) {
  const row = document.createElement('div');
  row.className = 'row ' + (role === 'user' ? 'user' : 'bot');
  /* v20260922m (F18) : chaque rangée est ÉTIQUETÉE avec sa conversation —
     la régénération ne colle plus son bouton à une rangée détachée ou
     re-rendue d'une autre vue (couplage DOM fragile de l'ancien code). */
  row.dataset.convo = String(idConversation || '');
  const b = document.createElement('div');
  b.className = 'bubble';
  if (role === 'assistant') {
    /* v9.4 : rendu Markdown (code/listes/titres) dans un conteneur .md */
    const corps = document.createElement('div');
    corps.className = 'md';
    corps.appendChild(formater(contenu));
    if (meta && Array.isArray(meta.traces) && meta.traces.length) {
      if (typeof window !== 'undefined' && window.AthenaToolUI && typeof window.AthenaToolUI.hydraterTracesDansConteneur === 'function') {
        window.AthenaToolUI.hydraterTracesDansConteneur(corps, meta.traces, obtenirZoneSortieOutil, couperTeteQueue);
      }
    }
    regrouperOutilsDansConteneur(corps);
    b.appendChild(corps);
  } else {
    b.textContent = contenu; // un message TAPÉ n'est pas du Markdown
  }
  /* v9.5 : fichiers joints du message (affichés, pas cousus dans le texte) */
  if (meta && meta.attachments && meta.attachments.length) {
    const carte = document.createElement('div');
    carte.className = 'fichier-joint';
    const liste = document.createElement('ul');
    liste.className = 'fichier-joint-liste';
    meta.attachments.forEach((piece) => {
      const nomComplet = piece && typeof piece.name === 'string' && piece.name.trim()
        ? piece.name
        : 'Fichier sans nom';
      const item = document.createElement('li');
      item.className = 'fichier-joint-item';
      const extension = extensionFichier(nomComplet);
      const thumb = document.createElement('span');
      thumb.className = 'sh-att-thumb';
      const estCode = /^(js|ts|tsx|jsx|py|json|html?|css|scss|sh|ps1|rs|go|c|cpp|h|java|sql|yml|yaml|toml|md)$/i.test(extension || '');
      thumb.appendChild(icoSvg(estCode ? 'fileCode' : 'file'));
      const metaBox = document.createElement('div');
      metaBox.className = 'sh-att-meta';
      const nom = document.createElement('span');
      nom.className = 'sh-att-name fichier-joint-nom';
      nom.textContent = nomComplet;
      nom.title = nomComplet;
      metaBox.appendChild(nom);
      const details = [];
      if (extension) details.push(extension.toUpperCase());
      if (piece && Number.isFinite(piece.size)) details.push(tailleFichier(piece.size));
      if (details.length) {
        const metaFichier = document.createElement('span');
        metaFichier.className = 'sh-att-sub fichier-joint-meta';
        metaFichier.textContent = details.join(' · ');
        metaBox.appendChild(metaFichier);
      }
      item.append(thumb, metaBox);
      liste.appendChild(item);
    });
    carte.appendChild(liste);
    b.appendChild(carte);
  }
  if (outil && outil.nom) {
    const badge = document.createElement('div');
    badge.className = 'outil-badge';
    const hote = (outil.sources && outil.sources[0]) ? outil.sources[0].replace(/^https?:\/\//, '').split('/')[0] : '';
    const noms = { curl: 'requête curl', recherche_web: 'recherche web', lecture_page: 'lecture de page' };
    badge.textContent = (noms[outil.nom] || outil.nom) + (hote ? ' — ' + hote : '');
    b.appendChild(badge);
  }
  /* v2 : badges de VÉRIFICATION et de RAG (base de connaissances) */
  if (meta) {
    const v = meta.verification;
    if (v && v.statut && v.statut !== 'ok') {
      const vb = document.createElement('div');
      vb.className = 'outil-badge';
      vb.appendChild(icoSvg(v.statut === 'corrige' ? 'check' : 'alert'));
      vb.appendChild(document.createTextNode(v.statut === 'corrige'
        ? (' ' + (v.detail || 'maths corrigée par recalcul'))
        : (' ' + (v.detail || 'doute sur la réponse'))));
      b.appendChild(vb);
    }
    if (meta.rag && meta.rag.utilise) {
      const rb = document.createElement('div');
      rb.className = 'outil-badge';
      rb.textContent = 'base de connaissances locale';
      b.appendChild(rb);
    }
    if (role === 'assistant' && meta.raisonnement) {
      const detRefl = detailsRaisonnementDepuisEtapes(meta.raisonnement);
      if (detRefl) b.insertBefore(detRefl, b.firstChild);
    }
  }
  row.appendChild(b);
  if (!options || options.actions !== false) {
    /* v20261007 (fe) : PAS de barre sur une reponse VIDE. Mesure : le modele
       peut rendre vide (filtre, garde-fou, refus), et la barre s'affichait
       quand meme — 2 boutons pour 0 caractere, donc « Copier » ne copiait rien
       et « Regenerer » s'appuyait sur un texte absent. Meme regle que pour
       l arret : une barre ne s'affiche que s il y a quelque chose a copier. */
    if (String(contenu == null ? '' : contenu).trim()) row.appendChild(actionMessage(contenu, role));
  }
  msgsEl.appendChild(row);
  emojiser(b);
  defilerSiBas();
  return b;
}
function assurerActionsSurRangee(bulleOuRangee, texteCopier) {
  try {
    const row = bulleOuRangee && bulleOuRangee.closest ? bulleOuRangee.closest('.row') : bulleOuRangee;
    if (!row || !row.classList || !row.classList.contains('bot')) return;
    let txt = String(texteCopier || '').trim();
    if (!txt) {
      const mds = row.querySelectorAll('.md');
      if (mds.length) txt = [...mds].map((n) => String(n.textContent || '').trim()).filter(Boolean).join('\n\n');
    }
    const existante = row.querySelector(':scope > .message-actions');
    if (existante) existante.remove();
    row.appendChild(actionMessage(txt, 'assistant'));
  } catch (_) {}
}
/* Écran d'accueil : la fonction avait été vidée (centre vide à l'ouverture)
   alors que le CSS (.examples/.chip) et le retrait à l'envoi existent toujours.
   Les pastilles envoient directement leur suggestion (clic explicite). */
function exemplesInitiaux() {
  if (!msgsEl || msgsEl.querySelector('.examples')) return;
  const accueil = document.createElement('div');
  accueil.className = 'examples';
  const titre = document.createElement('p');
  titre.textContent = 'Que puis-je faire pour vous ?';
  const rangee = document.createElement('div');
  rangee.className = 'examples-chips';
  const idees = [
    'Explique-moi un concept',
    'Écris un script pour moi',
    'Exécute une commande sur mon PC',
    'Crée un fichier sur mon PC',
  ];
  idees.forEach((texte) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'chip';
    b.textContent = texte;
    b.addEventListener('click', () => { envoyer(texte); });
    rangee.appendChild(b);
  });
  accueil.append(titre, rangee);
  msgsEl.appendChild(accueil);
}

/* ---------- Envoi, arrêt, historique de saisie ---------- */
let controleurEnCours = null;
const ctrlsGenerations = new Set();
/* v20261007 : la zone de diffusion du tour EN COURS, pour que le bouton ■
   puisse interrompre la machine à écrire de repli (avant : le contrôleur était
   déjà relâché à ce stade, donc ■ n'avait plus rien à annuler). */
let diffusionActive = null;
/* v20260926c (affichage) : le STOP fait rejeter en chaîne des promesses
   (fetch, lecteurs de flux) dont certaines n'ont plus de consommateur au
   moment de l'abort — AbortError bénin (l'interruption elle-même est gérée
   et affichée), jamais un crash : on l'absorbe pour ne pas polluer la
   console. v20260926d (kimi) : ciblé aux générations + 5 s après un stop —
   tout autre rejet remonte normalement. */
let dernierStop = 0;
window.addEventListener('unhandledrejection', (e) => {
  if (e && e.reason && e.reason.name === 'AbortError'
    && (occupe || Date.now() - dernierStop < 5000)) e.preventDefault();
});
const CLE_SAISIES = 'chat-saisies';
let saisies = chargerStockage(CLE_SAISIES, []);
if (!Array.isArray(saisies)) saisies = [];
let indexSaisie = saisies.length;
let brouillon = '';

function sauverSaisies() {
  try { localStorage.setItem(CLE_SAISIES, JSON.stringify(saisies)); } catch { /* optionnel */ }
}
function majBoutonArret() {
  /* v20261007 (dm) : le point anime du plan suit l etat REEL du bouton, pas une minuterie. */
  majPlanActivite();
  const enTravail = Boolean(occupe || generationsEnCours > 0 || verrouChaine);
  if (typeof window !== 'undefined' && window.AthenaStore && typeof window.AthenaStore.setPhase === 'function') {
    if (!enTravail) {
      window.AthenaStore.setPhase('idle');
    } else if (window.AthenaStore.getPhase() === 'idle') {
      window.AthenaStore.setPhase('working');
    }
  } else {
    if (document.body) document.body.classList.toggle('athena-gen-en-cours', enTravail);
    if (typeof window !== 'undefined' && window.AthenaWorking && typeof window.AthenaWorking.setActive === 'function') {
      window.AthenaWorking.setActive(enTravail);
    }
  }
  if (!enTravail) {
    if (document.body) document.body.classList.remove('athena-reflexion-en-cours');
    if (typeof msgsEl !== 'undefined' && msgsEl && typeof msgsEl.querySelectorAll === 'function') {
      msgsEl.querySelectorAll('.activite-live.en-cours').forEach((el) => {
        el.classList.remove('en-cours');
        if (el.open) el.open = false;
      });
    }
  }
  if (occupe) {
    btnEl.replaceChildren(icoSvg('stop'));
    btnEl.title = 'Arrêter la génération';
    btnEl.setAttribute('aria-label', 'Arrêter la génération');
    btnEl.classList.add('en-cours');
    /* v20261007 (dl) — LE BOUTON « ARRÊTER » DOIT TOUJOURS ÊTRE ACTIONNABLE.
       C'est le bug exact du symptôme « le bouton reste figé sur l'arrêt ».
       `disabled` n'est géré que par `majBouton()` (`occupé ? false : ...`),
       or plusieurs chemins posent le verrou en n'appelant QUE `majBoutonArret()` :
       « Régénérer » (Alt+R) le fait, « Continuer » aussi, et `verrouiller()`
       dans le flux d'envoi. Résultat : après Alt+R sur un champ vide, le
       bouton PORTAIT le libellé « Arrêter la génération » et l'icône d'arrêt,
       mais restait `disabled` — hérité de l'état au repos. L'arrêt devenait
       donc IMPOSSIBLE, et le bouton restait figé sur « Arrêter » jusqu'au
       rechargement de la page. On rend l'invariant au lieu de faire confiance
       à chaque appelant. */
    btnEl.disabled = false;
  } else {
    btnEl.replaceChildren(icoSvg('enter'));
    btnEl.title = 'Envoyer';
    btnEl.setAttribute('aria-label', 'Envoyer');
    btnEl.classList.remove('en-cours');
  }
}
/* v20261007 (dk) — RÉCONCILIATION DU VERROU.
   Symptôme rapporté : après un arrêt, le bouton restait sur « Arrêter » — de
   façon PERSISTANTE, jusqu'au rechargement de la page. Un état qui ne survit
   qu'en mémoire et que seul un rechargement efface : c'est un drapeau resté
   vrai, ou un bouton repeint à partir d'un état qui ne l'était plus.
   Les écritures d'`occupe` sont réparties dans six endroits (verrouiller,
   deverrouiller, deverrouillerChaine, début et finally de genererReponse,
   « Continuer », « Régénérer ») et les chaînes d'outils ajoutent un verrou de
   temps. Il suffit d'en manquer un pour que l'interface parte pour de bon.
   On fait donc converger l'état depuis la RÉALITÉ, plutôt que d'espérer que
   chaque chemin libère :
     - rien ne tourne      -> `generationsEnCours === 0`
     - aucune suite en vol -> `relanceEnCours === false`
     le verrou de chaîne ne peut être honoré que s'il est récent :
       entre le finally d'un tour et le lancement du suivant, il est le SEUL
       signal, d'où le délai maximal. Passé ce délai, une chaîne qui ne
       relance personne est morte. */
function poserVerrouChaine() { verrouChaine = true; }
function reconcilierVerrou() {
  /* Deterministe : si aucune generation ne tourne, qu'aucune relance n'est en
     vol et qu'aucune chaine d'outils ne s'execute, alors plus rien ne peut
     plus mettre occupe a true : le verrou est mort, on le retire. Aucun
     delai, donc aucune liberation prematuree pendant une longue commande. */
  const vivant = generationsEnCours > 0 || relanceEnCours === true || chaineOutilsEnCours === true;
  /* v20261007 (dl) : DELAI DE SECURITE APRES UN ARRET.
     L'arret demande est un ABORT : le finally de la generation doit deballer et
     liberer. Mais si l'appel sous-jacent ne se resout JAMAIS - un provider
     qui ignore le signal, une promesse restee en suspens - le compteur reste a
     1, la reconciliation le croit vivant, et le bouton reste sur « Arreter »
     POUR LE RESTE DE LA SESSION. C'est exactement le symptome « il reste
     bloque, un rechargement suffit » : l'etat ne vit qu'en memoire.
     Apres un arret demande, l'utilisateur n'attend plus rien : attendre
     indefiniment un abort qui ne revient pas n'est pas une garantie, c'est un
     blocage. Delai de grace pour le debaillement normal, puis on libere quoi
     qu'il arrive - l'abort a deja ete envoye partout. */
  const arretForce = arretDemandeDepuis > 0 && (Date.now() - arretDemandeDepuis) > ARRET_GRACE_MS;
  if (occupe && (!vivant || arretForce)) {
    verrouChaine = false;
    occupe = false;
    arretDemandeDepuis = 0;
    /* v20261007 (dv) — FUITE DU COMPTEUR DE GÉNÉRATIONS.
       Le déverrouillage forcé rendait `occupe` mais laissait
       `generationsEnCours` à sa valeur. Or c'est ce compteur qui conditionne
       le déverrouillage NATUREL de toute génération future :
           if (!generationsEnCours && !verrouChaine) occupe = false;
       Un compteur resté à 1 rend cette condition fausse pour toujours, et
       comme `arretDemandeDepuis` vient d'être remis à zéro, le délai de grâce
       n'est plus armé : plus rien ne peut libérer le verrou.
       Conséquence mesurée au navigateur : après un seul arrêt resté sans
       réponse, l'interface se verrouillait DÉFINITIVEMENT — chaque envoi
       suivant incrémentait puis décrémentait sans jamais retomber à zéro, le
       bouton restait sur « Arrêter la génération » et plus rien n'était
       envoyable. Seul un rechargement de page rendait la main. C'est
       exactement le symptôme « il reste bloqué, un rechargement suffit », que
       les correctifs précédents (dj/dk/dl) avaient traité par le repeint et
       le délai : le repeint était juste, la fuite, elle, restait.
       Ici la génération est définitivement abandonnée — l'arrêt a été demandé,
       le délai de grâce est expiré — donc son compte doit repartir de zéro. */
    if (arretForce) generationsEnCours = 0;
  }
  /* repeint dans tous les cas : le bouton doit refléter l'état réel, pas
     l'état au moment du dernier appel.
     v20261007 (dv) : `majBouton()` manquait. `majBoutonArret()` peint
     l'icône, mais c'est `majBouton()` qui réactive l'envoi — sans lui, le
     bouton restait inerte après une libération. */
  majBoutonArret();
  if (!occupe) majBouton();
}
/* §8.7 : libère le verrou UNIQUEMENT quand plus aucune génération ne vit —
   appelé en fin de chaîne (enchainerApresExec sans suite à lancer).
   v20261007 (dj) : BUG « bouton figé sur Arrêter ».
   `verrouChaine` était posé à `true` au début de la chaîne d'outils et
   JAMAIS remis à false — il n'était écrit qu'à un seul endroit. Or c'est lui
   qui conditionne le dé-verrouillage : `if (!generationsEnCours && !verrouChaine)`.
   Après une SEULE chaîne d'outils, `occupe` ne pouvait donc plus revenir à
   false, et le bouton restait sur « Arrêter » pour le reste de la session ; un
   nouvel appui ne pouvait plus rien annuler puisque plus rien ne tournait.
   Les points d'appel de cette fonction sont exactement les fins de chaîne
   (arrêt, plus de résultat, budget épuisé, plafond de tours, erreur) : c'est
   donc ici que les deux drapeaux doivent tomber. */
function deverrouillerChaine() {
  if (!generationsEnCours) { verrouChaine = false; occupe = false; }
  majBoutonArret();
  majBouton();
}

async function envoyer(texte) {
  if (occupe) return;
  /* §8.7 : une demande d'arrêt ne survit pas à une NOUVELLE demande. */
  chaineInterrompue = false;
  /* v20260922j (bug 12) : `let` — le contenu est RE-LU après les modales
     (le champ peut être édité pendant une modale via Tab, et l'ancien code
     écrasait cette édition avec la capture faite AVANT l'ouverture). */
  let contenu = (texte ?? saisieEl.value).trim();
  const commentairesTxt = (texte == null && typeof window !== 'undefined' && window.AthenaComments && typeof window.AthenaComments.consumeFormatted === 'function')
    ? window.AthenaComments.consumeFormatted() : '';
  if (commentairesTxt) {
    contenu = contenu ? (commentairesTxt + '\n\n' + contenu) : commentairesTxt;
  }
  if (!contenu && fichiersJoints.length === 0) return;
  /* Commande /mcp : ouvre l'inventaire des serveurs MCP — rien n'est envoyé. */
  if (/^\/mcp\b/i.test(contenu)) {
    if (texte == null) {
      saisieEl.value = '';
      ajusterSaisie(); majBouton(); majCompteurSaisie();
    }
    ouvrirPanneauMcp();
    return;
  }
  /* v20260922j (bugs 4+5) : verrou posé AVANT toute modale (double Entrée ->
     2 modales + 2 générations, 1er AbortController écrasé, ■ inactif) et
     envoi bloqué pendant un upload (fichiers silencieusement perdus +
     orphelins serveur, aucun DELETE, aucune erreur). */
  const verrouiller = () => { occupe = true; majBoutonArret(); };
  const deverrouiller = () => { occupe = false; majBoutonArret(); majBouton(); };
  if (fichiersJoints.some((f) => f.status === 'uploading')) {
    boiteModale({ titre: 'Fichier en cours d’envoi',
      message: 'Un fichier est encore en cours de transfert — attendez la fin de l’indexation ou retirez-le avant d’envoyer.',
      labelOk: 'OK', info: true }).catch(() => {});
    return;
  }
  const indexables = fichiersJoints.filter((f) => f.status === 'indexed');
  const echoues = fichiersJoints.filter((f) => f.status === 'failed');
  if (echoues.length && (contenu || indexables.length)) {
    /* v20260922j (bug 4) : les fichiers échoués ne partent JAMAIS en silence
       quand le message part quand même — confirmation explicite + purge. */
    verrouiller();
    const accord = await boiteModale({
      titre: 'Fichier non transmis',
      message: (echoues.length === 1
        ? '« ' + echoues[0].name + ' » n’a pas pu être indexé'
        : echoues.length + ' fichiers n’ont pas pu être indexés')
        + ' et ne sera' + (echoues.length > 1 ? 'ont' : '') + ' PAS transmis avec le message.',
      labelOk: indexables.length
        ? ('Envoyer sans ' + (echoues.length > 1 ? 'ces fichiers' : 'ce fichier'))
        : 'Envoyer le texte seul',
      labelAnnuler: 'Annuler',
    });
    if (!accord) return deverrouiller();
    echoues.forEach((f) => {
      if (f.file_id) fetch(API_FILES + '?id=' + f.file_id, { method: 'DELETE', signal: delaiFetch(5000) }).catch(() => {});
      const idx = fichiersJoints.indexOf(f);
      if (idx >= 0) fichiersJoints.splice(idx, 1);
    });
    afficherFichiers(); majBouton();
  }
  if (preferences.confirmationEnvoi) {
    if (!occupe) verrouiller();
    const accord = await boiteModale({ titre: 'Envoyer ce message ?', message: contenu.slice(0, 160) + (contenu.length > 160 ? '…' : ''), labelOk: 'Envoyer', labelAnnuler: 'Modifier' });
    if (!accord) return deverrouiller();
    if (texte == null) contenu = saisieEl.value.trim(); /* re-lecture (bug 12) */
    if (!contenu && indexables.length === 0) return deverrouiller();
  }
  /* v9.5 : seuls les fichiers INDEXÉS partent (file_id + nom) — le contenu
     ne transite plus par le texte du message. Filtre strict conservé. */
  const attaches = attachmentsEnvoyes();
  if (!contenu && attaches.length === 0) {
    if (fichiersJoints.length) {
      boiteModale({ titre: 'Aucun fichier exploitable',
        message: 'Aucun des fichiers joints n’a pu être indexé — retirez-les ou joignez un autre fichier.',
        labelOk: 'OK', info: true }).catch(() => {});
    }
    if (occupe) deverrouiller();
    return;
  }
  if (!occupe) verrouiller();
  const convo = conversationOuverte();
  saisieEl.value = '';
  ajusterSaisie();
  fichiersJoints = [];
  fichiersEl.value = '';
  afficherFichiers();
  majBouton();
  msgsEl.querySelector('.workspace-view')?.remove();
  const vide = msgsEl.querySelector('.examples');
  if (vide) vide.remove();
  if (convo.titre === 'Nouvelle discussion') {
    convo.titre = titreDepuis(contenu || 'Fichier : ' + attaches.map((a) => a.name).join(', '));
  }
  /* les attachments vivent sur le message (petit : file_id, nom et
     métadonnées d'affichage) — « Régénérer » les renvoie à l'identique,
     le re-rendu les affiche */
  const messageUtilisateur = { role: 'user', content: contenu };
  if (attaches.length) messageUtilisateur.attachments = attaches;
  convo.messages.push(messageUtilisateur);
  convo.maj = Date.now();
  rendreConversations();
  sauverConversations();
  bulle('user', contenu, null, { attachments: attaches });
  if (contenu) {
    saisies.push(contenu);
    if (saisies.length > 100) saisies = saisies.slice(-100);
    sauverSaisies();
    indexSaisie = saisies.length;
  }
  if (contenu && typeof window !== 'undefined' && window.AthenaHarness && typeof window.AthenaHarness.definirObjectif === 'function') {
    window.AthenaHarness.definirObjectif(convo.id, contenu);
  }
  /* v1.2 (anti-bâclage) : budget d'enchaînement neuf pour chaque demande —
     sans cette remise à zéro, une conversation déjà à 6 commandes ne
     pourrait plus jamais enchaîner. v20261007 : les 6 champs (et non 4). */
  reinitialiserChaine(convo);
  nouveauTour();
  try {
    await genererReponse(convo);
  } finally {
    /* La pastille ne vaut que pour CE message : relâchée après l'envoi. */
    if (skillForce) {
      skillForce = null;
      majChipSkill();
    }
  }
}

/* v8.6 : fin d'envoyer() extraite telle quelle en fonction partagée —
   « Régénérer » rejoue EXACTEMENT le même pipeline (panneau de raisonnement,
   annulation, badges, persistance). Préconditions : occupe === true,
   historique de convo déjà en place, bulle utilisateur déjà affichée. */
let genEpoch = 0;

async function genererReponse(convo, opts) {
  const monEpoch = genEpoch;
  /* v20260922j (bug 3) : la réponse ne doit JAMAIS être injectée dans la vue
     affichée si l'utilisateur a changé de conversation ou ouvert une vue
     (Paramètres/Projets/Compte) pendant la génération. La persistance
     (convo.messages) reste correcte ; seule la mise en forme DOM est
     conditionnée à vueOuverte(), et un toast sobre propose « Ouvrir ». */
  const vueOuverte = () => idConversation === convo.id && !msgsEl.querySelector('.workspace-view');
  /* v1.2 (audit) : SUITE dans la même bulle. Avant, chaque tour de chaîne
     (commande → résultat → nouveau tour) créait une NOUVELLE bulle
     assistant : « le modèle refait un message au lieu de continuer dans le
     même ». opts.suiteDe = la .bubble du tour précédent : on y ajoute une
     section .suite (séparateur discret + pensée + diffusion + rendu) au lieu
     d'une nouvelle rangée. L'historique persisté reste découpé par tour
     (le modèle en a besoin), seul l'AFFICHAGE est continu. */
  const suiteDe = opts && opts.suiteDe && opts.suiteDe.isConnected
    ? (opts.suiteDe.closest('.bubble') || opts.suiteDe) : null;
  /* §8.7 : verrou SYSTÉMATIQUE. Les suites (enchainerApresExec,
     relancerSiPromesse, « Continuer ») appelaient genererReponse SANS verrou :
     occupe restait false pendant tout le tour suivant, le bouton restait en
     « Envoyer » (impossible d'arrêter) et une frappe en envoyait un nouveau
     par-dessus. Un compteur rend le dé-verrouillage sûr même quand deux tours
     se chevauchent (relance synchrone avant le finally de l'appelant). */
  generationsEnCours += 1;
  arretDemandeDepuis = 0;   /* v20261007 (dl) : nouvel essai, le delai de grace repart de zero */
  occupe = true;
  majBoutonArret();
  /* verrouChaine : la réponse porte de quoi enchaîner (exec/fichiers) → le
     lock tient jusqu'à la résolution de la chaîne : le finally s'exécute
     AVANT le .then, il ne suffit plus à lui seul.
     v20261007 (dj) : le drapeau est déclaré au niveau module (avec
     generationsEnCours) — ici c'est un `let` local, invisible de
     deverrouillerChaine() et du handler d'arrêt, et il restait vrai
     pour le reste de la session. */
  let think, suiteBox = null;
  if (suiteDe) {
    /* v1.2 (discrétion) : la suite ne rejoue PAS tout le cirque « le modèle
       /* v20261007 (ey) : l etiquette « Reprise » est un mot discret, pose une seule
       fois. Elle reste dans le DOM pour la lecture d'ecran — la masquer
       (aria-hidden) revenait a annoncer une reprise invisible. */
    /* v20261007 (ey) : UNE SEULE `.suite` par tour, et UNE SEULE etiquette.
       Avant, chaque reprise créait sa propre `.suite` avec son séparateur
       pointillé et son « Suite N » — trois commandes donnaient trois lignes
       pointillées et trois numéros. Le séparateur est supprimé : la suite n'est
       pas une section, c'est la reprise du fil. Il ne reste qu'une étiquette
       discrète, posée à la CREATION de la suite, donc une seule fois par tour
       (mesuré : 1 étiquette pour 3 reprises, 0 séparateur). */
    suiteBox = suiteDe.querySelector(':scope > .suite');
    if (!suiteBox) {
      suiteBox = document.createElement('div');
      suiteBox.className = 'suite';
      suiteDe.appendChild(suiteBox);
    }
    think = suiteBox;
  } else {
    think = bulle('assistant', '', null, null, { actions: false });
  }
  /* AffectUI Thinking Loader (8-ray spinner) + shadcn Reasoning gère l’état d’attente */
  /* v7.1 : panneau « raisonnement en direct » (canal de progression NDJSON) */
  const panneau = preferences.raisonnementVisible !== false
    ? creerPanneauRaisonnement(think, vueOuverte) : null;
  try { window.__athenaTrackerActif = panneau; } catch (_) {}
  /* v20261007 (ex) : plus de panneau a replier en tete de suite. */
  if (!panneau) think.replaceChildren();
  /* v20260926b (direct) : la frappe et la réflexion s'affichent EN DIRECT. */
  const diffusion = creerZoneDiffusion(think, panneau, vueOuverte);
  diffusionActive = diffusion;
  if (!suiteBox) utilisateurRemonte = false;
  if (vueOuverte() && preferences.defilementAuto && !utilisateurRemonte) msgsEl.scrollTop = msgsEl.scrollHeight;
  controleurEnCours = new AbortController();
  /* v20261007 : le ■ doit arrêter TOUTES les générations, pas seulement la
     dernière. Un slot unique était écrasé par chaque nouvelle génération
     (relance + enchaînement d'outils + « Continuer » peuvent se chevaucher) :
     ■ n'abortait alors que la seconde, la première continuait d'écrire dans
     la même bulle. */
  ctrlsGenerations.add(controleurEnCours);
  const ctrlGenLocal = controleurEnCours;
  let r = null;
  /* v1.2 (anti-bâclage) : les pièces de TOUS les messages utilisateur
     accompagnent l'appel (dédoublonnées par file_id, 10 au plus) — avant,
     seul le dernier message comptait et une question de suivi perdait le
     fichier. « Régénérer » rejoue à l'identique. */
  const piecesTour = [];
  const vusTour = new Set();
  for (const m of convo.messages) {
    if (!m || m.role !== 'user' || !Array.isArray(m.attachments)) continue;
    for (const a of m.attachments) {
      if (!a || !a.file_id || vusTour.has(a.file_id)) continue;
      vusTour.add(a.file_id);
      piecesTour.push(a);
      if (piecesTour.length >= MAX_PIECES) break;
    }
    if (piecesTour.length >= MAX_PIECES) break;
  }
  /* v20260926a : le contenu TEXTUEL lu à l'ajout (mémoire de session) est
     ajouté ici, au moment de l'appel — les conversations stockent file_id,
     name et des métadonnées d'affichage, jamais le contenu. */
  const attachesTour = enrichirPieces(piecesTour);
  try {
    r = await appelerApi(preparerHistorique(convo.messages), controleurEnCours.signal,
      panneau ? (ev) => panneau.ajouter(ev) : null, attachesTour,
      (ev) => diffusion.ingerer(ev));
  } catch (err) {
    if (err && err.name === 'AbortError') {
      if (vueOuverte()) {
        const dejaAfficheStop = (diffusion && typeof diffusion.texte === 'function')
          ? diffusion.texte() : '';
        const penseeStop = (diffusion && typeof diffusion.pensee === 'function')
          ? diffusion.pensee() : '';
        const etapesStop = (panneau && panneau.etapes.length) ? panneau.etapes.slice() : [];
        if (penseeStop && penseeStop.trim() && !etapesStop.some((e) => e && e.etape === 'texte')) {
          etapesStop.push({ etape: 'texte', message: penseeStop.slice(0, 4000) });
        }
        if (suiteBox) {
          if (dejaAfficheStop.trim()) {
            const mdStop = document.createElement('div');
            mdStop.className = 'md';
            mdStop.appendChild(formater(dejaAfficheStop));
            suiteBox.appendChild(mdStop);
            convo.messages.push({
              role: 'assistant',
              content: dejaAfficheStop,
              tronquee: true,
              raisonnement: etapesStop.length ? etapesStop : null,
            });
            convo.maj = Date.now();
            sauverConversations();
          }
          try { suiteBox.querySelectorAll(':scope > .diffusion').forEach((z) => z.remove()); } catch {}
          assurerActionsSurRangee(suiteDe, dejaAfficheStop);
        } else {
          const rangeePensee = think.closest ? think.closest('.row') : null;
          if (rangeePensee) rangeePensee.remove();
          if (dejaAfficheStop.trim()) {
            convo.messages.push({
              role: 'assistant',
              content: dejaAfficheStop,
              tronquee: true,
              raisonnement: etapesStop.length ? etapesStop : null,
            });
            convo.maj = Date.now();
            sauverConversations();
            const bStop = bulle('assistant', dejaAfficheStop, null, {
              raisonnement: etapesStop.length ? etapesStop : null,
            }, { actions: false });
            assurerActionsSurRangee(bStop, dejaAfficheStop);
          } else {
            const derniereBot = msgsEl ? msgsEl.querySelector('.row.bot:last-of-type') : null;
            if (derniereBot) assurerActionsSurRangee(derniereBot, '');
          }
        }
      }
      return;
    }
    r = { ok: false, erreur: 'Erreur inattendue.' };
  }
  /* v20260926d (kimi) : final PARTIEL (cascade stoppée côté shim pour ne pas
     doublonner) — la frappe déjà affichée devient la réponse, marquée. */
  if (r && r.ok && r.partiel) {
    const textePartiel = (r.reponse && r.reponse.trim()) ? r.reponse : diffusion.texte();
    r.reponse = textePartiel || '';
  }
  /* v1.2 (fuite raisonnement) : la réponse FINALE est nettoyée avant d'être
     rendue, persistée et renvoyée dans l'historique — la pensée du modèle ne
     survit nulle part (l'affichage live est déjà nettoyé dans ingerer()). */
  if (r && r.ok && typeof r.reponse === 'string') {
    const fluxTexte = (diffusion && typeof diffusion.texte === 'function') ? diffusion.texte() : '';
    if (!r.reponse.trim() && fluxTexte.trim()) {
      r.reponse = fluxTexte;
    }
    r.reponse = nettoyerCoT(r.reponse);
  }
  /* v20260926b (direct) : chemin tamponné (aucun jeton reçu) — on révèle le
     texte final en machine à écrire plutôt que de l'afficher d'un bloc.
     Placé APRÈS le try/catch : ici r porte la réponse (jamais dans le catch). */
  if (r && r.ok && !r.jetonsRecus && vueOuverte()) {
    try { await diffusion.reveler(r.reponse); } catch (e) { /* rendu final direct */ }
  }
  /* v7.1.1 : si le panneau vivant n'a reçu AUCUN événement (repli JSON,
     flux coupé avant la 1re étape) mais que la réponse finale porte des
     étapes, on les utilise quand même */
  /* v20261007 : le `final` porte désormais le raisonnement AGRÉGÉ envoyé par le
     shim (texte, pas tableau d'étapes). On le convertit en une étape 'texte'
     pour que le panneau dépliable l'affiche et qu'il soit PERSISTÉ — sinon il
     était perdu (il n'était persisté que via la frappe, tronquée à 4 000
     caractères, et totalement absent en repli JSON). */
  let etapesRaisonnement = (panneau && panneau.etapes.length) ? panneau.etapes.slice() : [];
  if (!etapesRaisonnement.length && r && typeof r.raisonnement === 'string' && r.raisonnement.trim()) {
    etapesRaisonnement = [{ etape: 'texte', message: r.raisonnement.slice(0, 8000) }];
  }
  if (!etapesRaisonnement.length && Array.isArray(r && r.raisonnement)) {
    etapesRaisonnement = r.raisonnement.slice();
  }
  /* v20260926g : le texte CONTINU (jetons) est persisté tel quel sous
     etape:'texte' — jamais de tranches. */
  const penseeVive = diffusion && diffusion.pensee ? diffusion.pensee() : '';
  /* v20260926g-revue : pas de doublon si le texte existe déjà (rejeu,
     provider non-SSE qui le renvoie). */
  if (penseeVive && penseeVive.trim()
    && !etapesRaisonnement.some((e) => e && (e.etape === 'texte' || String(e.message || '').includes(penseeVive.slice(0, 80))))) {
    etapesRaisonnement.push({ etape: 'texte', message: penseeVive.slice(0, 4000) });
  }
  try {
    if (panneau) panneau.finaliser();
    /* v20260922m (F3) : si l'utilisateur a changé de conversation ou ouvert
       une vue pendant le stream, msgsEl.replaceChildren() a DÉTACHÉ la bulle
       « réfléchit… » — think.parentElement === null. L'ancien code exécutait
       think.parentElement.remove() sans garde → TypeError → occupe coincé
       (génération « fantôme »). Garde + retrait via closest('.row').
       v1.2 (suite) : en mode suite, think EST la section partagée dans la
       bulle commune — on ne la retire surtout pas, on retire juste
       l'indicateur animé. */
    const indicateurPensee = think.querySelector ? think.querySelector(':scope > .thinking') : null;
    if (suiteBox) {
      if (indicateurPensee) indicateurPensee.remove();
      /* v1.2 (audit rendu) : en mode suite, la zone de diffusion du tour a
         déjà servi (son contenu est rendu en .md juste après) — la laisser
         accumulait des dizaines de zones orphelines avec leur rendu
         progressif (mesuré : 28 .diffusion et 114 <pre> pour une seule
         réponse). On la retire, le panneau replié reste consultable. */
      try {
        suiteBox.querySelectorAll(':scope > .diffusion').forEach((z) => z.remove());
      } catch {}
    } else {
      const rangeePensee = think.closest ? think.closest('.row') : null;
      if (rangeePensee) rangeePensee.remove();
    }
    if (r && r.ok) {
      const reponseVue = vueOuverte();
      /* v1.2 : `r.reponse` est déjà le texte PUR du modèle — le raisonnement
         vit à part (etapesRaisonnement) et n'est jamais renvoyé au modèle
         (preparerHistorique ne lit que m.content). Référencer `bAssist`
         ici était un bug : il est déclaré plus bas dans le bloc `if`, donc
         TDZ → ReferenceError → la boucle exec ne démarrait jamais (le
         défaut exact « la requête s'arrête après une commande »). */
      if (r.compaction && r.compaction.summary && Array.isArray(convo.messages)) {
        const kept = r.compaction.kept || 6;
        convo.compaction = {
          summary: String(r.compaction.summary),
          kept,
          cutIndex: Math.max(0, convo.messages.length - kept),
          atIndex: convo.messages.length,
          reduced: r.compaction.reduced || 0,
          at: Date.now(),
        };
        afficherMarqueurCompact();
        notifier('compact');
      }
      convo.messages.push({ role: 'assistant', content: String(r.reponse || ''), outil: r.outil || null, verification: r.verification || null, rag: r.rag || null, raisonnement: etapesRaisonnement.length ? etapesRaisonnement : null, ...(Array.isArray(r.tool_calls) && r.tool_calls.length ? { tool_calls: r.tool_calls } : {}) });
      convo.maj = Date.now();
      rendreConversations();
      sauverConversations();
      if (reponseVue) {
        /* v1.2 (suite) : en mode suite, pas de nouvelle bulle — le rendu de
           ce tour S'AJOUTE à la bulle partagée, avec le panneau vivant déjà
           en place (créé dans suiteBox). bAssist désigne ici le conteneur du
           tour : la bulle entière en mode normal, la section en mode suite. */
        let bAssist, conteneurTour;
        if (suiteBox) {
          const md = document.createElement('div');
          md.className = 'md';
          md.appendChild(formater(r.reponse));
          regrouperOutilsDansConteneur(md);
          suiteBox.appendChild(md);
          fusionnerGroupesOutilsSuite(suiteBox);
          bAssist = suiteDe;
          conteneurTour = suiteBox;
          assurerActionsSurRangee(suiteDe, '');
          defilerSiBas();
        } else {
          bAssist = bulle('assistant', r.reponse, r.outil, { verification: r.verification, rag: r.rag, raisonnement: (!(panneau && panneau.aContenu && panneau.aContenu()) && etapesRaisonnement.length) ? etapesRaisonnement : null });
          conteneurTour = bAssist;
        }
        /* Conserve la ligne Réflexion et le Progress Tracker d’actions en tête de la bulle finale. */
        const cibleTete = suiteBox || bAssist;
        if (panneau && panneau.trackerEl && panneau.aActions && panneau.aActions()) {
          if (!cibleTete.contains(panneau.trackerEl)) cibleTete.insertBefore(panneau.trackerEl, cibleTete.firstChild);
        }
        if (panneau && panneau.el && (!panneau.aContenu || panneau.aContenu())) {
          if (!cibleTete.contains(panneau.el)) cibleTete.insertBefore(panneau.el, cibleTete.firstChild);
        }
        /* Mémorise le modèle réellement servi (utile en mode auto pour effort & contexte). */
        if (r && (r.model || r.modele)) {
          const idServi = String(r.model || r.modele);
          dernierModeleServi = { id: idServi, name: idServi };
          try { majBadgeContexte(); majBadgeEffort(); } catch (_) {}
        }
        /* Flux assistant épuré : pas de bouton Entraînement parasite. */
        /* v1.2 (anti-bâclage) : réponse coupée par le budget (finish length) —
           badge persistant dans la bulle + toast : ce n'est pas le modèle qui
           bâcle, c'est la limite. v banc 20261006 (§8.2) : le bouton
           « Continuer » envoie « continue » et la suite s'écrit DANS LA MÊME
           bulle (mécanique suiteDe déjà en place pour l'exec). */
        if (r.tronquee) {
          /* §8.7 : le texte « Réponse coupée par la limite du modèle. » est
             retiré (badge = bouton seul, sans phrase d'erreur en incrustation ;
             le toast équivalent aussi). Le bouton « Continuer » et son
             infobulle restent — le mécanisme suite est inchangé. */
          const badge = document.createElement('div');
          badge.className = 'coupe-badge';
          const btnCont = document.createElement('button');
          btnCont.type = 'button';
          btnCont.className = 'coupe-continue ui-button'; btnCont.dataset.variant = 'secondary'; btnCont.dataset.size = 'sm';
          btnCont.textContent = 'Continuer';
          btnCont.title = 'Renvoyer « continue » — la suite s\'écrit dans la même bulle.';
btnCont.addEventListener('click', () => {
               if (occupe) { notifier('Une réponse est déjà en cours.'); return; }
               btnCont.disabled = true;
               occupe = true;
               majBoutonArret();
               /* Q1 : une continuation est une NOUVELLE demande (nouveau tour de
                  requêtes) — sinon elle hériterait du quota déjà consommé par la
                  réponse tronquée qu'elle reprend. */
               nouveauTour();
               convo.messages.push({
              role: 'user',
              content: 'Continue exactement là où ta dernière réponse s\'est arrêtée. '
                + 'Reprends sans répéter ce qui a déjà été écrit.',
            });
            convo.maj = Date.now();
            try { rendreConversations(); sauverConversations(); } catch (_) {}
            const partagee = conteneurTour && conteneurTour.closest
              ? (conteneurTour.closest('.bubble') || conteneurTour) : conteneurTour;
            genererReponse(convo, partagee ? { suiteDe: partagee } : undefined).catch(() => {});
          });
          badge.appendChild(btnCont);
          conteneurTour.appendChild(badge);
        }
/* v1.2 (anti-bâclage, item 10) : la voie servie s'affichait sous la réponse
           (« via <modèle> »).
           v20261007 (ey) : SUPPRIMEE. Elle répétait le modèle sous chaque tour,
           alors que la réponse est deja signee par le fil. La trace de debug
           (modele servi, fin, tokens, latence) reste consommee par
           dernierTracer et part dans le journal de debogage — seul l'affichage
           disparaît. Verifie : aucun test et aucune sonde ne lisaient
           `.voie-modele` ni `data-voie` (le commentaire qui l'annonçait
           datait d'une epoque ou les tests le faisaient). */
if (dernierTracer) { try { dernierTracer = null; } catch (_) {} }
        /* v20260926a : exécution AUTOMATIQUE des blocs ```athena-exec
           (préférence executionAuto — OFF PAR DÉFAUT, cf.
           preferencesParDefaut : ce commentaire affirmait « ON par défaut »
           alors que le code et le libellé du réglage disent l'inverse. C'est
           l'utilisateur qui clique « Exécuter », choix sûr pour un shell local)
           — la commande part
           seule sur l'agent local 127.0.0.1:3020, sans modale : c'est le
           modèle qui « appuie ». Chemin emprunté UNIQUEMENT sur une
           réponse fraîche : rejeu, rechargement et réouverture d'une
           conversation ne ré-exécutent rien.
           v1.2 (anti-bâclage) : le .then rend la sortie au modèle pour qu'il
           POURSUIVE l'analyse — sans cela il s'arrêtait à la 1re commande.
           v1.2 (suite) : on transmet la bulle partagée pour que le tour
           suivant continue DANS LA MÊME bulle, et le conteneur du tour
           pour ne scanner que les NOUVEAUX blocs. */
        if (preferences.executionAuto !== false) {
          /* §8.7 : le verrou TIENT pendant que la chaîne vit (commandes en
             cours + suite suivante) — sinon le bouton repassait en
             « Envoyer » entre les tours et la conversation n'était plus
             arrêtable après une suite. */
          poserVerrouChaine();
          /* v20261007 (dk) : la chaîne s'exécute — le verrou doit être tenu
             même si aucune génération ne tourne entre deux tours, et une
             commande peut durer des minutes. */
          chaineOutilsEnCours = true;
          /* v1.2 (audit 14:27) : UNE SEULE chaîne avec commandes + fichiers.
             Avant, les fichiers partaient en fire-and-forget : le modèle ne
             savait jamais où son fichier avait atterri, devinait un chemin,
             et l'exec suivante échouait dessus.
             v20261007 (2 défauts corrigés) :
             a) SÉQUENCE, pas parallèle — un tour qui écrit `a.txt` puis lance
                une commande lisant `a.txt` voyait la commande partir AVANT
                l'écriture, et `[...resExec, ...resFich]` mentait sur
                l'ordre chronologique des résultats ;
             b) relancerSiPromesse() attend désormais la fin de cette chaîne
                (il était appelé juste après, sans await → deux générations
                concurrentes possibles, controleurEnCours écrasé, ■ inopérant
                sur la première). */
          /* Fichiers & patches D’ABORD, puis commandes & exécutions (.run-bloc / .exec-bloc) :
             un modèle qui crée app.py et lance athena-run app.py dans le même tour réussit du 1er coup. */
          autoFileBlocs(conteneurTour)
            .then((resFich) => autoExecBlocs(conteneurTour).then((resExec) => [resFich, resExec]))
            .then(([resFich, resExec]) => {
              const allRes = [...resFich, ...resExec];
              const aPlanBloc = Boolean(conteneurTour && conteneurTour.querySelector && conteneurTour.querySelector('.plan-bloc'));
              if (!allRes.length && aPlanBloc) {
                const restePlan = planActif().some((l) => /^\[(?:-| )\]/.test(String(l).trim()));
                if (restePlan) {
                  allRes.push({ ok: true, commande: 'update_plan', stdout: 'Plan mis à jour. Poursuis l\'étape en cours.' });
                }
              } else if (allRes.length && !aPlanBloc && planActif().length && window.AthenaPlanUI && typeof window.AthenaPlanUI.autoAdvance === 'function') {
                const okRun = allRes.every((r) => r && r.ok !== false);
                if (okRun) {
                  const nextL = window.AthenaPlanUI.autoAdvance();
                  if (nextL.length) planEtapes = nextL;
                }
              } else if (!allRes.length && !aPlanBloc && planActif().length && window.AthenaPlanUI && typeof window.AthenaPlanUI.markAllDone === 'function') {
                const doneL = window.AthenaPlanUI.markAllDone();
                if (doneL.length) planEtapes = doneL;
              }
              enchainerApresExec(convo, allRes, bAssist);
              relancerSiPromesse(convo, conteneurTour);
            })
            .catch((eCh) => {
              if (window.console && console.warn) console.warn('chaine d\'outils interrompue', eCh);
              deverrouillerChaine();
            })
            .finally(() => { chaineOutilsEnCours = false; });
        } else {
          /* Mode manuel : exécution auto UNIQUEMENT des opérations 100 % sûres :
             - VFS + auto-lint syntaxique sur .file-bloc / .patch-bloc ;
             - lecture seule (.read-bloc) ;
             - exécution/test dans le sandbox navigateur isolé (.run-bloc JS/HTML/Python).
             Les commandes shell locales (.exec-bloc) restent sur clic utilisateur. */
          const aOutilsSurs = conteneurTour && conteneurTour.querySelector
            && conteneurTour.querySelector('.file-bloc, .patch-bloc, .read-bloc, .run-bloc');
          if (aOutilsSurs) {
            poserVerrouChaine();
            chaineOutilsEnCours = true;
            autoFileBlocs(conteneurTour, { vfsSeul: true })
              .then((resFich) => autoExecBlocs(conteneurTour, { securiseUniquement: true }).then((resExec) => [...resFich, ...resExec]))
              .then((tous) => {
                if (tous && tous.length) {
                  enchainerApresExec(convo, tous, bAssist);
                } else {
                  deverrouillerChaine();
                }
                relancerSiPromesse(convo, conteneurTour);
              })
              .catch((eSur) => {
                if (window.console && console.warn) console.warn('outils sûrs interrompus', eSur);
                deverrouillerChaine();
              })
              .finally(() => { chaineOutilsEnCours = false; });
          } else {
            relancerSiPromesse(convo, conteneurTour);
          }
        }
      } else {
        notifier('Réponse prête dans « ' + convo.titre + ' »', { label: 'Ouvrir', action: () => ouvrirConversation(convo.id) });
      }
    } else {
      /* v20261007 : NE PAS perdre la frappe affichée. La rangée de diffusion
         vient d'être retirée (rangeePensee.remove() ci-dessus) — sans ce
         rattrapage, tout ce que l'utilisateur avait lu à l'écran disparaissait
         au premier hoquet réseau, remplacé par une phrase d'erreur. On rend
         le partiel (marqué) et on le PERSISTE dans l'historique. */
      const dejaAfficheErr = (diffusion && typeof diffusion.texte === 'function')
        ? diffusion.texte() : '';
      if (dejaAfficheErr.trim()) {
        /* la CAUSE est conservée avec le partiel : après un F5, l'historique
           doit expliquer pourquoi la réponse s'arrête là (sinon on ne le sait
           qu'en regardant l'écran, et l'écran a disparu). */
        r.reponse = dejaAfficheErr + '\n\n[…réponse interrompue après '
          + dejaAfficheErr.length + ' caractères — '
          + String(r.erreur || 'suite non reçue').slice(0, 160) + '…]';
        convo.messages.push({ role: 'assistant', content: r.reponse, tronquee: true });
        convo.maj = Date.now();
        sauverConversations();
      }
      if (vueOuverte()) {
        /* v20261007 (fd) : `actions: false` sur le bandeau d ERREUR. La barre y
           proposait « Regenerer », « Copier » : copier un message d erreur ne
           sert a rien, et le bouton Regenerer existe deja dans l erreur
           elle-meme quand elle est reprenable. */
        const bErr = bulle('assistant', r ? r.erreur : 'Erreur inattendue.', null, null, { actions: false });
        if (dejaAfficheErr.trim()) {
          const mdPartiel = document.createElement('div');
          mdPartiel.className = 'md';
          mdPartiel.appendChild(formater(r.reponse));
          bErr.appendChild(mdPartiel);
        }
        /* v7.1 : même en échec, les étapes observées restaient consultables.
           v20261007 (ex) : plus d'affichage ; l'export les garde. */
        /* v20261007 : la CHAÎNE DE CASCADE sous l'erreur — « #1 gemma → HTTP 429
           en 2 s · #2 nemotron → timeout 300 s · #3 pollinations → OK » est la
           seule chose qui explique un échec. Elle est repliée pour ne pas
           encombrer, mais elle est là. */
        if (r && Array.isArray(r.chain) && r.chain.length > 1) {
          try {
            const det = document.createElement('details');
            det.className = 'chain-detail';
            const sum = document.createElement('summary');
            sum.textContent = 'Détail de la cascade (' + r.chain.length + ' modèles)';
            det.appendChild(sum);
            const ul = document.createElement('ul');
            r.chain.forEach((m) => {
              const li = document.createElement('li');
              li.textContent = '#' + (m.rang || '?') + ' ' + (m.nom || m.id || '?') + ' — '
                + (m.ok ? 'réponse en ' + Math.round((m.ms || 0) / 100) / 10 + ' s'
                  : (m.statut ? 'HTTP ' + m.statut : 'échec') + ' après '
                    + Math.round((m.ms || 0) / 100) / 10 + ' s'
                    + (m.essais > 1 ? ' (' + m.essais + ' tentatives)' : '')
                    + (m.raison ? ' — ' + m.raison : ''));
              ul.appendChild(li);
            });
            det.appendChild(ul);
            bErr.appendChild(det);
          } catch (_) {}
        }
      } else {
        notifier('Échec de la génération — « ' + convo.titre + ' »', { label: 'Ouvrir', action: () => ouvrirConversation(convo.id) });
      }
    }
  } catch (e) {
    /* v20260922m (F3) : un souci de rendu ne doit JAMAIS laisser l'interface
       « occupée » — l'état est rétabli ci-dessous quoi qu'il arrive. */
    if (console && console.warn) console.warn('rendu de la réponse : erreur non fatale', e);
  } finally {
    /* v20261007 : panneau.finaliser() était appelé DANS le try (ligne ~5692)
       → sur le chemin AbortError (avant le try, et sur une exception de
       rendu) il n'était jamais appelé : le setInterval du compteur tournait
       à 1 Hz sur un panneau mort (« Réflexion en cours… 214 s »), et en mode
       SUITE le panneau reste connecté dans la bulle partagée donc rien ne
       l'auto-nettoyait. Idempotent (finaliser efface l'interval). */
    try { if (panneau && panneau.finaliser) panneau.finaliser(); } catch (eFin) {}
    diffusionActive = null;
    relanceEnCours = false;
    /* v20261007 : le contrôleur n'est relâché qu'ici. Avant il était remis à
       null AVANT la machine à écrire de repli (revealer), donc le bouton ■
       affichait « Arrêter » et ne pouvait rien annuler : jusqu'à ~7 s de
       frappe non interruptible, occupe bloqué, texte non persisté si F5. */
controleurEnCours = null;
    if (ctrlGenLocal) ctrlsGenerations.delete(ctrlGenLocal);
    if (vueOuverte() && preferences.defilementAuto && !utilisateurRemonte) defilerSiBas();
    if (monEpoch === genEpoch) {
      generationsEnCours = Math.max(0, generationsEnCours - 1);
      if (!generationsEnCours && !verrouChaine) occupe = false;
      majBoutonArret();
      majBouton();
    }
    if (vueOuverte()) { try { saisieEl.focus({ preventScroll: true }); } catch (_) {} }
  }
}
/* v9.4 — limite de saisie (audit : aucune borne) : 8 000 caractères, côté
   client (= borne `question` du sidecar). Le
   compteur n'apparaît qu'à l'approche de la limite — sobre par défaut. */
function majMirrorSaisie() {
  if (!saisieMirrorEl) return;
  const valeur = saisieEl.value;
  saisieMirrorEl.replaceChildren();
  if (!valeur) return;
  const commande = valeur.match(/^\/[^\s]+/);
  if (!commande) {
    saisieMirrorEl.textContent = valeur;
    return;
  }
  const bleu = document.createElement('span');
  bleu.className = 'commande';
  bleu.textContent = commande[0];
  saisieMirrorEl.append(bleu, document.createTextNode(valeur.slice(commande[0].length)));
}
function ajusterSaisie() {
  majMirrorSaisie();
  /* v20260926i : 44 px de départ (min-height carte), +24 px/ligne jusqu'à
     ~424 px puis scroll interne. Mesure explicite (scrollHeight) : robuste
     partout, sans dépendre de field-sizing. */
  saisieEl.style.height = 'auto';
  /* v20261007 (ep) : le calcul soustrait 10px, qui était le `padding` de la
     boîte (contenu + 10 = boîte). Ce padding a été mis à zéro pour centrer le
     texte : soustraire 10px retirait alors de la hauteur RÉELLEMENT VUE, et la
     zone gardait 10px de vide sous le texte — que le CSS ne pouvait pas
     corriger, la hauteur étant posée en ligne par cette fonction.
     On mesure donc la boîte elle-même, sans soustraction : le plancher 24px et
     le plafond 404px restent, seule la formule change. */
  const h = Math.min(404, Math.max(24, saisieEl.scrollHeight));
  saisieEl.style.height = h + 'px';
  saisieEl.style.overflowY = saisieEl.scrollHeight > h + 1 ? 'auto' : 'hidden';
  /* v20260926l : le miroir suit le scroll du champ (au-delà de 424 px le
     champ défile sous un miroir figé — caret détaché du texte). */
  if (saisieMirrorEl) saisieMirrorEl.scrollTop = saisieEl.scrollTop;
  if (typeof majLayoutComposeur === 'function') majLayoutComposeur();
}
/* v1.2 (anti-bâclage, item 17) : 8000 = borne `question` du sidecar (au-delà,
   la passerelle garde la queue). */
const MAX_SAISIE = 100000;
saisieEl.maxLength = MAX_SAISIE;
function majCompteurSaisie() {
  if (!compteurSaisieEl) return;
  const n = saisieEl.value.length;
  const proche = n >= MAX_SAISIE - 400;
  compteurSaisieEl.textContent = n + ' / ' + MAX_SAISIE;
  compteurSaisieEl.classList.toggle('visible', proche);
  compteurSaisieEl.classList.toggle('limite', n >= MAX_SAISIE);
}
/* §8.7 (arrêt obligatoire) : registre des contrôleurs de flux d'exécution
   — l'arrêt de la conversation doit couvrir TOUT ce qui tourne, pas seul
   le contrôleur de génération en cours. */
function arreterFluxExecs() {
  const jeu = window.__athenaCtrlsExec;
  if (!jeu) return;
  for (const c of jeu) { try { c.abort(); } catch (eC) {} }
}
/* §8.7 : tue l'arbre des commandes côté agent (l'abort client ne coupe
   que le flux — le process serveur continuerait jusqu'au timeout et son
   résultat rejoindrait la chaîne). Best effort : agent absent = rien. */
function tuerExecsAgent() {
  try {
    fetch('/api/kill', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    }).catch(() => {});
  } catch (eK) {}
}
$('form').addEventListener('submit', (e) => {
  e.preventDefault();
  if (occupe) {
    /* Arrêt IMMÉDIAT (0 ms) : libère l'interface instantanément, coupe tous les
       flux HTTP, commandes shell, machine à écrire, réflexion et sous-agents. */
    genEpoch += 1;
    chaineInterrompue = true;
    chaineOutilsEnCours = false;
    relanceEnCours = false;
    verrouChaine = false;
    generationsEnCours = 0;
    occupe = false;
    arretDemandeDepuis = 0;
    dernierStop = Date.now();

    arreterFluxExecs();
    tuerExecsAgent();
    try {
      if (window.AthenaOrchestrator && typeof window.AthenaOrchestrator.cancelAllSubagents === 'function') {
        window.AthenaOrchestrator.cancelAllSubagents();
      }
    } catch (_) {}
    if (diffusionActive && typeof diffusionActive.arreter === 'function') {
      try { diffusionActive.arreter(); } catch (_) {}
    }
    try {
      if (window.__athenaTrackerActif && typeof window.__athenaTrackerActif.finaliser === 'function') {
        window.__athenaTrackerActif.finaliser();
      }
    } catch (_) {}

    ctrlsGenerations.forEach((c) => { try { c.abort(); } catch (_) {} });
    ctrlsGenerations.clear();
    if (controleurEnCours) {
      try { controleurEnCours.abort(); } catch (_) {}
      controleurEnCours = null;
    }

    majBoutonArret();
    majBouton();
    try { saisieEl.focus({ preventScroll: true }); } catch (_) {}
    return;
  }
  envoyer();
});
saisieEl.addEventListener('input', () => { ajusterSaisie(); majBouton(); majCompteurSaisie(); gererMenuSkills(); });
saisieEl.addEventListener('scroll', () => { if (saisieMirrorEl) saisieMirrorEl.scrollTop = saisieEl.scrollTop; });
saisieEl.addEventListener('keydown', (e) => {
  /* Menu « / » : navigation (↑ ↓ Entrée Tab Échap) PRISE AVANT l'historique
     de saisie — sinon Entrée enverrait le message au lieu de choisir. */
  if (gererToucheMenu(e)) return;
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    if (!occupe) envoyer();
    return;
  }
  if (e.key === 'ArrowUp') {
    if (saisies.length === 0) return;
    e.preventDefault();
    if (indexSaisie === saisies.length) brouillon = saisieEl.value;
    if (indexSaisie > 0) {
      indexSaisie--;
      saisieEl.value = saisies[indexSaisie];
      ajusterSaisie();
      saisieEl.setSelectionRange(saisieEl.value.length, saisieEl.value.length);
    }
  } else if (e.key === 'ArrowDown') {
    if (indexSaisie >= saisies.length) return;
    e.preventDefault();
    indexSaisie++;
    if (indexSaisie >= saisies.length) {
      saisieEl.value = brouillon;
      indexSaisie = saisies.length;
    } else {
      saisieEl.value = saisies[indexSaisie];
    }
    ajusterSaisie();
    saisieEl.setSelectionRange(saisieEl.value.length, saisieEl.value.length);
  }
});
attacherEl.addEventListener('click', () => fichiersEl.click());
fichiersEl.addEventListener('change', () => {
  const fichiers = Array.from(fichiersEl.files || []);
  fichiersEl.value = ''; /* permet de resélectionner le même fichier */
  ajouterFichiers(fichiers);
});
/* v20261007 (do) — DÉPOSER DES FICHIERS SUR LE COMPOSEUR.
   Le seul moyen d'attacher un fichier était le bouton « Attacher ». On accepte
   désormais le glisser-déposer sur toute la zone de saisie, avec un retour
   visuel (la zone s'illumine) et un compteur de fichiers déposés.
   Volontairement limité aux FICHIERS : un glisser de texte ou d'URL depuis une
   autre page écraserait le brouillon en cours — on n'accepte donc que
   `dataTransfer.files`, et on laisse le behaviorspar défaut du navigateur
   ailleurs. Pendant une génération on n'ajoute rien (le message est déjà parti,
   la pièce jointe arriverait dans le tour suivant sans que ce soit voulu). */
(function initDepotFichiers() {
  const zone = document.querySelector('.saisie-zone') || saisieEl.parentElement;
  if (!zone) return;
  let profondeur = 0;
  const porte = (e) => Array.from(e.dataTransfer && e.dataTransfer.types || []).includes('Files');
  const marquer = (actif) => zone.classList.toggle('depot-fichiers', actif);
  zone.addEventListener('dragenter', (e) => {
    if (!porte(e)) return;
    profondeur++;
    marquer(true);
  });
  zone.addEventListener('dragover', (e) => {
    if (!porte(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  });
  zone.addEventListener('dragleave', () => {
    profondeur = Math.max(0, profondeur - 1);
    if (!profondeur) marquer(false);
  });
  zone.addEventListener('drop', (e) => {
    if (!porte(e)) return;
    e.preventDefault();
    profondeur = 0;
    marquer(false);
    const fichiers = Array.from(e.dataTransfer.files || []);
    if (!fichiers.length) return;
    if (occupe) {
      notifier('Réponse en cours — le fichier sera joint au prochain message.');
    }
    ajouterFichiers(fichiers);
  });
})();
nouvelleDiscussionEl.addEventListener('click', () => nouvelleDiscussion());
/* v20260926m : tuiles retirées du DOM — gardes nulles (pas de crash). */
$('telecharger-conversations')?.addEventListener('click', () => exporterToutesConversations());
/* v20261007 (dw) : #ouvrir-journal retiré sur demande — cet écouteur part avec
   le bouton. `afficherJournal()` n'est PLUS appelé ici : c'était le clic qui
   ouvrait la vue, et l'appeler au chargement aurait forcé l'ouverture du
   journal au démarrage. La fonction reste appelée depuis le HUD journal. */
/* #filtre-discussions retiré. */
/* v20261007 (dq) : l'écouteur #ajouter-projet part avec le bloc « Projets ». */
ouvrirCompteEl.addEventListener('click', () => {
  const estOuvert = !menuCompteEl.hidden;
  menuCompteEl.hidden = estOuvert;
  ouvrirCompteEl.setAttribute('aria-expanded', String(!estOuvert));
});
/* Panneau fichiers & vue code extrait vers docs/chat-files-panel.js */

/* ---------- Barre latérale rétractable (état mémorisé, Ctrl + B) ---------- */
function majBasculeSidebar() {
  if (!basculeSidebarEl) return;
  const fermee = preferences.sidebarVisible === false;
  basculeSidebarEl.title = fermee ? 'Afficher la barre latérale' : 'Masquer la barre latérale';
  basculeSidebarEl.setAttribute('aria-label', basculeSidebarEl.title);
  basculeSidebarEl.setAttribute('aria-expanded', String(!fermee));
}
function basculerSidebar() {
  if (pageDemoEl && pageDemoEl.classList.contains('hud-ouvert')) adaptationHudManuelle = true;
  enregistrerPreference('sidebarVisible', preferences.sidebarVisible === false);
  evaluerAdaptationHud();
}
if (basculeSidebarEl) basculeSidebarEl.addEventListener('click', basculerSidebar);
window.addEventListener('keydown', (e) => {
  if (e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey && e.key.toLowerCase() === 'b') {
    e.preventDefault();
    basculerSidebar();
  }
  // AUDIT UI : le raccourci listé « Alt + N » n'avait jamais de gestionnaire
  if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && e.key.toLowerCase() === 'n') {
    e.preventDefault();
    nouvelleDiscussion();
  }
  /* v20260922j (bug 13) : le raccourci documenté « + » n'était pas branché
     et Ctrl + E est réservé par le navigateur (recherche) — Alt + A joint
     un fichier, Alt + E exporte (Ctrl + E conservé en alias silencieux). */
  if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && e.key.toLowerCase() === 'a') {
    e.preventDefault();
    fichiersEl.click();
  }
  if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && e.key.toLowerCase() === 'e') {
    e.preventDefault();
    exporterConversation(idConversation);
  }
  if (e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey && e.key.toLowerCase() === 'e') {
    e.preventDefault();
    exporterConversation(idConversation);
  }
});
/* Les conversations sont rendues dynamiquement (rendreConversations) */

/* (Fond 3D Three.js supprimé — voir note en tête de fichier) */

/* ---------- Régénération de la dernière réponse (v8.6, section isolée) ----------
   Le bouton « ↻ Régénérer » sous la dernière réponse (btn-regenerer) a été
   retiré de l'interface ; la fonction reste accessible par le menu d'actions
   du message et le raccourci Alt + R. Elle supprime la réponse de
   l'historique et rejoue le pipeline d'envoi (genererReponse). Sert aussi
   de « réessayer » après une erreur ou une interruption (bulle non
   persistée : l'historique se termine alors par le message utilisateur). */

function regenererPossible() {
  if (occupe) return false;
  const rangees = msgsEl.querySelectorAll('.row');
  const derniere = rangees[rangees.length - 1];
  if (!derniere || !derniere.classList.contains('bot')) return false;
  /* v20260922m (F18) : la rangée doit appartenir à la conversation AFFICHÉE
     (étiquette dataset.convo posée par bulle()) — le bouton ne se colle plus
     à une rangée d'une autre vue, et un souci de classes ne masque plus la
     régénération de la dernière réponse de la conversation courante. */
  return !derniere.dataset.convo || derniere.dataset.convo === String(idConversation || '');
}
async function regenererDerniereReponse() {
  if (!regenererPossible()) {
    /* v20260926e (kimi) : retour silencieux = l'utilisateur croit le
       raccourci mort ; on le dit. */
    notifier('Rien à régénérer pour l’instant.');
    return;
  }
  /* v20260926e : on ne régénère pas par-dessus une lecture en cours. */
  try { if ('speechSynthesis' in window) window.speechSynthesis.cancel(); } catch {}
  const convo = conversationOuverte();
  /* v20260922m (F18) : seules les rangées de LA conversation affichée sont
     candidates au retrait (étiquette dataset.convo). */
  const rangees = Array.from(msgsEl.querySelectorAll('.row'))
    .filter((r) => !r.dataset.convo || r.dataset.convo === String(idConversation || ''));
  const rangeesReponse = [];
  for (let i = rangees.length - 1; i >= 0 && rangees[i].classList.contains('bot'); i--) {
    rangeesReponse.unshift(rangees[i]);
  }
  /* Réponse persistée -> retirée de l'historique (on repart de la question).
     Sinon (erreur / interruption, bulle non persistée) -> simple relance.
     v20261007 : après une CHAÎNE (exec/suites), l'historique se termine par un
     message _exec (role user) et le DOM par une bulle assistant contenant N
     tours. On ne popping qu'UN message laissait 3 réponses assistant + le
     journal _exec dans l'historique alors que les rangées étaient supprimées :
     la régénération repartait d'un contexte invisible, et le F5 faisait
     réapparaître les tours retirés. On remonte donc jusqu'au dernier message
     user RÉEL (hors _exec) et on purge tout ce qui suit. */
  let idxUser = -1;
  for (let i = convo.messages.length - 1; i >= 0; i--) {
    const mm = convo.messages[i];
    if (mm && mm.role === 'user' && !mm._exec) { idxUser = i; break; }
  }
  if (idxUser >= 0) {
    convo.messages.length = idxUser + 1;
  } else if (convo.messages.length && convo.messages[convo.messages.length - 1].role === 'assistant') {
    convo.messages.pop();
  }
  /* v1.2 (audit) : Régénérer repart de la question — donc le budget et la
     mémoire de la chaîne repartent aussi (factorisé v20261007). */
  reinitialiserChaine(convo);
  nouveauTour();
  convo.maj = Date.now();
  sauverConversations();
  rangeesReponse.forEach((rangee) => rangee.remove());
  rendreConversations();
  occupe = true;
  majBoutonArret();
  await genererReponse(convo);
}
window.addEventListener('keydown', (e) => {
  if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && e.key.toLowerCase() === 'r') {
    e.preventDefault();
    regenererDerniereReponse();
  }
});
publierHooks('__atelierRegenerer', { regenerer: regenererDerniereReponse, visible: () => false }); /* hook QA — bouton retiré de l'interface */

/* Sélecteur de modèle & effort extrait vers docs/chat-hud-selectors.js */

/* ---------- Contexte (tokens de la discussion) ---------- */
/* LIMITES_CTX déclarées près de CLE_MODELE (anti-TDZ à l'init). */
function limiteDiscussion() {
  if (modeleChoisi && modeleChoisi.local) {
    const n = parseInt(preferences.contexteLocal, 10);
    return Number.isFinite(n) && n > 0 ? Math.min(n, 1000000) : LIMITE_DEFAUT_CTX;
  }
  const id = idModeleEffectif();
  if (!id) return null;
  if (contextesConnus[id] !== undefined) return contextesConnus[id];
  if (LIMITES_CTX[id] !== undefined) return LIMITES_CTX[id];
  if (String(id).startsWith('nvidia:')) return 131072;
  return LIMITE_DEFAUT_CTX;
}
function formatK(n) { return window.AthenaContextHUD ? window.AthenaContextHUD.formatK(n) : String(n); }
function calculerDetailContexte() {
  return window.AthenaContextHUD ? window.AthenaContextHUD.calculerDetailContexte(
    typeof conversationOuverte === 'function' ? conversationOuverte() : null,
    typeof planEtapes !== 'undefined' ? planEtapes : []
  ) : { systemTok: 0, toolsTok: 0, filesTok: 0, convoTok: 0, memTok: 0, totalTok: 0, fichiersDetails: [] };
}
function _ctxHudDeps() {
  return {
    convo: typeof conversationOuverte === 'function' ? conversationOuverte() : null,
    planEtapes: typeof planEtapes !== 'undefined' ? planEtapes : [],
    lim: limiteDiscussion(),
    defaultLimit: LIMITE_DEFAUT_CTX,
    modelId: (modeleChoisi && modeleChoisi.id && modeleChoisi.id !== 'auto') ? modeleChoisi.id : '',
    icoSvg,
    sauverConversations,
    notifier,
    onUpdated: () => { rendreHudContexte(); majBadgeContexte(); },
  };
}
function majBadgeContexte() { if (window.AthenaContextHUD) window.AthenaContextHUD.majBadgeContexte(_ctxHudDeps()); }
function fermerHudContexte() { if (window.AthenaContextHUD) window.AthenaContextHUD.fermerHudContexte(); }
function jetonsParRole() { return window.AthenaContextHUD ? window.AthenaContextHUD.jetonsParRole(conversationOuverte()) : { vous: 0, modele: 0, fichiers: 0, total: 0 }; }
function rendreHudContexte() { if (window.AthenaContextHUD) window.AthenaContextHUD.rendreHudContexte(_ctxHudDeps()); }

/* HUD Navigateur intégré extrait vers docs/browser-hud.js */
/* Initialisation synchrone (initHudContexte, appliquerPreferences, ajusterSaisie,
   ouvrirConversation) déplacée vers docs/chat-init.js (chargé après tous les
   modules chat-*.js et browser-hud.js). */

/* ---------- Menu « / » (skills) & panneau /mcp (délégués à docs/skills-mcp-ui.js) ---------- */
let skillForce = null;
const _skillsMcpCtrl = (window.AthenaSkillsMcp && typeof window.AthenaSkillsMcp.init === 'function')
  ? window.AthenaSkillsMcp.init({
      saisieEl,
      ajusterSaisie,
      majBouton,
      majCompteurSaisie,
      getSkillForce: () => skillForce,
      setSkillForce: (v) => { skillForce = v; },
    })
  : {
      gererToucheMenu: () => false,
      gererMenuSkills: () => {},
      majChipSkill: () => {},
      fermerMenuSkills: () => {},
      fermerPanneauMcp: () => {},
    };
function gererToucheMenu(e) { return _skillsMcpCtrl.gererToucheMenu(e); }
function gererMenuSkills() { return _skillsMcpCtrl.gererMenuSkills(); }
function majChipSkill() { return _skillsMcpCtrl.majChipSkill(); }

(() => {
  const btn = document.getElementById('btn-dossiers-locaux');
  const pan = document.getElementById('hud-dossiers');
  if (!btn || !pan) return;
  btn.addEventListener('click', (ev) => {
    ev.stopPropagation();
    const ouvert = !pan.hidden;
    if (typeof fermerHud === 'function') fermerHud();
    if (!ouvert) {
      rendreHudDossiers();
      pan.hidden = false;
      btn.setAttribute('aria-expanded', 'true');
    } else {
      pan.hidden = true;
      btn.setAttribute('aria-expanded', 'false');
    }
  });
  pan.addEventListener('click', (ev) => ev.stopPropagation());
  document.addEventListener('click', () => {
    if (!pan.hidden) {
      pan.hidden = true;
      btn.setAttribute('aria-expanded', 'false');
    }
  });
  document.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape' && !pan.hidden) {
      pan.hidden = true;
      btn.setAttribute('aria-expanded', 'false');
      btn.focus();
    }
  });
})();
