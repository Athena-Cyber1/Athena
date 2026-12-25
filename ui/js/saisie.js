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

function heureCourte(ts) {
  try { return new Date(ts).toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }); }
  catch { return ''; }
}

function tableauSimple(entetes, lignes) {
  const table = document.createElement('table');
  table.className = 'journal-table';
  const thead = document.createElement('thead');
  const tr = document.createElement('tr');
  entetes.forEach((h) => { const th = document.createElement('th'); th.textContent = h; tr.appendChild(th); });
  thead.appendChild(tr);
  const tbody = document.createElement('tbody');
  lignes.forEach((cells) => {
    const row = document.createElement('tr');
    cells.forEach((c) => { const td = document.createElement('td'); td.textContent = c; row.appendChild(td); });
    tbody.appendChild(row);
  });
  table.append(thead, tbody);
  const cadre = document.createElement('div');
  cadre.className = 'journal-cadre';
  cadre.appendChild(table);
  return cadre;
}

function copierTexteRepli(texte, fini) {
  /* v20260922j (bug 14) : un execCommand qui lançait laissait la textarea
     dans le DOM (fuite) et sautait fini() (aucun retour visuel) — le bloc
     try/finally garantit le nettoyage et le retour dans TOUS les cas. */
  const z = document.createElement('textarea');
  z.value = texte;
  z.setAttribute('readonly', '');
  z.style.position = 'fixed';
  z.style.opacity = '0';
  document.body.appendChild(z);
  try {
    z.select();
    document.execCommand('copy');
    fini();
  } catch { /* copie impossible */ }
  finally { z.remove(); }
}

function copierTexte(texte, bouton) {
  const fini = () => {
    bouton.replaceChildren(icoSvg('check'));
    bouton.classList.add('copie-ok');
    setTimeout(() => { bouton.replaceChildren(icoSvg('copy')); bouton.classList.remove('copie-ok'); }, 1200);
  };
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(texte).then(fini).catch(() => copierTexteRepli(texte, fini));
  } else copierTexteRepli(texte, fini);
}

