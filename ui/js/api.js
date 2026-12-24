const MODE_QA = new URLSearchParams(location.search).has('qa');
function publierHooks(nom, obj) { if (MODE_QA) window[nom] = obj; }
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
function delaiFetch(ms) { return PEUT_TIMEOUT ? AbortSignal.timeout(ms) : undefined; }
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
function jetonAgentLocal() {
  try { if (window.ATHENA_AGENT_TOKEN) return String(window.ATHENA_AGENT_TOKEN).trim(); } catch (_) {}
  try {
    const k = JSON.parse(localStorage.getItem('athena_api_keys') || '{}') || {};
    return String((k && k.agent) || '').trim();
  } catch (_) { return ''; }
}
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
function libererApercu(fichier) {
  if (fichier && fichier.apercu) {
    try { URL.revokeObjectURL(fichier.apercu); } catch (_) {}
    fichier.apercu = null;
  }
}
function extensionFichier(nom) {
  const m = /\.([a-z0-9]{1,6})$/i.exec(String(nom || ''));
  return m ? m[1].toLowerCase() : '';
}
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
    /* puce immédiate (« … envoi »), mise à jour à la fin du transfert */
    const attente = { name: fichier.name, size: fichier.size, status: 'uploading', chunks: 0, file_id: null, erreur: null };
    fichiersJoints.push(attente);
    afficherFichiers(); majBouton();
    try {
      Object.assign(attente, await uploaderFichier(fichier));
    } catch (e) {
      attente.status = 'failed';
      attente.erreur = (e && e.message) || 'transfert impossible';
    }
    /* v20260926a (pièces jointes) : on garde en mémoire le contenu TEXTUEL du
       fichier — seul moyen pour les chemins sans serveur (Pages) de faire
       lire le fichier au modèle. Borne stricte + sniffer binaire ; si c'est du
       binaire ou trop gros, rien n'est retenu (le nom reste joint). */
    if (attente.file_id) {
      const texte = await lireTexteSiPossible(fichier);
      if (texte) contenusFichiers.set(attente.file_id, texte);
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
function endpointChat() {
  return '/api/chat';
}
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
  /* v1.2 (audit) : un texte de 219 Ko n'est ni « binaire » ni « trop
     volumineux » — on lit le début (1 Mo) avec mention, au lieu de null. */
  const tronque = fichier.size > MAX_CONTENU_JOINT;
  const source = tronque && typeof fichier.slice === 'function' ? fichier.slice(0, MAX_CONTENU_JOINT) : fichier;
  const texte = await lectureTexte(source);
  if (texte == null || !texte.length) return null;
  if (compteOctetsDeControle(texte) / texte.length > 0.02) return null;
  return tronque ? texte + '\n[…fichier volumineux : début seul transmis…]' : texte;
}
function enrichirPieces(pieces) {
  if (!pieces || !pieces.length) return [];
  /* v20261007 (coût) : budget GLOBAL de contenu, aligné sur le shim — le
     texte excédentaire était de toute façon tronqué côté moteur. */
  let restant = BUDGET_CONTENU_PIECES;
  return pieces.slice(0, MAX_PIECES).map((p) => {
    const piece = p || {};
    const sortie = { file_id: piece.file_id };
    if (piece.name) sortie.name = piece.name;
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
  btnEl.disabled = occupe ? false : (!saisieEl.value.trim() && fichiersJoints.length === 0);
}
function afficherFichiers() {
  apercuFichiersEl.replaceChildren();
  fichiersJoints.forEach((fichier) => {
    const chip = document.createElement('div');
    chip.className = 'file-chip';
    if (fichier.status === 'failed') chip.classList.add('echec');
    /* v1.2 (anti-bâclage) : binaire indexé mais sans texte lisible côté
       navigateur (PDF/image) — sur Pages, sans sidecar, le modèle n'a rien
       à lire et invente. On le signale, mais plus dans la puce : ce texte y
       prenait une place pour une information que l'infobulle porte déjà. */
    const sansTexte = fichier.status === 'indexed' && fichier.file_id
      && !contenusFichiers.get(fichier.file_id);
    /* v20261007 (dz) : la puce est revenue à sa forme la plus simple — une
       PASTILLE D'EXTENSION, le nom, et le retrait. Les libellés d'état
       (« indexé », « texte non lisible ») et les icônes sont retirés : sur une
       rangée de pièces jointes, ils répetaient la même information_state par
       fichier et repoussaient le nom vers la troncature.
       Ce qui reste n'est pas de la décoration : l'extension sert à identifier
       le fichier d'un coup d'œil, et le retrait est le seul contrôle.
       Une IMAGE affiche sa vignette à la place de la pastille — c'est le seul
       élément de la puce qui porte une information impossible à écrire. */
    const corps = document.createElement('div');
    corps.className = 'file-chip-corps';
    const image = apercuImageSur(fichier);
    if (image) {
      const vignette = document.createElement('img');
      vignette.className = 'file-chip-image';
      vignette.src = image.url;
      vignette.alt = fichier.name;          /* accessibilité : l'image porte un nom */
      vignette.loading = 'lazy';
      vignette.decoding = 'async';
      corps.appendChild(vignette);
    } else {
      const ext = extensionFichier(fichier.name);
      if (ext) {
        const pastille = document.createElement('span');
        pastille.className = 'file-chip-extension';
        pastille.textContent = ext.toUpperCase();
        corps.appendChild(pastille);
      }
    }
    const nom = document.createElement('span');
    nom.className = 'file-chip-name';
    nom.textContent = fichier.name;
    nom.title = fichier.name;
    const details = [tailleFichier(fichier.size || 0)];
    if (fichier.chunks) details.push(fichier.chunks + ' seg.');
    const resume = details.join(' · ');
    chip.title = fichier.name + ' · ' + resume
      + (sansTexte ? ' · sans texte lisible' : '')
      + (fichier.status === 'failed' && fichier.erreur ? ' · ' + fichier.erreur : '');
    corps.appendChild(nom);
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
    chip.append(corps, retirer);
    apercuFichiersEl.appendChild(chip);
  });
}
