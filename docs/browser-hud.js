/* Athéna — docs/browser-hud.js (HUD Navigateur intégré, extrait de chat-demo.js) */
/* ---------- HUD — NAVIGATEUR DU MODÈLE (v1.3, surface interactive) ----------
   Le panneau EST le navigateur : une image de la page que la personne peut
   cliquer, faire défiler et sur laquelle elle tape — chaque geste part vers
   l'agent (point / defiler / touche) en coordonnées de la capture.
   Les captures prises ICI ne passent PAS par lancerActionNavigateur : elles
   n'écrivent donc ni trace de bulle ni historique envoyé au modèle (sinon le
   contexte du modèle serait noyé sous nos rafraîchissements). */
/* v1.8 (fluidité) : OBJECTIF 50 i/s MINIMUM.
   Mesures de départ (probe-fps.cjs) : agent seul 16 ms/image (62 i/s) ;
   le MÊME appel à travers le proxy Next coûte 49 ms (20 i/s) — 33 ms de
   surcoût pur. Deux causes remontées :
   1. le HUD passait PAR Next (/api/browser) pour chaque image ;
   2. la cadence était plafonnée à 200 ms par conception.
   On appelle donc l'agent DIRECTEMENT (127.0.0.1:3020, CORS localhost déjà
   ouvert côté agent) et on laisse la boucle tourner sur le temps réel de la
   capture. GitHub Pages garde /api/browser : aucun poste distant n'atteint
   un 127.0.0.1 local, et le proxy reste la seule voie valable là-bas. */
const HNAV_RAFRAICHIR_MS = 8;         /* cadence de LANCEMENT d'une image, pas
   des images : la boucle demande une capture toutes les 8 ms et la file
   (2 en vol max) laissée à la vitesse de page.screenshot — c'est l'agent qui
   règle le débit réel, le temporisateur ne fait que nourrir la file. */
const HNAV_ETAT_MS = 8000;           // /sante : bien moins souvent que le flux
const HNAV_REPRISE_MS = 2000;   // tant que l'agent est muet, on re-sonde vite
const HNAV_TENTATIVES = 3;      // /sante : on ne conclut pas « injoignable » au 1er essai
const HNAV_DELAI_MS = 400;
const HNAV_ROUE_MS = 140;           // la molette s'accumule avant d'envoyer
const HNAV_TAMPON_MS = 150;          // frappe : on envoie un MOT, pas 14 requêtes
const HNAV_AGENT = 'http://127.0.0.1:3020';
let hnavEtat = 'inconnu';   // pret | inactif | absent | inconnu
let hnavSeq = 0;            // anti-course : invalide les réponses /sante périmées
let hnavTimer = null;
let hnavCaptureEnCours = false;
let hnavVol = 0;            // captures en vol (file de 2) — pipeline v1.8
let hnavImageId = 0;        // numéro d'ordre des images demandées
let hnavImagePosee = 0;     // dernière image posée (réponses périmées ignorées)
let hnavRespireJusqua = 0;  // page occupée par le modèle : on relâche 80 ms
let hnavCapture = '';       // data-url de la dernière capture affichée
let hnavSaisie = 0;         // geste en vol → on suspend le flux (pas de rafraîchissement parasite)
let hnavFile = Promise.resolve();  // gestes sérialisés : même file que le verrou de l'agent
let hnavRoue = null;
let hnavRoueTimer = null;
/* v1.7 (frappe) : les lettres s'accumulent 150 ms puis partent en UNE action
   `taper`. Avant, chaque lettre envoyait `touche` + une capture : 14 lettres
   = 28 requêtes en série, le panneau gelait pendant toute la saisie. */
let hnavTampon = '';
let hnavTamponTimer = null;
/* v1.7 (vraie souris) : presser-glider-relâcher ≠ cliquer. On ne décide
   qu'au relâchement : un déplacement ≥ 5 px sous bouton enfoncé = `glisser`,
   sinon le clic normal s'en occupe. */
let hnavGlisse = null;
let hnavClicIgnore = false;
let hnavUrl = '';           // page courante, affichée dans l'en-tête du HUD
/* P0 (anti-lag) : FLUX POUSSÉ. Au lieu d'une requête par image (en-têtes
   HTTP + JSON + base64 par cadence), le HUD ouvre UNE connexion GET /flux et
   l'agent lui pousse des trames binaires [type:1][w:2][h:2][len:4][charge].
   Deux panneaux de même taille partagent une seule capture. `cadre` reste
   uniquement en REPLI (flux refusé/coupé), sans jamais disparaître. */
let hnavFluxCtrl = null;     // AbortController de la connexion en cours
let hnavFluxActif = false;   // une connexion de flux est ouverte
let hnavFluxAttente = 0;     // prochaine tentative de (ré)ouverture (ms)
let hnavFluxTaille = null;   // taille {w,h} demandée à l'ouverture
let hnavFluxTampon = null;   // Uint8Array réutilisé : zéro allocation par trame
let hnavFluxN = 0;           // octets utiles reçus dans le tampon
let hnavFluxRedimTimer = null;
/* Génération de flux : un lecteur qui se termine APRÈS qu'un nouveau flux a
   démarré (redimensionnement, coupure/reprise) ne doit RIEN réinitialiser —
   sinon son `finally` remettait hnavFluxActif à false et replaçait 3 s de
   backoff sur un flux sain : le HUD retombait alors sur le repli `cadre`
   (1 requête/image). Chaque ouverture incrémente la génération, chaque
   arrêt aussi : seul le lecteur encore « courant » touche l'état global. */
let hnavFluxGen = 0;
/* P4 : le relais /api/browser est-il présent (Next) ou absent (statique) ? */
let hnavFluxProxyArret = 0;
/* P2 (blob) : les object URLs ne sont JAMAIS libérées par le navigateur —
   sans révocation, 50 i/s × 35 Ko = 2 Mo/s de fuite. On ne garde QUE deux
   URLs vivantes : celle affichée, celle en cours de décodage. */
let hnavBlobAffiche = '';
let hnavBlobAttente = '';
/* v1.6 : état affiché à l'utilisateur, au-delà du simple « actif ». */
let hnavOccupe = false;     // une action (modèle ou geste) est en cours
let hnavFermePour = null;   // pourquoi la session s'est fermée (inactivité…)
/* v1.5 : preuve AFFICHÉE — moteur réellement piloté + version, lus dans
   /sante (userAgent de la page, jamais une étiquette inventée) : on écrit
   « Firefox 155.0 » et non un vague « navigateur ». */
let hnavMoteur = null;
let hnavVersion = null;
/* Un Firefox VIVANT est déjà là (préchauffage) mais aucun onglet n'est ouvert :
   le panneau le dit au lieu d'afficher un « Aucune session » qui fait croire
   que le navigateur est mort. */
let hnavPret = false;

let hnavWebMode = 'lecteur';   // 'lecteur' | 'cadre'
let hnavWebActif = false;      // true quand le navigateur intégré Web/VFS affiche une page
let hnavWebHist = [];          // [{ url, titre, html }]
let hnavWebIdx = -1;
let hnavWebTexte = '';         // texte extrait pour "Envoyer au chat"
let hnavWebUrl = '';
let hnavWebTitre = '';
let hnavWebHtml = null;

function hudNavigateurOuvert() {
  const rside = document.getElementById('sidebar-droite');
  const p = document.getElementById('hud-navigateur');
  return Boolean((!rside || !rside.hidden) && p && !p.hidden);
}

function hnavMajOutilsWeb() {
  const actifNatif = !!(typeof window !== 'undefined' && window.AthenaTauri && window.AthenaTauri.enabled && window.AthenaTauri.isBrowserActive());
  const actifAgent = actifNatif || (hnavEtat === 'pret' && !hnavWebActif);
  const prec = document.getElementById('navigateur-precedent');
  const suiv = document.getElementById('navigateur-suivant');
  const rech = document.getElementById('navigateur-recharger');
  const sess = document.getElementById('navigateur-session');
  const btnExt = document.getElementById('navigateur-externe');
  if (prec) prec.disabled = actifAgent ? false : !(hnavWebIdx > 0);
  if (suiv) suiv.disabled = actifAgent ? false : !(hnavWebIdx >= 0 && hnavWebIdx < hnavWebHist.length - 1);
  if (rech) rech.disabled = actifAgent ? false : !hnavWebActif;
  if (sess) sess.disabled = !(actifAgent || hnavWebActif);
  const urlExterne = (actifAgent ? hnavUrl : hnavWebUrl) || hnavUrl || hnavWebUrl || '';
  if (btnExt) btnExt.hidden = !(urlExterne && /^https?:/i.test(urlExterne));
}

function hnavRendreMarkdownLecteur(md, baseUrl) {
  if (window.AthenaBrowserStream) {
    return window.AthenaBrowserStream.rendreMarkdownLecteur(md, baseUrl, (cible) => hnavNaviguerWeb(cible, { push: true }));
  }
  const p = document.createElement('pre');
  p.textContent = String(md || '');
  return p;
}

function hnavRendreAccueilWeb(panneau) {
  panneau.replaceChildren();
  const box = document.createElement('div');
  box.className = 'hnav-accueil';
  const titre = document.createElement('h3');
  titre.className = 'hnav-accueil-titre';
  titre.textContent = 'Navigateur intégré';
  const desc = document.createElement('p');
  desc.className = 'hnav-accueil-desc';
  desc.textContent = hnavEtat === 'pret'
    ? hnavNomMoteur() + ' connecté.'
    : 'Connecte un serveur Firefox (KasmVNC / agent local) ou ouvre un aperçu HTML.';
  const grid = document.createElement('div');
  grid.className = 'hnav-raccourcis';
  const raccourcis = [
    { nom: 'MDN Web Docs', url: 'https://developer.mozilla.org/fr/' },
    { nom: 'Wikipedia', url: 'https://fr.wikipedia.org/wiki/Wikip%C3%A9dia:Accueil_principal' },
    { nom: 'GitHub', url: 'https://github.com/Athena-Cyber1/Athena' },
    { nom: 'Hacker News', url: 'https://news.ycombinator.com/' },
  ];
  raccourcis.forEach((r) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'hnav-raccourci';
    const sp = document.createElement('span');
    sp.textContent = r.nom;
    const sm = document.createElement('small');
    sm.textContent = r.url.replace(/^https?:\/\//, '').replace(/\/$/, '');
    b.append(sp, sm);
    b.addEventListener('click', () => hnavOuvrirAdresse(r.url));
    grid.appendChild(b);
  });
  box.append(titre, desc, grid);

  /* Fichiers HTML locaux (VFS / conversation) prêts à prévisualiser en 1 clic */
  const htmls = [];
  if (typeof window !== 'undefined' && window.AthenaSandbox && window.AthenaSandbox.vfs) {
    for (const [chemin, contenu] of Object.entries(window.AthenaSandbox.vfs.all())) {
      if (/\.(html?|xhtml|svg)$/i.test(chemin)) htmls.push({ nom: chemin, contenu });
    }
  }
  if (htmls.length) {
    const t2 = document.createElement('h3');
    t2.className = 'hnav-accueil-titre';
    t2.textContent = 'Aperçus HTML de la session';
    const g2 = document.createElement('div');
    g2.className = 'hnav-raccourcis';
    htmls.slice(0, 6).forEach((hf) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'hnav-raccourci';
      const sp = document.createElement('span');
      sp.textContent = hf.nom;
      const sm = document.createElement('small');
      sm.textContent = 'Aperçu local HTML';
      b.append(sp, sm);
      b.addEventListener('click', () => ouvrirHtmlDansNavigateur(hf.nom, hf.contenu));
      g2.appendChild(b);
    });
    box.append(t2, g2);
  }
  panneau.appendChild(box);
  hnavMajOutilsWeb();
}