function boiteModale({ titre, message, champ = null, labelOk = 'Confirmer', labelAnnuler = 'Annuler', danger = false, info = false }) {
  return new Promise((resoudre) => {
    /* v20260926d (kimi) : pile des modales — Escape ne ferme que la DERNIÈRE
       (avant, deux modales empilées se fermaient d'un coup : stopPropagation
       ne bloque pas les autres listeners document). */
    if (!window.__modalesAthena) window.__modalesAthena = [];
    const precedentFocus = document.activeElement;
    const voile = document.createElement('div');
    voile.className = 'voile-modale';
    voile.setAttribute('role', 'dialog');
    voile.setAttribute('aria-modal', 'true');
    voile.setAttribute('aria-label', titre);
    const boite = document.createElement('div');
    boite.className = 'modale';
    const h = document.createElement('h3');
    h.textContent = titre;
    const p = document.createElement('div');
    p.className = 'modale-message';
    p.textContent = message;
    boite.append(h, p);
    let input = null;
    if (champ !== null) {
      input = document.createElement('input');
      input.className = 'modale-champ';
      input.value = champ;
      input.maxLength = 60;
      input.setAttribute('aria-label', titre);
      boite.appendChild(input);
    }
    const actions = document.createElement('div');
    actions.className = 'modale-actions';
    const fermer = (ok) => {
      document.removeEventListener('keydown', surTouche);
      const pile = window.__modalesAthena || [];
      const idx = pile.indexOf(voile);
      if (idx >= 0) pile.splice(idx, 1);
      voile.remove();
      /* v20260926d : le focus revient à l'élément déclencheur. */
      try {
        if (precedentFocus && precedentFocus.isConnected && typeof precedentFocus.focus === 'function') precedentFocus.focus();
      } catch { /* focus optionnel */ }
      resoudre(ok ? (champ !== null ? (input.value.trim() || null) : true) : null);
    };
    if (!info) {
      const annuler = document.createElement('button');
      annuler.type = 'button';
      annuler.textContent = labelAnnuler;
      annuler.addEventListener('click', () => fermer(false));
      actions.appendChild(annuler);
    }
    const ok = document.createElement('button');
    ok.type = 'button';
    ok.textContent = labelOk;
    ok.className = danger ? 'modale-danger' : 'modale-principal';
    ok.addEventListener('click', () => fermer(true));
    actions.appendChild(ok);
    boite.appendChild(actions);
    voile.appendChild(boite);
    voile.addEventListener('mousedown', (e) => { if (e.target === voile) fermer(false); });
    const piegerTab = (e) => {
      const focusables = [...voile.querySelectorAll('button, input, [tabindex]')].filter((el) => !el.disabled);
      if (!focusables.length) return;
      const premier = focusables[0];
      const dernier = focusables[focusables.length - 1];
      if (e.shiftKey && document.activeElement === premier) { e.preventDefault(); dernier.focus(); }
      else if (!e.shiftKey && document.activeElement === dernier) { e.preventDefault(); premier.focus(); }
    };
    const surTouche = (e) => {
      /* v20260926d : seule la modale du dessus réagit (pile) + piège Tab. */
      const pile = window.__modalesAthena || [];
      if (pile.length && pile[pile.length - 1] !== voile) return;
      if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); fermer(false); return; }
      if (e.key === 'Tab') piegerTab(e);
    };
    document.addEventListener('keydown', surTouche);
    window.__modalesAthena.push(voile);
    document.body.appendChild(voile);
    /* NB : le focus va au champ (ou au bouton) ; Escape/Entrée sont traités
       LOCALEMENT (puis stopPropagation) car stopPropagation empêcherait
       sinon l'événement d'atteindre le listener document — Échap semblerait
       inopérant (bug attrapé par la QA navigateur v9.4). */
    const surToucheChamp = (e) => {
      if (e.key === 'Enter') { e.preventDefault(); fermer(true); }
      else if (e.key === 'Escape') { e.preventDefault(); fermer(false); }
      /* v20260926d : le piège Tab vit aussi ici — ce handler stoppe la
         propagation, la version document ne verrait jamais Tab sinon. */
      else if (e.key === 'Tab') piegerTab(e);
      e.stopPropagation(); // pas de raccourci global du chat derrière la modale
    };
    if (input) {
      input.addEventListener('keydown', surToucheChamp);
      input.focus();
      input.select();
    } else {
      ok.addEventListener('keydown', surToucheChamp);
      ok.focus();
    }
  });
}

function notifier(message, action) {
  if (toastActif) toastActif.remove();
  /* v20260926d (kimi) : appel précoce (avant le rendu du shell) = crash. */
  const shellEl = document.querySelector('.chat-shell');
  if (!shellEl) return;
  const t = document.createElement('div');
  t.className = 'toast-notice';
  t.setAttribute('role', 'status');
  const span = document.createElement('span');
  span.className = 'toast-message';
  span.textContent = message;
  t.appendChild(span);
  if (action) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'toast-action';
    b.textContent = action.label || 'Ouvrir';
    b.addEventListener('click', () => {
      t.remove();
      if (toastActif === t) toastActif = null;
      action.action();
    });
    t.appendChild(b);
  }
  shellEl.appendChild(t);
  toastActif = t;
  setTimeout(() => {
    if (!t.isConnected) return;
    t.classList.add('part');
    setTimeout(() => {
      t.remove();
      if (toastActif === t) toastActif = null;
    }, 260);
  }, 6000);
}

function majBoutonArret() {
  /* v20261007 (dm) : le point anime du plan suit l etat REEL du bouton, pas une minuterie. */
  majPlanActivite();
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
     1, la réconciliation le croit vivant, et le bouton reste sur « Arrêter »
     POUR LE RESTE DE LA SESSION. C'est exactement le symptôme « il reste
     bloqué, un rechargement suffit » : l'état ne vit qu'en mémoire.
     Après un arrêt demandé, l'utilisateur n'attend plus rien : attendre
     indéfiniment un abort qui ne revient pas n'est pas une garantie, c'est un
     blocage. Délai de grâce pour le déballage normal, puis on libère quoi
     qu'il arrive — l'abort a déjà été envoyé partout. */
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