function ouvrirHtmlDansNavigateur(nom, contenu) {
  ouvrirSidebarDroite('navigateur');
  hnavWebActif = true;
  hnavWebHtml = String(contenu || '');
  hnavWebUrl = 'vfs://' + String(nom || 'apercu.html');
  hnavWebTitre = String(nom || 'Aperçu HTML');
  hnavWebTexte = '';
  hnavWebHist = hnavWebHist.slice(0, hnavWebIdx + 1);
  hnavWebHist.push({ url: hnavWebUrl, titre: hnavWebTitre, html: hnavWebHtml });
  hnavWebIdx = hnavWebHist.length - 1;
  const champ = document.getElementById('navigateur-url');
  if (champ) champ.value = hnavWebUrl;
  hnavInfo('', false);
  hnavAfficherWebCourant();
}

async function hnavAfficherWebCourant() {
  const panneau = document.getElementById('navigateur-corps');
  if (!panneau) return;
  hnavMajOutilsWeb();
  if (!hnavWebActif) { hnavRendreAccueilWeb(panneau); return; }
  if (hnavWebHtml != null) {
    panneau.replaceChildren();
    const iframe = document.createElement('iframe');
    iframe.className = 'hnav-iframe';
    iframe.title = hnavWebTitre || 'Aperçu HTML';
    iframe.setAttribute('sandbox', 'allow-scripts allow-modals allow-popups allow-forms');
    iframe.srcdoc = integrerPont(hnavWebHtml);
    panneau.appendChild(iframe);
    return;
  }
  const estMemeOrigine = (() => { try { return new URL(hnavWebUrl, location.href).origin === location.origin; } catch (_) { return false; } })();
  if (estMemeOrigine) {
    panneau.replaceChildren();
    const box = document.createElement('div');
    box.className = 'hnav-accueil';
    const t = document.createElement('h3');
    t.className = 'hnav-accueil-titre';
    t.textContent = 'Adresse réservée à Athéna';
    const d = document.createElement('p');
    d.className = 'hnav-accueil-desc';
    d.textContent = 'Entre une URL externe (ex. https://example.com) ou un autre port local pour éviter d’ouvrir Athéna dans lui-même.';
    box.append(t, d);
    panneau.appendChild(box);
    return;
  }
  const estStreamLocal = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?\b/i.test(hnavWebUrl);
  if (estStreamLocal) {
    panneau.replaceChildren();
    const iframe = document.createElement('iframe');
    iframe.className = 'hnav-iframe';
    iframe.title = hnavWebUrl || 'Firefox';
    iframe.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-forms allow-popups allow-pointer-lock');
    iframe.src = hnavWebUrl;
    panneau.appendChild(iframe);
    hnavInfo('', false);
    return;
  }
  panneau.replaceChildren();
  const wait = document.createElement('div');
  wait.className = 'hud-vide hnav-vide';
  wait.textContent = 'Chargement de ' + hnavWebUrl + '…';
  panneau.appendChild(wait);
  const urlCible = hnavWebUrl;
  try {
    const lecteurUrl = 'https://r.jina.ai/' + urlCible;
    const r = await fetch(lecteurUrl, {
      headers: { Accept: 'text/plain' },
      signal: typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(15000) : undefined,
    });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const brut = await r.text();
    if (hnavWebUrl !== urlCible) return;
    const mTitle = /^Title:\s*(.+)$/m.exec(brut);
    const titre = mTitle ? mTitle[1].trim() : urlCible.replace(/^https?:\/\//, '');
    const corpsMd = brut
      .replace(/^Title:.*\n?/m, '')
      .replace(/^URL Source:.*\n?/m, '')
      .replace(/^Published Time:.*\n?/m, '')
      .replace(/^Markdown Content:\s*\n?/m, '')
      .trim();
    hnavWebTitre = titre;
    hnavWebTexte = corpsMd.slice(0, 6000);
    panneau.replaceChildren();
    const art = document.createElement('article');
    art.className = 'hnav-reader md';
    const hd = document.createElement('div');
    hd.className = 'hnav-reader-head';
    const h1 = document.createElement('h2');
    h1.className = 'hnav-reader-title';
    h1.textContent = titre;
    const u = document.createElement('span');
    u.className = 'hnav-reader-url';
    u.textContent = urlCible;
    hd.append(h1, u);
    const corpsNode = typeof formater === 'function'
      ? formater(corpsMd.slice(0, 35000))
      : hnavRendreMarkdownLecteur(corpsMd.slice(0, 35000), urlCible);
    art.append(hd, corpsNode);
    art.addEventListener('click', (ev) => {
      const a = ev.target && ev.target.closest ? ev.target.closest('a[href]') : null;
      if (!a) return;
      ev.preventDefault();
      try {
        const nextUrl = new URL(a.getAttribute('href'), urlCible).href;
        if (/^https?:/i.test(nextUrl)) hnavNaviguerWeb(nextUrl, { push: true });
      } catch (_) {}
    });
    panneau.appendChild(art);
    panneau.scrollTop = 0;
    hnavInfo('', false);
    hnavMajOutilsWeb();
  } catch (e) {
    if (hnavWebUrl !== urlCible) return;
    hnavInfo('', false);
    hnavMajOutilsWeb();
    panneau.replaceChildren();
    const errBox = document.createElement('div');
    errBox.className = 'hnav-accueil';
    const t = document.createElement('h3');
    t.className = 'hnav-accueil-titre';
    t.textContent = 'Impossible de charger cette page';
    const d = document.createElement('p');
    d.className = 'hnav-accueil-desc';
    d.textContent = urlCible + ' (' + String((e && e.message) || e).slice(0, 80) + ')';
    const bar = document.createElement('div');
    bar.className = 'cles-actions';
    const btnRetry = document.createElement('button');
    btnRetry.type = 'button';
    btnRetry.className = 'ui-button';
    btnRetry.dataset.variant = 'secondary';
    btnRetry.dataset.size = 'sm';
    btnRetry.textContent = 'Réessayer';
    btnRetry.addEventListener('click', () => hnavAfficherWebCourant());
    const btnExt = document.createElement('button');
    btnExt.type = 'button';
    btnExt.className = 'ui-button';
    btnExt.dataset.variant = 'primary';
    btnExt.dataset.size = 'sm';
    btnExt.textContent = 'Ouvrir dans un onglet';
    btnExt.addEventListener('click', () => window.open(urlCible, '_blank', 'noopener,noreferrer'));
    bar.append(btnRetry, btnExt);
    errBox.append(t, d, bar);
    panneau.appendChild(errBox);
  }
}

async function hnavNaviguerWeb(url, opts) {
  const u = String(url || '').trim();
  if (!u) return;
  hnavWebActif = true;
  hnavWebHtml = null;
  hnavWebUrl = u;
  hnavWebTitre = u;
  hnavWebTexte = '';
  if (!opts || opts.push !== false) {
    hnavWebHist = hnavWebHist.slice(0, hnavWebIdx + 1);
    hnavWebHist.push({ url: u, titre: u, html: null });
    hnavWebIdx = hnavWebHist.length - 1;
  }
  const champ = document.getElementById('navigateur-url');
  if (champ) champ.value = u;
  await hnavAfficherWebCourant();
}

function hnavNomMoteur() {
  if (hnavVersion) return (hnavMoteur === 'firefox' || !hnavMoteur ? 'Firefox ' : hnavMoteur + ' ') + hnavVersion;
  return hnavMoteur === 'firefox' ? 'Firefox' : (hnavMoteur || 'navigateur');
}

function majBadgeNavigateur() {
  /* v20261007 (fb) : le badge `#navigateur-actif-nom` est SUPPRIME (ainsi que
     les classes `nav-actif` / `nav-occupe`). Il empujait l'etat dans une pastille
     de quelques pixels : « actif » pendant tout un snapshot, alors que la page
     etait en train de bouger — le mot distinguait mal une image stale d'une
     page qui repond.

     ATTENTION au `if (!el) return` d avant : il etait en TETE de fonction, donc
     supprimer le seul `<span>` suffisait a tuer aussi `btn.title` et tout le
     reste — le retour s'arretait avant. On garde donc la meme information, mais
     uniquement dans l'attribut `title` (survol) et dans `#navigateur-info`
     (bandeau d'etat), qui existent deja. */
  const etat = hnavEtat === 'pret' ? 'pret'
    : hnavEtat === 'inactif' ? 'arrete'
      : hnavEtat === 'absent' ? 'sans pw'
        : 'inconnu';
  const btn = document.getElementById('btn-navigateur');
  if (!btn) return;
  btn.title = 'Navigateur du modèle - ' + hnavNomMoteur() + ' - session '
    + (hnavOccupe ? 'occupée (mise à jour en cours)' : etat)
    + (hnavEtat === 'absent' ? ' (playwright non installé)' : '')
+ (hnavEtat === 'inconnu' ? ' (agent local injoignable)' : '');
}

/* v1.6 : bandeau d'état du HUD (rangée 3 de l'en-tête).
   Silencieux en nominal ; n'affiche que les vraies erreurs (estErreur = true). */
function hnavDiag(msg, err) {
  if (typeof console !== 'undefined' && typeof console.warn === 'function') {
    console.warn('[navigateur] ' + msg, err || '');
  }
}

function hnavInfo(msg, estErreur) {
  const el = document.getElementById('navigateur-info');
  if (!el) return;
  const txt = typeof msg === 'string' ? msg.trim() : '';
  if (!txt || !estErreur) {
    el.hidden = true;
    el.textContent = '';
    el.classList.remove('erreur');
    return;
  }
  el.textContent = txt;
  el.classList.add('erreur');
  el.hidden = false;
}

/* Dernière action du MODÈLE — appelé depuis clore(). On n'y garde QUE l'état
   et la page atteinte : le panneau affiche le navigateur, pas un journal. */
function noterActionNavigateur(d) {
  if (!d || d.navigateur !== true) return;
  hnavOccupe = false;
  hnavSeq++; /* une action vient de se produire : toute /sante en vol est périmée */
  if (typeof d.etat === 'string' && d.etat) hnavEtat = d.etat;
  else if (d.action !== 'fermer') hnavEtat = 'pret';
  /* v1.5 : un Firefox préchauffé meurt à la session, pas avant. */
  if (d.action === 'fermer') hnavPret = false;
  if (typeof d.url === 'string' && d.url) hnavUrl = d.url;
  majBadgeNavigateur();
  /* v1.6 : sans ça, une action refusée (ou un alert() de la page) était
     invisible — le modèle croyait avoir cliqué, l'utilisateur ne voyait rien. */
  if (d.ok === false) hnavInfo(d.stderr || d.message || 'action refusée', true);
  else hnavInfo('');
  if (hudNavigateurOuvert()) rendreHudNavigateur();
}

/* v1.8 : VOIE DIRECTE. En local, le HUD parle à l'agent sans le détour par
   Next (33 ms/image mesurés). Trois garde-fous :
   - jamais hors localhost (une page GitHub Pages n'a pas de 127.0.0.1) ;
   - si le direct casse (agent redémarré, port fermé), on bascule SUR LE MOMENT
     sur /api/browser au lieu de laisser le flux s'arrêter ;
   - après un échec réseau on retente le direct seulement 5 s plus tard, pour
     ne pas payer deux requêtes ratées par image. */
let hnavDirectArret = 0;
function hnavDirectOk() {
  if (Date.now() < hnavDirectArret) return false;
  /* Sans jeton explicitement saisi dans localStorage, passer par Next.js
     (/api/browser) qui lit automatiquement le fichier de jeton local. */
  if (!jetonAgentLocal()) return false;
  const h = location.hostname;
  return h === 'localhost' || h === '127.0.0.1' || h === '[::1]';
}
async function hudNavApi(payload) {
  const poster = async (url) => {
    const entetes = { 'Content-Type': 'application/json' };
    const j = jetonAgentLocal();
    if (j) entetes['x-athena-token'] = j;
    const r = await fetch(url, {
      method: 'POST',
      headers: entetes,
      body: JSON.stringify(payload),
    });
    return { st: r.status, d: await r.json().catch(() => ({})) };
  };
  if (hnavDirectOk()) {
    try {
      return await poster(HNAV_AGENT + '/browser');
    } catch (_) {
      hnavDirectArret = Date.now() + 5000;
    }
  }
  return poster('/api/browser');
}

/* v1.5 : Firefox se lance SUR INTENTION — jamais en veille, jamais au chargement
   de la page. Ce déclencheur part en ARRIVÉE dès qu'une action est imminente,
   pour glisser les ~1,9 s de démarrage dans le temps de l'humain :
   - ouverture du panneau (il lit / regarde la page) ;
   - modale 428 : il lit la confirmation pendant que Firefox démarre ;
   - saisie d'adresse : il tape pendant que Firefox démarre.
   Single-flight : HUD + modale + barre d'adresse peuvent le demander dans
   la même seconde — l'agent attend déjà un seul lancement, on ne lui en
   envoie pas quatre. */
let hnavPrechauffe = null;
function hnavPrechauffer() {
  if (!hnavPrechauffe) {
    hnavPrechauffe = hudNavApi({ action: 'prechauffer' })
      .catch(() => null)
      .then((r) => {
        hnavPrechauffe = null;
        const d = r && r.d;
        if (r && r.st === 200 && d && d.ok) {
          /* Réponse immédiate du prechauffage : moteur + version + état,
             SANS attendre la prochaine /sante. */
          if (typeof d.moteur === 'string' && d.moteur) hnavMoteur = d.moteur;
          if (typeof d.version === 'string' && d.version) hnavVersion = d.version;
          hnavPret = true;
          majBadgeNavigateur();
          /* Le bandeau « relance un bloc » devient faux dès que le moteur
             tourne : on le raccroche à la réalité. */
          if (hudNavigateurOuvert() && hnavEtat !== 'pret' && hnavFermePour) hnavInfo(hnavTexteFermeture(), false);
          if (hudNavigateurOuvert()) rendreHudNavigateur();
        }
        return r;
      });
  }
  return hnavPrechauffe;
}

/* Message du bandeau quand la session n'existe plus. Si Firefox a été
   PRÉCHAUFFÉ entre-temps, dire « relance un bloc » serait faux : le moteur
   tourne déjà, il ne manque qu'un onglet. */
function hnavTexteFermeture() {
  return 'Session fermée : ' + (hnavFermePour || 'fermeture')
    + (hnavPret
      ? ' — ' + hnavNomMoteur() + ' est déjà démarré : ouvre un bloc ```athena-browser ou entre une adresse.'
      : ' — relance un bloc ```athena-browser pour la rouvrir.');
}

/* GET /api/browser → /sante de l'agent (shim Pages + proxy Next confondus).
   Deux garde-fous :
   - séquence (hnavSeq) : une /sante lancée AVANT une action du modèle ne
     doit pas revenir APRÈS elle et réécrire l'état ;
   - patience : la 1re requête part souvent pendant la compilation de la
     route par Next (réponse HTML → r.json() lève) ou pendant un
     redémarrage de l'agent. Une seule tentative affichait « injoignable »
     à tort, alors que l'agent répond une demi-seconde plus tard. */
async function hudNavEtat() {
  const estLocalHost = /^(localhost|127\.0\.0\.1)$/i.test(location.hostname);
  if (!estLocalHost && !jetonAgentLocal() && !hudNavigateurOuvert()) {
    hnavEtat = 'inconnu';
    return hnavEtat;
  }
  const seq = hnavSeq;
  for (let tentative = 0; tentative < HNAV_TENTATIVES; tentative++) {
    let etat = null;
    /* `d` est déclaré ICI et non dans le `try` : la lecture des champs
       v1.6 (nav_occupe / nav_ferme_pour) se fait APRÈS le bloc. */
    let d = null;
    try {
      /* v1.8 : même voie directe que le flux d'images (voir hudNavApi) —
         /sante passe aussi par Next uniquement en secours. */
      const url = hnavDirectOk() ? HNAV_AGENT + '/sante' : '/api/browser';
      const entetesEtat = {};
      const jEtat = jetonAgentLocal();
      if (hnavDirectOk() && jEtat) entetesEtat['x-athena-token'] = jEtat;
      const r = await fetch(url, { cache: 'no-store', headers: entetesEtat });
      d = await r.json();
      if (seq !== hnavSeq) return hnavEtat;
      if (d && typeof d.navigateur === 'string') etat = d.navigateur;
    } catch (_) {
      hnavDirectArret = Date.now() + 5000;   /* 3020 fermé : on retente plus tard */
      if (seq !== hnavSeq) return hnavEtat;
    }
    if (etat !== null) {
      hnavEtat = etat;
      /* v1.6 : /sante porte aussi l'état occupé et le motif de fermeture. */
      if (d && typeof d.nav_occupe === 'boolean') hnavOccupe = d.nav_occupe;
      hnavFermePour = (d && typeof d.nav_ferme_pour === 'string') ? d.nav_ferme_pour : null;
      /* v1.5 : moteur + version réels, pour afficher « Firefox 155.0 ». */
      if (d && typeof d.nav_moteur === 'string' && d.nav_moteur) hnavMoteur = d.nav_moteur;
      if (d && typeof d.nav_version === 'string' && d.nav_version) hnavVersion = d.nav_version;
      if (d && typeof d.nav_pret === 'boolean') hnavPret = d.nav_pret;
      majBadgeNavigateur();
      if (hudNavigateurOuvert() && hnavEtat !== 'pret' && hnavFermePour) {
        hnavInfo(hnavTexteFermeture(), false);
      }
      return hnavEtat;
    }
    if (tentative + 1 < HNAV_TENTATIVES) {
      await new Promise((r) => setTimeout(r, HNAV_DELAI_MS));
    }
  }
  if (seq !== hnavSeq) return hnavEtat;
  hnavEtat = 'inconnu';
  majBadgeNavigateur();
  return hnavEtat;
}

/* v1.9 : LE RENDU PREND LA TAILLE DE LA BOÎTE. Chaque `cadre` porte la taille
   réelle de .navigateur-corps : le viewport de Firefox suit donc le panneau
   au pixel près.
   - plus de barre noire : l'image (max-*:100%) remplit exactement la boîte ;
    - plus de sur-capture : on ne paie page.screenshot QUE ce qui est affiché
      (boîte × dpr, bornée à 700 kpx) — c'est le premier poste de latence ;
    - 1 px capturé = 1 px écran affiché : le texte reste net au lieu d'être
      ré-échantillonné ×2 sur un écran dense (dpr 2).
   La mesure est portée par un ResizeObserver (on ne lit JAMAIS le layout au
   rythme du flux), et l'agent ne redimensionne QUE si la taille a changé. */
let hnavBoite = { w: 0, h: 0 };
let hnavBoiteSuivie = false;
/* Plafond de pixels écran (miroir de NAV_VUE_MAX_PX côté agent, calibré par
   balayage : 700 kpx = 52,6 i/s, 794 kpx = 50,0, 1 Mpx = 41,7 ECHEC). Au-delà
   on baisse le multiplicateur au lieu de laisser l'agent rogner — le ratio est
   conservé, donc l'image remplit toujours la boîte au plus près. */
/* v20261007 (fc) : le plafond porte sur les PIXELS ENVOYES, pas sur la
   surface CSS. L'ancien calcul partait de 700 000 px² de surface CSS :
     dpr = min(dprEcran, sqrt(700000 / surfaceCSS))
   Toute surface > 700 000 px² réduisait donc le dpr, meme sur un ecran net,
   et le navigateur agrandissait ensuite une image trop petite — c'etait la
   pixelisation. Mesure de l'ancien calcul :
     900x600  ecran 1,5 -> 1,14  reduit
     800x500  ecran 2   -> 1,32  reduit
    1100x780  ecran 1,5 -> 0,90  SOUS-RESO
    1280x800  ecran 2   -> 0,83  SOUS-RESO (le cas le plus courant !)
   Un panneau de 1280x800 sur un ecran dense etait capture a 41 % de sa taille
   reelle, puis agrandi a l'affichage.

   Desormais on budgette ce qu'on envoie reellement, 3,5 Mpx, et on ne descend
   JAMAIS sous dpr 1 : sous 1, la capture est agrandie a l'affichage, ce qui est
   la pixelisation. Un tres grand panneau sur un ecran dense depasse donc le
   budget plutot que d'etre flou — c'est le bon arbitrage : un exces de pixels
   coute du transport, un manque coute de la lisibilite. */
const HNAV_PIXELS_MAX = 1200000;
/* v20261007 (ff) : INSTRUMENTATION DE LA LATENCE DU PANNEAU NAVIGATEUR.
   Trois etapes mesurees par image :
     decodage  — de la pose de `src` a l image prete a etre affichee
     peinture   — de la pose a l affichage effectif (deux rAF)
     cycle     — de l image precedente a celle-ci (cadence)
   Trois appels `performance.now()` par image : de l ordre de la microseconde,
   donc gratuits, et c'est le SEUL moyen de savoir quelle etape domine au lieu
   de deviner. Lecture : dans la console du navigateur,
     console.table(window.__athenaDebug.latence.brut())
     console.table(window.__athenaDebug.latence.resume())   // mediane, p95
   Cible : mediane < 100 ms, p95 < 200 ms. */
const hnavMesures = [];
const hnavMesurer = {
  t0: () => performance.now(),
  t1: (t0) => performance.now() - t0,
  t2: (t1) => {
    requestAnimationFrame(() => requestAnimationFrame(() => {
      const m = { peinture: Math.round(t1), cycle: Math.round(performance.now() - _hnavPosePrec) };
      _hnavPosePrec = performance.now();
      hnavMesures.push(m);
      if (hnavMesures.length > 200) hnavMesures.shift();
    }));
  }
};
let _hnavPosePrec = performance.now();
const _hnavLatence = {
  brut: () => hnavMesures.slice(),
  resume: () => {
    if (!hnavMesures.length) return [{ note: 'aucune image recue' }];
    const p = (cle, q) => {
      const t = hnavMesures.map(x => x[cle]).sort((a, b) => a - b);
      return { mediane: t[Math.floor(t.length / 2)], p95: t[Math.min(t.length - 1, Math.floor(t.length * 0.95))] };
    };
    return [{ etape: 'peinture', ...p('peinture') }, { etape: 'cycle', ...p('cycle') }];
  },
  raz: () => { hnavMesures.length = 0; }
};
/* Rattachement APRES la declaration : `window.__athenaDebug` est cree bien plus
   haut dans le fichier, y mettre `latence` directement levait
   « Cannot access '_hnavLatence' before initialization » — la fenetre morte
   entre la declaration `const` et son initialisation. */
window.__athenaDebug.latence = _hnavLatence;

function hnavLireBoite() {
  const corps = document.getElementById('navigateur-corps');
  if (!corps) return { w: 0, h: 0 };
  const r = corps.getBoundingClientRect();
  const dprNat = Math.min(3, Math.max(1, window.devicePixelRatio || 1));
  const wcss = Math.max(0, Math.min(2400, r.width));
  const hcss = Math.max(0, Math.min(1600, r.height));
  const dpr = Math.max(1, Math.min(dprNat, Math.sqrt(HNAV_PIXELS_MAX / Math.max(1, wcss * hcss))));
  return {
    w: Math.max(0, Math.round(wcss * dpr)),
    h: Math.max(0, Math.round(hcss * dpr)),
  };
}
function hnavSuivreBoite() {
  const corps = document.getElementById('navigateur-corps');
  if (!corps) return false;
  hnavBoite = hnavLireBoite();
  if (typeof ResizeObserver === 'function') {
    new ResizeObserver(() => { hnavBoite = hnavLireBoite(); hnavFluxRedimensionner(); }).observe(corps);
  }
  hnavBoiteSuivie = true;
  return true;
}

/* v1.8 : PIPELINE À 2 IMAGES. On n'attend pas la réponse pour demander la
   suivante : pendant que le client décode/paint l'image N, l'agent capture
   déjà la N+1. Mesure (probe-fps2) : sans ça, période = capture (24 ms) +
   transport/décodage (5 ms) + temporisateur (4 ms) = 33 ms → 30 i/s. Avec
   la file, le transport et le temporisateur se cachent DANS le temps de
   page.screenshot, qui devient le seul plafond.
   - `hnavVol >= 2` : jamais plus de deux captures en vol (la file ne
     gonfle pas, un geste n'attend jamais derrière une montagne d'images) ;
   - `hnavImageId` : une réponse arrivée hors ordre ne recouvre JAMAIS une
     image plus récente (deux sockets fetch peuvent se croiser). */
async function hudNavCapture(prioritaire) {
  if (typeof window !== 'undefined' && window.AthenaTauri && window.AthenaTauri.enabled) return null;
  if (hnavVol >= (prioritaire === true ? 3 : 2)) return null;
  hnavVol++;
  hnavCaptureEnCours = true;
  const id = ++hnavImageId;
  try {
    /* `cadre` = JPEG compressé sans écriture disque : c'est le flux
       d'aperçu. `capture` (PNG sur disque) reste l'action du MODÈLE. */
    if (!hnavBoiteSuivie) hnavSuivreBoite();
    const rep = await hudNavApi({
      action: 'cadre',
      /* v20261224 : pas de confirmation pour une lecture d'image — envoyer
         confirme:true exigerait désormais un nonce serveur (428). */
      confirme: false,
      /* taille de la boîte d'affichage (agent : setViewportSize si changée) */
      taille: (hnavBoite.w >= 240 && hnavBoite.h >= 200) ? hnavBoite : undefined,
    });
    const d = rep.d || {};
    hnavSeq++;
    if (typeof d.navigateur === 'string') hnavEtat = d.navigateur;
    if (rep.st === 200 && d.ok !== false && typeof d.image === 'string') {
      /* Page occupée par une action du modèle : l'agent renvoie l'ancienne
         image en 3 ms. On laisse respirer 80 ms au lieu de tourner à vide. */
      if (d.occupe === true) hnavRespireJusqua = Date.now() + 80;
      if (id > hnavImagePosee) {
        hnavImagePosee = id;
        hnavCapture = d.image;
        hnavEchoSurImage();            /* P3 : la page montre le texte saisi */
        if (typeof d.url === 'string' && d.url) hnavUrl = d.url;
        /* On PEINT À L'ARRIVÉE : l'image ne attend pas le prochain tick. */
        if (hudNavigateurOuvert()) rendreHudNavigateur();
      }
      return d;
    }
    if (rep.st !== 200 && id > hnavImagePosee) hnavCaptureVider();
    return null;
  } catch (_) {
    return null;
  } finally {
    hnavVol--;
    hnavCaptureEnCours = hnavVol > 0;
  }
}

/* ================= FLUX POUSSÉ (P0) =================
   Le client ne demande plus rien : il lit. Une connexion, un tampon réutilisé,
   des trames accolées. Le verrou de l'agent rend le MAÎTRE des cadences (priorité
   aux actions humaines), le client ne fait que rendre. */
function hnavRevoquer(u) {
  if (u && u.indexOf('blob:') === 0) { try { URL.revokeObjectURL(u); } catch (_) {} }
}

function hnavCaptureVider() {
  if (hnavBlobAttente) hnavRevoquer(hnavBlobAttente);
  hnavBlobAttente = '';
  if (hnavCapture) hnavRevoquer(hnavCapture);
  hnavCapture = '';
}

/* Réouverture débouncée quand la boîte change de taille (le flux porte sa
   taille : l'agent ne peut pas la voir bouger sans reconnexion). */
function hnavFluxRedimensionner() {
  if (!hnavFluxActif) return;
  const t = hnavBoite;
  if (hnavFluxTaille && t && t.w === hnavFluxTaille.w && t.h === hnavFluxTaille.h) return;
  if (hnavFluxRedimTimer) return;
  hnavFluxRedimTimer = setTimeout(() => {
    hnavFluxRedimTimer = null;
    hnavFluxAttente = 0;   /* réouverture immédiate à la bonne taille */
    hnavFluxArreter();
  }, 300);
}

function hnavFluxDemarrer() {
  if (typeof window !== 'undefined' && window.AthenaTauri && window.AthenaTauri.enabled) return;
  if (hnavFluxActif || !hudNavigateurOuvert()) return;
  /* P4 : hors localhost le navigateur INTERDIT http://127.0.0.1 (mixed
     content) — le flux part alors par le relais Next /api/browser?flux=W,H.
     Hébergement statique (aucune route) → 404 : une tentative toutes les
     60 s suffit, sinon on martèlerait un 404 pendant toute la session. */
  const direct = hnavDirectOk();
  if (!direct && Date.now() < hnavFluxProxyArret) return;
  if (Date.now() < hnavFluxAttente) return;
  if (!hnavBoiteSuivie) hnavSuivreBoite();
  const t = hnavBoite;
  if (!t || t.w < 240 || t.h < 200) return;
  hnavFluxActif = true;
  hnavFluxTaille = { w: t.w, h: t.h };
  hnavFluxTampon = new Uint8Array(256 * 1024);
  hnavFluxN = 0;
  const ctrl = new AbortController();
  hnavFluxCtrl = ctrl;
  const gen = ++hnavFluxGen;
  const url = direct
    ? HNAV_AGENT + '/flux?w=' + t.w + '&h=' + t.h
    : '/api/browser?flux=' + t.w + ',' + t.h;
  const entetesFlux = {};
  if (direct) {
    const jFlux = jetonAgentLocal();
    if (jFlux) entetesFlux['x-athena-token'] = jFlux;
  }
  (async () => {
    let st = 0;
    try {
      const r = await fetch(url, { cache: 'no-store', signal: ctrl.signal, headers: entetesFlux });
      st = r.status;
      if (!r.ok || !r.body) throw new Error('HTTP ' + r.status);
      hnavFluxAttente = 0;
      await hnavFluxLire(r);
    } catch (err) {
      if (gen === hnavFluxGen && direct) {
        /* 401/403 ou panne réseau en direct : basculer sur le proxy Next /api/browser */
        hnavDirectArret = Date.now() + 30000;
        hnavDiag('flux direct interrompu (' + (st || (err && err.message) || 'réseau') + '), repli proxy', err);
      } else if (gen === hnavFluxGen && err && err.name !== 'AbortError') {
        hnavDiag('flux proxy interrompu (HTTP ' + st + ')', err);
      }
    }
    finally {
      if (gen === hnavFluxGen) {
        if (!direct && (st === 403 || st === 404 || st === 405)) {
          hnavFluxProxyArret = Date.now() + 60000;
        }
        if (hnavFluxCtrl === ctrl) hnavFluxCtrl = null;
        hnavFluxActif = false;
        hnavFluxN = 0;
        hnavFluxTampon = null;
        hnavFluxTaille = null;
        hnavFluxAttente = (direct && (st === 401 || st === 403 || st === 0)) ? 0 : Date.now() + 3000;
      }
      /* gen différent : un redimensionnement a déjà rouvert le flux — on ne
         touche à RIEN (sinon son `finally` étouffait le flux sain : repli
         `cadre` à 1 requête/image + 3 s d'attente). */
    }
  })();
}

function hnavFluxArreter() {
  hnavFluxGen++;                   /* le lecteur en cours devient « périmé » */
  if (hnavFluxCtrl) {
    try { hnavFluxCtrl.abort(); } catch (_) {}
    hnavFluxCtrl = null;
  }
  hnavFluxActif = false;
  hnavFluxN = 0;
  hnavFluxTampon = null;           /* libère la RAM du tampon binaire */
  hnavFluxTaille = null;
}

async function hnavFluxLire(res) {
  const HNAV_MAX_BUF = 8 * 1024 * 1024;
  const lecteur = res.body.getReader();
  for (;;) {
    const lu = await lecteur.read();
    if (lu.done) return;
    const v = lu.value;
    if (!v || !v.length) continue;
    if (!hnavFluxTampon) hnavFluxTampon = new Uint8Array(256 * 1024);
    if (hnavFluxN + v.length > HNAV_MAX_BUF) {
      /* anti-OOM : flux désynchronisé / corrompu → purge et repart proprement */
      hnavFluxN = 0;
      if (v.length > HNAV_MAX_BUF) continue;
    }
    if (hnavFluxN + v.length > hnavFluxTampon.length) {
      const target = Math.min(HNAV_MAX_BUF, Math.max(hnavFluxTampon.length * 2, hnavFluxN + v.length + 65536));
      const gros = new Uint8Array(target);
      gros.set(hnavFluxTampon.subarray(0, hnavFluxN));
      hnavFluxTampon = gros;
    }
    hnavFluxTampon.set(v, hnavFluxN);
    hnavFluxN += v.length;
    let d = 0;
    const b = hnavFluxTampon;
    while (hnavFluxN - d >= 9) {
      const type = b[d];
      const w = (b[d + 1] << 8) | b[d + 2];
      const h = (b[d + 3] << 8) | b[d + 4];
      const len = b[d + 5] * 16777216 + b[d + 6] * 65536 + b[d + 7] * 256 + b[d + 8];
      if (len <= 0 || len > 8 * 1024 * 1024) { d = hnavFluxN; break; }   /* trame corrompue */
      if (hnavFluxN - d - 9 < len) break;                                  /* incomplète */
      const charge = b.subarray(d + 9, d + 9 + len);
      if (type === 1) hnavFluxImage(charge, w, h);
      else if (type === 2) hnavFluxMeta(charge);
      d += 9 + len;
    }
    if (d > 0) {
      if (d >= hnavFluxN) hnavFluxN = 0;
      else { b.copyWithin(0, d, hnavFluxN); hnavFluxN -= d; }
    }
  }
}

/* L'écho de frappe ne cède la place qu'à une VRAIE image : c'est elle qui
   montre le texte saisi. (Pas au tick ni à un changement d'état — sinon
   l'écho disparaîtrait ~8 ms après l'envoi, avant que la page ne l'affiche.) */
function hnavEchoSurImage() {
  if (hnavEchoAPrets && !hnavTampon) hnavEchoTexte('');
}

/* Image : copie minimale (le Blob recopie les octets) puis pose. */
function hnavFluxImage(charge, w, h) {
  hnavEchoSurImage();
  const u = URL.createObjectURL(new Blob([charge], { type: 'image/jpeg' }));
  if (hnavBlobAttente && hnavBlobAttente !== u) {
    const obsolete = hnavBlobAttente;
    setTimeout(() => hnavRevoquer(obsolete), 250);
  }
  hnavBlobAttente = u;
  hnavCapture = u;
  if (!hudNavigateurOuvert()) return;
  const imgExistante = document.querySelector('#navigateur-corps img.hnav-img');
  if (imgExistante && !hnavWebActif && hnavEtat === 'pret') {
    const ancien = hnavBlobAffiche;
    imgExistante.src = u;
    imgExistante.dataset.hnavSrc = u.length + ':' + u.slice(-64);
    hnavBlobAffiche = u;
    if (hnavBlobAttente === u) hnavBlobAttente = '';
    if (ancien && ancien !== u) setTimeout(() => hnavRevoquer(ancien), 250);
    return;
  }
  rendreHudNavigateur();
}

/* Métadonnées : changement d'URL / d'état poussé avec l'image. */
function hnavFluxMeta(charge) {
  try {
    const m = JSON.parse(new TextDecoder().decode(charge));
    if (m && typeof m.url === 'string' && m.url) hnavUrl = m.url;
    if (m && typeof m.navigateur === 'string' && m.navigateur && m.navigateur !== hnavEtat) {
      hnavEtat = m.navigateur;
      hnavSeq++;
      majBadgeNavigateur();
      if (hudNavigateurOuvert() && hnavEtat !== 'pret') rendreHudNavigateur();
    }
  } catch (_) { /* méta illisible : l'image reste affichée */ }
}

/* L'en-tête nomme la page (comme l'interpréteur nomme le fichier) — c'est
   le seul élément autour de l'image, et il porte la fermeture. */
function hnavLibellePage() {
  const u = String(hnavUrl || '');
  if (!u) return 'Navigateur du modèle';
  try {
    const p = new URL(u);
    const chemin = (p.pathname || '/') + (p.search || '') + (p.hash || '');
    return (p.host || p.protocol.replace(':', '')) + (chemin === '/' ? '' : chemin);
  } catch (_) { return u; }
}

/* ---- P3 : ÉCHO LOCAL (latence perçue) --------------------------------
   Une trame poussée arrive ~20-40 ms après le geste ; pendant ce délai la
   surface a l'air Morte (« ça ne réagit pas »). On affiche donc IMMÉDIATEMENT,
   en local, ce que l'agent confirmera juste après :
   - un point de visée suivi du curseur (aussi fort à l'appui du bouton) ;
   - la frappe en attente, tant que le lot n'est pas parti.
   Aucun nœud n'est ajouté au DOM : le corps doit contenir UNIQUEMENT la page
   (contrat de test) — tout repose sur les pseudo-éléments CSS + variables. */
let hnavEchoTimer = null;
let hnavEchoClicTimer = null;
let hnavEchoTexteTimer = null;
let hnavEchoVu = '';          /* dernier texte affiché : zéro travail par image */
/* L'écho n'est remis en cause qu'après la CONFIRMATION du geste `taper` :
   la prochaine image est alors la première qui contient vraiment la lettre. */
let hnavEchoAPrets = false;

function hnavEchoEffacer() {
  const corps = document.getElementById('navigateur-corps');
  if (!corps) return;
  corps.classList.remove('hnav-echo-on', 'hnav-echo-clic');
}

function hnavEchoClicFin() {
  const corps = document.getElementById('navigateur-corps');
  if (corps) corps.classList.remove('hnav-echo-clic');
}

function hnavEchoPoint(ev, force) {
  const corps = document.getElementById('navigateur-corps');
  if (!corps || hnavEtat !== 'pret') return;
  const r = corps.getBoundingClientRect();
  if (!r.width || !r.height) return;
  const x = ev.clientX - r.left;
  const y = ev.clientY - r.top;
  if (x < 4 || y < 4 || x > r.width - 4 || y > r.height - 4) return;
  corps.style.setProperty('--hnav-echo-x', Math.round(x) + 'px');
  corps.style.setProperty('--hnav-echo-y', Math.round(y) + 'px');
  corps.classList.toggle('hnav-echo-clic', force === true);
  corps.classList.add('hnav-echo-on');
  if (hnavEchoTimer) clearTimeout(hnavEchoTimer);
  /* Une vraie souris ne clignote pas : le point reste tant que le curseur est
     sur la page, et disparaît seul (ou à `mouseleave`) si plus rien ne bouge. */
  hnavEchoTimer = setTimeout(hnavEchoEffacer, 3000);
  if (force) {
    /* l'appui est un FLASH (pression) : le point, lui, reste. */
    if (hnavEchoClicTimer) clearTimeout(hnavEchoClicTimer);
    hnavEchoClicTimer = setTimeout(hnavEchoClicFin, 220);
  }
}

function hnavEchoTexte(txt) {
  const v = txt ? String(txt) : '';
  if (v === hnavEchoVu) return;           /* déjà affiché (50 images/s : rien à faire) */
  const corps = document.getElementById('navigateur-corps');
  if (!corps) { if (v) return; hnavEchoVu = ''; return; }   /* fermé : rien à effacer */
  hnavEchoVu = v;
  if (hnavEchoTexteTimer) { clearTimeout(hnavEchoTexteTimer); hnavEchoTexteTimer = null; }
  if (!v) {
    corps.classList.remove('hnav-echo-texte');
    corps.style.removeProperty('--hnav-echo-text');
    return;
  }
  /* `content: var()` impose une chaîne CSS : on échappe comme JSON (compatible
     avec les guillemets CSS) et on aplatie les retours à la ligne. */
  corps.style.setProperty('--hnav-echo-text', JSON.stringify(String(txt).replace(/[\r\n]+/g, ' ')));
  corps.classList.add('hnav-echo-texte');
  hnavEchoTexteTimer = setTimeout(() => hnavEchoTexte(''), 2000);
}

function rendreHudNavigateur() {
  const panneau = document.getElementById('navigateur-corps');
  if (!panneau) return;
  const nom = document.getElementById('navigateur-nom');
  if (nom) {
    const libelle = hnavLibellePage();
    if (nom.textContent !== libelle) { nom.textContent = libelle; nom.title = hnavUrl || ''; }
  }
  /* v1.6 : barre d'adresse — on ne l'écrit QUE si elle n'est pas focalisée,
     sinon on écraserait la saisie en cours à chaque image. */
  const champ = document.getElementById('navigateur-url');
  if (champ && document.activeElement !== champ) {
    const voulu = (hnavWebActif ? hnavWebUrl : hnavUrl) || '';
    if (champ.value !== voulu) champ.value = voulu;
  }
  const actif = hnavEtat === 'pret';

  /* v1.6 : la barre d'outils (← → ⟳ session) ne vit que s'il y a une session.
     On ne la grise PAS selon l'historique : l'agent répond de lui-même
     « aucune page précédente (historique vide) » quand la piste est vide. */
  for (const id of ['navigateur-precedent', 'navigateur-suivant',
    'navigateur-recharger', 'navigateur-session']) {
    const b = document.getElementById(id);
    if (b && b.disabled !== !actif) b.disabled = !actif;
  }

  if (hnavCapture && actif) {
    /* ON NE RECRÉE PAS L'IMG À CHAQUE IMAGE : remplacer le nœud à 2 images/s
       clignote et perd le focus du corps (donc le clavier). On change
       seulement `src`. */
    let img = panneau.querySelector('img.hnav-img');
    if (!img) {
      panneau.replaceChildren();
      img = document.createElement('img');
      img.className = 'hnav-img';
      img.alt = 'Page affichée par le modèle — clique dessus pour naviguer';
      img.decoding = 'async';
      img.draggable = false;   /* sinon Firefox lance un glisser-déposer d'image */
      panneau.appendChild(img);
    }
    if (img.getAttribute('src') !== hnavCapture) {
      /* v1.7 (affichage) : on n'affecte JAMAIS une source encore à décoder.
         Changer `src` vide la boîte pendant le décodage : le panneau clignote
         en noir entre deux images (l'« affichage bizarre »). On décode d'abord
         HORS DOM, puis on pose — les mêmes octets étant déjà en cache, le
         passage est immédiat. `data-hnav-src` évite de rejouer un décodage
         si une image plus récente est déjà en vol. */
      const url = hnavCapture;
      const cle = url.length + ':' + url.slice(-64);
      if (img.dataset.hnavSrc !== cle) {
        img.dataset.hnavSrc = cle;
        const t0 = hnavMesurer.t0();          // v20261007 (ff) : depart du cycle
        const chargeur = new Image();
        const poser = () => {
          if (!img.isConnected || img.dataset.hnavSrc !== cle) return;
          const t1 = hnavMesurer.t1(t0);     // pret a etre affiche
          img.src = chargeur.src;
          /* P2 (blob) : une seule URL vivante — l'ancienne est révoquée ICI,
             à l'instant où elle cesse d'être affichée. */
          const ancien = hnavBlobAffiche;
          hnavBlobAffiche = url;
          if (hnavBlobAttente === url) hnavBlobAttente = '';
          if (ancien && ancien !== url) hnavRevoquer(ancien);
          /* v20261007 (ff) : la peinture est finie quand le navigateur a
             compose l'image. Deux `requestAnimationFrame` : le premier est
             AVANT le rendu, le second apres. Un seul suffirait a dater
             l intention, pas l affichage. */
          hnavMesurer.t2(t1);
        };
        chargeur.src = url;
        if (typeof chargeur.decode === 'function') chargeur.decode().then(poser).catch(poser);
        else chargeur.onload = poser;
      }
    }
    return;
  }

  if (typeof window !== 'undefined' && window.AthenaTauri && window.AthenaTauri.enabled) { hnavMajOutilsWeb(); return; }
  if (hnavWebActif) { hnavMajOutilsWeb(); return; }
  if (actif) {
    panneau.replaceChildren();
    const vide = document.createElement('div');
    vide.className = 'hud-vide hnav-vide';
    vide.textContent = 'Ouverture de la page…';
    panneau.appendChild(vide);
    return;
  }
  hnavRendreAccueilWeb(panneau);
}

function hudNavArreterRafraichissement() {
  if (hnavTimer) { clearTimeout(hnavTimer); hnavTimer = null; }
  hnavFluxArreter();
}

function hudNavDemarrerRafraichissement() {
  hudNavArreterRafraichissement();
  let derniereSonde = 0;
  const tic = async () => {
    hnavTimer = null;
    const debut = Date.now();
    /* v1.7 : LA BOUCLE NE MEURT JAMAIS. Avant, la moindre exception levée
       dans le corps (agent redémarré, réseau coupé, DOM recréé par un rejeu)
       empêchait la ligne `hnavTimer = setTimeout(...)` d'être atteinte : le
       flux s'arrêtait NET et ne reprenait qu'à la réouverture du panneau —
       vu de l'extérieur comme « il se coupe au bout de 2 s ». */
    try {
      if (!hudNavigateurOuvert()) { hnavFluxArreter(); return; }
      /* /sante au plus toutes les 8 s (et dès la 1re image) : compté en
         TEMPS, pas en ticks — à 50 i/s, « 40 ticks » ne serait plus 8 s. */
      const sonde = (Date.now() - derniereSonde) >= HNAV_ETAT_MS || hnavEtat !== 'pret';
      if (sonde) { derniereSonde = Date.now(); await hudNavEtat(); }
      /* P0 : les images arrivent POUSSÉES par /flux — on ne nourrit plus la
         file `cadre` que si le flux n'est pas là (repli, agent redémarré,
         page hors localhost). La (ré)ouverture est déléguée au tick pour
         rester dans le même thread et ne jamais lancer deux connexions. */
      if (!hnavFluxActif) hnavFluxDemarrer();
      if (hnavEtat === 'pret' && !hnavSaisie && Date.now() >= hnavRespireJusqua) {
        if (!hnavFluxActif) hudNavCapture();
      } else if (hnavEtat === 'inconnu') hnavCaptureVider();
      /* La peinture se fait à l'arrivée de chaque image (hudNavCapture) :
         ce rendu ne sert qu'aux changements d'état (bandeau, adresse). */
      if (hudNavigateurOuvert() && !hnavSaisie) rendreHudNavigateur();
    } catch (_) { /* on retentera au tick suivant : jamais d'arrêt brutal */ }
    if (!hudNavigateurOuvert()) return;
    /* Tant que l'agent est muet on re-sonde toutes les 2 s : le message
       d'injoignabilité doit disparaître SEUL dès qu'il revient, sans que
       l'utilisateur ait à recharger la page. */
    const cible = hnavEtat === 'inconnu' ? HNAV_REPRISE_MS
      : hnavEtat === 'pret' ? HNAV_RAFRAICHIR_MS : HNAV_ETAT_MS;
    /* Cadence DÉRIVÉE : on dort le RESTE du temps de la cible (8 ms pour
       nourrir la file de 2). Le débit réel reste donné par page.screenshot :
       si le tick dépasse la cible, on ne dort PLUS (setTimeout(0)) plutôt
       que de glisser vers le bas — le défaut ancien (603 ms mesurés pour une
       cible de 600) venait d'un délai fixe ajouté à chaque image. */
    const reste = Math.max(0, cible - (Date.now() - debut));
    hnavTimer = setTimeout(tic, reste);
  };
  hnavTimer = setTimeout(tic, 10);
}

/* ================= GESTES HUMAINS SUR LA PAGE =================
   Une image ne peut pas être un vrai navigateur (X-Frame-Options/CSP
   interdisent l'encastrement), donc on simule la surface : l'écran affiche
   un cadre, et le clic/la molette/le clavier sont REJOUÉS par l'agent
   Firefox aux mêmes coordonnées. Pour la personne, c'est un navigateur. */

/* Écran → page. L'image occupe 100 % de la largeur du panneau et garde son
   ratio, donc l'échelle est uniforme ; on calcule chaque axe de son côté
   pour rester exact même si un jour le CSS change de `object-fit`. */
function hnavVersPage(panneau, ev) {
  return window.AthenaBrowserStream ? window.AthenaBrowserStream.versCoordonneesPage(panneau, ev) : null;
}

/* File d'attente : un clic puis une frappe arrivent DANS l'ordre, exactement
   comme le verrou `navVerrou` côté agent — sinon les gestes se croisent. */
function hnavGeste(action, arg, opts) {
  const o = opts || {};
  hnavFile = hnavFile.then(async () => {
    hnavSaisie++;
    hnavOccupe = true;
    majBadgeNavigateur();
    try {
      const rep = await hudNavApi({ action: action, arg: arg, confirme: false });
      const d = rep.d || {};
      hnavSeq++;
      if (typeof d.navigateur === 'string') hnavEtat = d.navigateur;
      else if (rep.st === 200 && d.ok !== false) hnavEtat = 'pret';
      if (typeof d.url === 'string' && d.url) hnavUrl = d.url;
      /* v1.6 : un geste refusé était SILENCIEUX — on tapait une lettre, rien
         ne bougeait, aucun message. C'est comme ça que le bug de saisie a
         tenu aussi longtemps. */
      if (rep.st !== 200 || d.ok === false) {
        hnavInfo(d.erreur || ('geste refusé (HTTP ' + rep.st + ')'), true);
      } else if (d.dialogue) {
        hnavInfo('La page a affiché ' + d.dialogue.type + ' : ' + d.dialogue.message, false);
      } else if (d.avertissement) {
        hnavInfo(d.avertissement, false);
      } else if (d.erreur) {
        hnavInfo(d.erreur, true);
      } else if (action === 'fermer') {
        hnavInfo('Session fermée — le prochain bloc ```athena-browser la relancera.', false);
      } else if (!o.silencieux) {
        hnavInfo('');
      }
      majBadgeNavigateur();
      /* v1.7 : le geste ne FORCE PLUS sa propre capture. Chaque action
         envoyait `cadre` juste derrière (2 requêtes par geste) et bloquait
         le flux pendant toute la file : la boucle 200 ms peint de toute
         façon, et bien plus vite. `capturer: true` reste possible au cas par
         cas (une navigation qu'on veut voir tout de suite). */
      if (o.capturer === true) await hudNavCapture(true);
      if (hudNavigateurOuvert()) rendreHudNavigateur();
    } finally {
      /* Le geste est traité côté agent : l'image qui suit contient la lettre
         — c'est LE moment où l'écho doit céder la place. */
      if (action === 'taper') hnavEchoAPrets = true;
      hnavSaisie--; hnavOccupe = false; majBadgeNavigateur();
    }
  }).catch((err) => {
    hnavEchoAPrets = true;
    hnavOccupe = false;
    hnavDiag('geste ' + action + ' échoué', err);
    hnavInfo('Erreur navigateur : ' + String((err && err.message) || err).slice(0, 100), true);
    majBadgeNavigateur();
  });
  return hnavFile;
}

/* v1.6 : adresse tapée dans la barre. Une personne qui écrit une URL a
   CHOISI le site : on garde la modale 428 de l'agent (défense en profondeur)
   mais on la valide ici, exactement comme pour un bloc manuel. */
async function hnavOuvrirAdresse(brut) {
  const url = String(brut || '').trim();
  if (!url) return;
  const ressembleUrl = /^(https?:|file:|vfs:)/i.test(url) || (/^[^\s]+\.[a-z]{2,}(\/|$)/i.test(url) && !url.includes(' '));
  const avecScheme = /^(https?:|file:)/i.test(url)
    ? url
    : ressembleUrl
      ? 'https://' + url
      : 'https://html.duckduckgo.com/html/?q=' + encodeURIComponent(url);
  try {
    if (/^https?:/i.test(avecScheme) && new URL(avecScheme).origin === location.origin) {
      hnavWebActif = true;
      hnavWebHtml = null;
      hnavWebUrl = avecScheme;
      return hnavAfficherWebCourant();
    }
  } catch (_) {}
  /* Mode Desktop Rust (Tauri v2) : WebView2 enfant intégré dans #navigateur-corps (même fenêtre, zéro popup) */
  if (typeof window !== 'undefined' && window.AthenaTauri && window.AthenaTauri.enabled) {
    hnavWebActif = false;
    hnavWebHtml = null;
    hnavEtat = 'pret';
    hnavUrl = avecScheme;
    const champUrl = document.getElementById('navigateur-url');
    if (champUrl) champUrl.value = avecScheme;
    const panneau = document.getElementById('navigateur-corps');
    if (panneau) panneau.replaceChildren();
    return window.AthenaTauri.openNativeBrowser(avecScheme).then((res) => {
      const uFin = (res && res.url) ? res.url : avecScheme;
      hnavUrl = uFin;
      if (champUrl) champUrl.value = uFin;
      hnavMajOutilsWeb();
    }).catch((err) => {
      if (!panneau) return;
      panneau.replaceChildren();
      const box = document.createElement('div');
      box.className = 'hnav-accueil';
      const h3 = document.createElement('h3');
      h3.className = 'hnav-accueil-titre';
      h3.textContent = 'Erreur navigateur intégré';
      const p = document.createElement('p');
      p.className = 'hnav-accueil-desc';
      p.textContent = String((err && err.message) || err);
      box.append(h3, p);
      panneau.appendChild(box);
    });
  }
  /* Si l’état Playwright est encore inconnu, re-sonder l’agent avant de basculer en mode lecteur */
  if (hnavEtat === 'inconnu') {
    try { await hudNavEtat(); } catch (_) {}
  }
  /* Si l’agent Playwright local n’est pas connecté, navigation directe dans le navigateur intégré */
  if (hnavEtat !== 'pret' && hnavEtat !== 'inactif') {
    return hnavNaviguerWeb(avecScheme, { push: true });
  }
  hnavWebActif = false;
  hnavWebHtml = null;
  const poster = (confirme, nonce) => hudNavApi({ action: 'ouvrir', arg: avecScheme,
    confirme: confirme === true, nonce: typeof nonce === 'string' && nonce ? nonce : undefined });
  return hnavFile = hnavFile.then(async () => {
    hnavSaisie++;
    hnavOccupe = true;
    majBadgeNavigateur();
    try {
      let rep = await poster(false);
      if (rep.st === 428) {
        hnavPrechauffer();   /* v1.5 : Firefox démarre pendant qu'il lit la modale */
        const confirme = await boiteModale({
          titre: 'Ouvrir ce site dans le navigateur ?',
          message: (rep.d && rep.d.origine ? 'Site : ' + rep.d.origine + '\n' : '')
            + 'Adresse : ' + avecScheme.slice(0, 200)
            + '\nAgent local 127.0.0.1:3020 — Firefox est piloté par le modèle.',
          labelOk: 'Lancer',
        });
        if (!confirme) { hnavInfo('Ouverture annulée.', false); return; }
        rep = await poster(true, rep.d && rep.d.nonce);
      }
      const d = rep.d || {};
      hnavSeq++;
      if (typeof d.navigateur === 'string') hnavEtat = d.navigateur;
      else if (rep.st === 200 && d.ok !== false) hnavEtat = 'pret';
      if (typeof d.url === 'string' && d.url) {
        hnavUrl = d.url;
        const champUrl = document.getElementById('navigateur-url');
        if (champUrl) champUrl.value = d.url;
      }
      if (rep.st === 401 || rep.st === 403 || rep.st === 503) {
        hnavInfo(d.erreur || ('Agent indisponible (HTTP ' + rep.st + ') — bascule en mode lecteur'), true);
        await hnavNaviguerWeb(avecScheme, { push: true });
        return;
      }
      if (rep.st !== 200 || d.ok === false) hnavInfo(d.erreur || ('HTTP ' + rep.st), true);
      else hnavInfo('');
      majBadgeNavigateur();
      await hudNavCapture(true);
      if (hudNavigateurOuvert()) {
        rendreHudNavigateur();
        if (!hnavFluxActif) hnavFluxDemarrer();
      }
    } finally { hnavSaisie--; hnavOccupe = false; majBadgeNavigateur(); }
  }).catch((err) => {
    hnavOccupe = false;
    hnavDiag('ouverture adresse échouée, repli lecteur', err);
    majBadgeNavigateur();
    hnavNaviguerWeb(avecScheme, { push: true });
  });
}

/* La molette déclenche beaucoup d'événements : on cumule pendant un
   quart de seconde puis on envoie UN seul défilement. */
function hnavCumulerRoue(g) {
  if (!hnavRoue) hnavRoue = { x: g.x, y: g.y, dx: 0, dy: 0 };
  hnavRoue.dx += g.dx;
  hnavRoue.dy += g.dy;
  if (hnavRoueTimer) return;
  hnavRoueTimer = setTimeout(() => {
    hnavRoueTimer = null;
    const r = hnavRoue;
    hnavRoue = null;
    if (r) hnavGeste('defiler', [r.x, r.y, Math.round(r.dx), Math.round(r.dy)].join(','));
  }, HNAV_ROUE_MS);
}

/* Une seule frappe → le nom de touche attendu par Playwright. Les simples
   modificateurs (Shift tout seul) ne produisent rien : on les ignore. */
function hnavNomTouche(e) {
  return window.AthenaBrowserStream ? window.AthenaBrowserStream.nomTouchePlaywright(e) : null;
}

/* ---- v1.7 : FRAPPE EN LOT ----------------------------------------------
   Une lettre = une requête `touche` + une capture = 2 aller-retours par
   caractère : taper « Bonjour » gelait le panneau pendant toute la saisie
   (et donnait l'impression que le navigateur « se coupait »). On accumule
   150 ms puis on envoie UN `taper` — Playwright tape alors le mot d'un coup,
   à 15 ms par lettre. Les touches non-caractères (Entrée, Retour, raccourcis)
   sont vidées PUIS envoyées : l'ordre tapé est toujours l'ordre reçu. */
function hnavViderTampon() {
  if (hnavTamponTimer) { clearTimeout(hnavTamponTimer); hnavTamponTimer = null; }
  const t = hnavTampon;
  hnavTampon = '';
  if (!t) return null;
  hnavEchoAPrets = false;      /* P3 : la lettre part vers l'agent, l'écho tient */
  return hnavGeste('taper', t, { silencieux: true });
}

function hnavFrappe(k) {
  if (k.length === 1) {
    hnavTampon += k;
    hnavEchoTexte(hnavTampon);          /* P3 : on voit la lettre tout de suite */
    if (!hnavTamponTimer) {
      hnavTamponTimer = setTimeout(() => { hnavTamponTimer = null; hnavViderTampon(); }, HNAV_TAMPON_MS);
    }
    return;
  }
  hnavViderTampon();
  hnavGeste('touche', k);
}

/* Fermeture d'un HUD docké : on rend la largeur à la page (sauf si
   l'interpréteur occupe toujours la place — un seul HUD à droite à la fois). */
function fermerHudNavigateur() {
  fermerSidebarDroite();
}

function ouvrirHudNavigateur(depuisSidebar) {
  if (!depuisSidebar) { ouvrirSidebarDroite('navigateur'); return; }
  const panneau = document.getElementById('hud-navigateur');
  const corps = document.getElementById('navigateur-corps');
  if (!panneau) return;
  hnavInfo('');
  if (corps && !hnavWebActif) {
    hnavRendreAccueilWeb(corps);
  }
  if (typeof window !== 'undefined' && window.AthenaTauri && window.AthenaTauri.enabled) {
    hnavEtat = 'pret';
    hnavMoteur = 'WebView2';
    hnavVersion = 'natif';
    if (corps && !window.AthenaTauri.isBrowserActive() && !hnavWebActif) hnavRendreAccueilWeb(corps);
    hnavMajOutilsWeb();
    return;
  }
  rendreHudNavigateur();
  (async () => {
    hnavPrechauffer();
    await hudNavEtat();
    if (hnavEtat === 'pret' && !hnavWebActif) await hudNavCapture(true);
    rendreHudNavigateur();
    if (hudNavigateurOuvert()) hudNavDemarrerRafraichissement();
  })();
}

(function initHudNavigateur() {
  const btnSidebar = document.getElementById('btn-sidebar-droite');
  const btnSidebarFermer = document.getElementById('sidebar-droite-fermer');
  const tabFichiers = document.getElementById('liste-fichiers');
  const bouton = document.getElementById('btn-navigateur');
  const panneau = document.getElementById('hud-navigateur');
  const corps = document.getElementById('navigateur-corps');
  const fermer = document.getElementById('navigateur-fermer');
  const bord = document.getElementById('navigateur-bord');
  const precedent = document.getElementById('navigateur-precedent');
  const suivant = document.getElementById('navigateur-suivant');
  const recharger = document.getElementById('navigateur-recharger');
  const session = document.getElementById('navigateur-session');
  const adresse = document.getElementById('navigateur-url');
  const btnExterne = document.getElementById('navigateur-externe');
  if (!bouton || !panneau || !corps) return;
  majBadgeNavigateur();

  if (btnSidebar) {
    btnSidebar.addEventListener('click', (e) => {
      e.stopPropagation();
      const rside = document.getElementById('sidebar-droite');
      if (rside && !rside.hidden) fermerSidebarDroite();
      else ouvrirSidebarDroite(rsideOngletActif || 'menu');
    });
  }
  const btnMenuPlus = document.getElementById('rside-btn-menu');
  if (btnMenuPlus) {
    btnMenuPlus.addEventListener('click', (e) => { e.stopPropagation(); ouvrirSidebarDroite('menu'); });
  }
  const btnTerm = document.getElementById('rside-btn-terminal');
  if (btnTerm) {
    btnTerm.addEventListener('click', (e) => { e.stopPropagation(); ouvrirSidebarDroite('terminal'); });
  }
  const searchPill = document.getElementById('rside-search');
  if (searchPill) {
    searchPill.addEventListener('input', () => rsideRendreMainMenu(searchPill.value));
    searchPill.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      const val = searchPill.value.trim();
      if (!val) return;
      const ressembleUrl = /^(https?:|file:)/i.test(val) || (/^[^\s]+\.[a-z]{2,}(\/|$)/i.test(val) && !val.includes(' '));
      if (ressembleUrl || /^localhost(:\d+)?/i.test(val)) {
        ouvrirSidebarDroite('navigateur');
        hnavOuvrirAdresse(val);
        searchPill.value = '';
        return;
      }
      const matchFile = tousLesFichiersEspace().find((f) => String(f.chemin || f.nom || '').toLowerCase().includes(val.toLowerCase()));
      if (matchFile && matchFile.contenu != null) {
        ouvrirCodeDansSidebar(matchFile);
        searchPill.value = '';
        return;
      }
      ouvrirSidebarDroite('fichiers');
      rendrePanneauFichiers(val);
    });
  }
  /* Le formulaire #rside-term-form est géré exclusivement par docs/pty-terminal.js */
  if (btnSidebarFermer) {
    btnSidebarFermer.addEventListener('click', (e) => { e.stopPropagation(); fermerSidebarDroite(); });
  }
  if (tabFichiers) {
    tabFichiers.addEventListener('click', (e) => { e.stopPropagation(); ouvrirSidebarDroite('fichiers'); });
  }
  bouton.addEventListener('click', (e) => {
    e.stopPropagation();
    ouvrirSidebarDroite('navigateur');
  });
  if (fermer) fermer.addEventListener('click', (e) => { e.stopPropagation(); fermerSidebarDroite(); });

  const naviguerHistWeb = (delta) => {
    const cible = hnavWebIdx + delta;
    if (cible < 0 || cible >= hnavWebHist.length) return;
    hnavWebIdx = cible;
    const item = hnavWebHist[cible];
    hnavWebUrl = item.url;
    hnavWebTitre = item.titre;
    hnavWebHtml = item.html;
    if (adresse) adresse.value = item.url;
    hnavAfficherWebCourant();
  };
  const versPage = (action) => {
    hnavInfo('');
    if (typeof window !== 'undefined' && window.AthenaTauri && window.AthenaTauri.enabled && window.AthenaTauri.isBrowserActive()) {
      window.AthenaTauri.navBrowser(action).catch(() => {});
      return;
    }
    if (hnavWebActif || hnavEtat !== 'pret') {
      if (action === 'retour') naviguerHistWeb(-1);
      else if (action === 'suivant') naviguerHistWeb(1);
      else if (action === 'recharger') hnavAfficherWebCourant();
      return;
    }
    hnavGeste(action);
  };
  if (precedent) precedent.addEventListener('click', (e) => { e.stopPropagation(); versPage('retour'); });
  if (suivant) suivant.addEventListener('click', (e) => { e.stopPropagation(); versPage('suivant'); });
  if (recharger) recharger.addEventListener('click', (e) => { e.stopPropagation(); versPage('recharger'); });
  if (session) session.addEventListener('click', (e) => {
    e.stopPropagation();
    hnavInfo('');
    if (hnavWebActif) {
      hnavWebActif = false;
      hnavWebHtml = null;
      hnavWebUrl = '';
      hnavWebTexte = '';
      hnavWebHist = [];
      hnavWebIdx = -1;
      if (adresse) adresse.value = '';
      hnavRendreAccueilWeb(corps);
      return;
    }
    hnavGeste('fermer');
  });
  if (btnExterne) btnExterne.addEventListener('click', (e) => {
    e.stopPropagation();
    const cible = (!hnavWebActif && hnavUrl ? hnavUrl : hnavWebUrl) || hnavUrl || hnavWebUrl || '';
    if (cible && /^https?:/i.test(cible)) {
      try { if (new URL(cible).origin === location.origin) return; } catch (_) {}
      window.open(cible, '_blank', 'noopener,noreferrer');
    }
  });
  if (adresse) {
    /* Lancement navigateur uniquement sur validation Enter (zéro spawn par frappe). */
    adresse.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        adresse.blur();
        hnavOuvrirAdresse(adresse.value);
        return;
      }
      /* Les frappes de la barre ne partent pas vers la PAGE (sinon on
         taperait l'adresse dans le site affiché), sauf Échap. */
      if (e.key !== 'Escape') e.stopPropagation();
    });
    adresse.addEventListener('click', (e) => e.stopPropagation());
  }

  /* ---- Surface : clic, molette, clavier → gestes rejoués par l'agent ----
     Le HUD est DOCKÉ (comme le rendu) : il ne se ferme PAS au clic extérieur,
     sinon on ne pourrait plus cliquer la conversation pendant qu'on navigue. */
  corps.addEventListener('click', (e) => {
    if (hnavWebActif || hnavEtat !== 'pret') return;
    e.stopPropagation();
    if (hnavClicIgnore) { hnavClicIgnore = false; return; }
    const p = hnavVersPage(corps, e);
    if (!p) return;
    e.preventDefault();
    hnavGeste('point', p.x + ',' + p.y);
    corps.focus({ preventScroll: true });
  });
  corps.addEventListener('pointerdown', (e) => {
    if (hnavWebActif || e.button !== 0 || hnavEtat !== 'pret') return;
    hnavEchoPoint(e, true);
    hnavClicIgnore = false;
    const p = hnavVersPage(corps, e);
    if (!p) return;
    hnavGlisse = { x: p.x, y: p.y, id: e.pointerId, bouge: false };
  });
  corps.addEventListener('pointermove', (e) => {
    if (!hnavGlisse || hnavGlisse.id !== e.pointerId) return;
    const p = hnavVersPage(corps, e);
    if (!p) return;
    if (Math.abs(p.x - hnavGlisse.x) >= 5 || Math.abs(p.y - hnavGlisse.y) >= 5) hnavGlisse.bouge = true;
  });
  const finirGlisse = (e, annule) => {
    if (!hnavGlisse || hnavGlisse.id !== e.pointerId) return;
    const g = hnavGlisse;
    hnavGlisse = null;
    if (annule || !g.bouge) return;
    const p = hnavVersPage(corps, e) || { x: g.x, y: g.y };
    hnavClicIgnore = true;
    hnavGeste('glisser', [g.x, g.y, p.x, p.y].join(','));
    corps.focus({ preventScroll: true });
  };
  corps.addEventListener('pointerup', (e) => finirGlisse(e, false));
  corps.addEventListener('pointercancel', (e) => finirGlisse(e, true));
  /* Clic droit : uniquement en mode Playwright (sinon menu natif conservé). */
  corps.addEventListener('contextmenu', (e) => {
    if (hnavWebActif || hnavEtat !== 'pret') return;
    e.preventDefault();
    e.stopPropagation();
    hnavEchoPoint(e, true);
    const p = hnavVersPage(corps, e);
    if (p) hnavGeste('point', p.x + ',' + p.y + ',3');
  });
  corps.addEventListener('wheel', (e) => {
    if (hnavWebActif || hnavEtat !== 'pret') return;
    hnavEchoPoint(e, true);
    e.preventDefault();
    e.stopPropagation();
    const p = hnavVersPage(corps, e);
    if (p) hnavCumulerRoue({ x: p.x, y: p.y, dx: e.deltaX, dy: e.deltaY });
  }, { passive: false });
  corps.addEventListener('keydown', (e) => {
    if (hnavWebActif || hnavEtat !== 'pret') return;
    if (e.key === 'Escape') return;
    e.stopPropagation();
    const k = hnavNomTouche(e);
    if (!k) return;
    e.preventDefault();
    hnavFrappe(k);
  });
  corps.addEventListener('paste', (e) => {
    if (hnavWebActif || hnavEtat !== 'pret') return;
    const t = e.clipboardData ? e.clipboardData.getData('text') : '';
    if (!t) return;
    e.preventDefault();
    e.stopPropagation();
    hnavViderTampon();
    hnavGeste('taper', t);
  });
  /* v1.6 : SURVOL. Avant, mouse.move n'existait qu'au moment d'un clic :
     aucun lien ne se surlignait, aucun menu :hover ne s'ouvrait — on ne
     voyait pas où le clic allait atterrir. v1.7 : throttle 200 → 80 ms et
     seuil 12 → 5 px, sinon le surlignage arrivait APRÈS mon geste suivant
     (« ce n'est pas une vraie souris »). */
  let survolT = 0;
  let survolX = -1;
  let survolY = -1;
  corps.addEventListener('mousemove', (e) => {
    if (hnavWebActif || hnavEtat !== 'pret') return;
    hnavEchoPoint(e);
    if (hnavSaisie || hnavGlisse) return;
    const maintenant = Date.now();
    if (maintenant - survolT < 220) return;
    const p = hnavVersPage(corps, e);
    if (!p) return;
    if (Math.abs(p.x - survolX) < 16 && Math.abs(p.y - survolY) < 16) return;
    survolT = maintenant;
    survolX = p.x;
    survolY = p.y;
    /* silencieux : ne gâche pas un message d'erreur affiché par un clic ;
       pas de capture non plus, la boucle 200 ms suffit à montrer le survol. */
    hnavGeste('survol', p.x + ',' + p.y, { silencieux: true, capturer: false });
  });
  /* P5 : la souris sort de l'image → le point aussi (comme un vrai curseur). */
  corps.addEventListener('mouseleave', hnavEchoEffacer);
  /* On rend le focus au corps quand on clique dedans : sans ça, après un
     clic sur un lien la frappe repart vers le composeur de messages. */
  corps.addEventListener('mousedown', () => { if (!hnavWebActif && hnavEtat === 'pret') corps.focus({ preventScroll: true }); });

  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !panneau.hidden) fermerHudNavigateur();
  });

  /* Poignée de redimensionnement gérée par docs/browser-panel.js */

  /* Une seule requête au chargement : badge juste dès la première frame
     (une session survivant à un rechargement reste visible). Borné à
     ~30 s : si l'agent est vraiment mort on cesse de sonder, et c'est
     l'ouverture du panneau qui reprend la main. */
  let tentatives = 0;
  const sonder = async () => {
    await hudNavEtat();
    tentatives++;
    if (hnavEtat === 'inconnu' && tentatives < 15) setTimeout(sonder, HNAV_REPRISE_MS);
  };
  sonder();
})();
