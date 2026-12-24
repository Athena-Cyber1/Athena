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
  /* v20260922j (bug 14) : un execCommand qui lanÃ§ait laissait la textarea
     dans le DOM (fuite) et sautait fini() (aucun retour visuel) â€” le bloc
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
    /* v20260926d (kimi) : pile des modales â€” Escape ne ferme que la DERNIÃˆRE
       (avant, deux modales empilÃ©es se fermaient d'un coup : stopPropagation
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
      /* v20260926d : le focus revient Ã  l'Ã©lÃ©ment dÃ©clencheur. */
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
      /* v20260926d : seule la modale du dessus rÃ©agit (pile) + piÃ¨ge Tab. */
      const pile = window.__modalesAthena || [];
      if (pile.length && pile[pile.length - 1] !== voile) return;
      if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); fermer(false); return; }
      if (e.key === 'Tab') piegerTab(e);
    };
    document.addEventListener('keydown', surTouche);
    window.__modalesAthena.push(voile);
    document.body.appendChild(voile);
    /* NB : le focus va au champ (ou au bouton) ; Escape/EntrÃ©e sont traitÃ©s
       LOCALEMENT (puis stopPropagation) car stopPropagation empÃªcherait
       sinon l'Ã©vÃ©nement d'atteindre le listener document â€” Ã‰chap semblerait
       inopÃ©rant (bug attrapÃ© par la QA navigateur v9.4). */
    const surToucheChamp = (e) => {
      if (e.key === 'Enter') { e.preventDefault(); fermer(true); }
      else if (e.key === 'Escape') { e.preventDefault(); fermer(false); }
      /* v20260926d : le piÃ¨ge Tab vit aussi ici â€” ce handler stoppe la
         propagation, la version document ne verrait jamais Tab sinon. */
      else if (e.key === 'Tab') piegerTab(e);
      e.stopPropagation(); // pas de raccourci global du chat derriÃ¨re la modale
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
  /* v20260926d (kimi) : appel prÃ©coce (avant le rendu du shell) = crash. */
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
    btnEl.title = 'ArrÃªter la gÃ©nÃ©ration';
    btnEl.setAttribute('aria-label', 'ArrÃªter la gÃ©nÃ©ration');
    btnEl.classList.add('en-cours');
    /* v20261007 (dl) â€” LE BOUTON Â« ARRÃŠTER Â» DOIT TOUJOURS ÃŠTRE ACTIONNABLE.
       C'est le bug exact du symptÃ´me Â« le bouton reste figÃ© sur l'arrÃªt Â».
       `disabled` n'est gÃ©rÃ© que par `majBouton()` (`occupÃ© ? false : ...`),
       or plusieurs chemins posent le verrou en n'appelant QUE `majBoutonArret()` :
       Â« RÃ©gÃ©nÃ©rer Â» (Alt+R) le fait, Â« Continuer Â» aussi, et `verrouiller()`
       dans le flux d'envoi. RÃ©sultat : aprÃ¨s Alt+R sur un champ vide, le
       bouton PORTAIT le libellÃ© Â« ArrÃªter la gÃ©nÃ©ration Â» et l'icÃ´ne d'arrÃªt,
       mais restait `disabled` â€” hÃ©ritÃ© de l'Ã©tat au repos. L'arrÃªt devenait
       donc IMPOSSIBLE, et le bouton restait figÃ© sur Â« ArrÃªter Â» jusqu'au
       rechargement de la page. On rend l'invariant au lieu de faire confiance
       Ã  chaque appelant. */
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
     1, la reconciliation le croit vivant, et le bouton reste sur Â« Arreter Â»
     POUR LE RESTE DE LA SESSION. C'est exactement le symptome Â« il reste
     bloque, un rechargement suffit Â» : l'etat ne vit qu'en memoire.
     Apres un arret demande, l'utilisateur n'attend plus rien : attendre
     indefiniment un abort qui ne revient pas n'est pas une garantie, c'est un
     blocage. Delai de grace pour le debaillement normal, puis on libere quoi
     qu'il arrive - l'abort a deja ete envoye partout. */
  const arretForce = arretDemandeDepuis > 0 && (Date.now() - arretDemandeDepuis) > ARRET_GRACE_MS;
  if (occupe && (!vivant || arretForce)) {
    verrouChaine = false;
    occupe = false;
    arretDemandeDepuis = 0;
    /* v20261007 (dv) â€” FUITE DU COMPTEUR DE GÃ‰NÃ‰RATIONS.
       Le dÃ©verrouillage forcÃ© rendait `occupe` mais laissait
       `generationsEnCours` Ã  sa valeur. Or c'est ce compteur qui conditionne
       le dÃ©verrouillage NATUREL de toute gÃ©nÃ©ration future :
           if (!generationsEnCours && !verrouChaine) occupe = false;
       Un compteur restÃ© Ã  1 rend cette condition fausse pour toujours, et
       comme `arretDemandeDepuis` vient d'Ãªtre remis Ã  zÃ©ro, le dÃ©lai de grÃ¢ce
       n'est plus armÃ© : plus rien ne peut libÃ©rer le verrou.
       ConsÃ©quence mesurÃ©e au navigateur : aprÃ¨s un seul arrÃªt restÃ© sans
       rÃ©ponse, l'interface se verrouillait DÃ‰FINITIVEMENT â€” chaque envoi
       suivant incrÃ©mentait puis dÃ©crÃ©mentait sans jamais retomber Ã  zÃ©ro, le
       bouton restait sur Â« ArrÃªter la gÃ©nÃ©ration Â» et plus rien n'Ã©tait
       envoyable. Seul un rechargement de page rendait la main. C'est
       exactement le symptÃ´me Â« il reste bloquÃ©, un rechargement suffit Â», que
       les correctifs prÃ©cÃ©dents (dj/dk/dl) avaient traitÃ© par le repeint et
       le dÃ©lai : le repeint Ã©tait juste, la fuite, elle, restait.
       Ici la gÃ©nÃ©ration est dÃ©finitivement abandonnÃ©e â€” l'arrÃªt a Ã©tÃ© demandÃ©,
       le dÃ©lai de grÃ¢ce est expirÃ© â€” donc son compte doit repartir de zÃ©ro. */
    if (arretForce) generationsEnCours = 0;
  }
  /* repeint dans tous les cas : le bouton doit reflÃ©ter l'Ã©tat rÃ©el, pas
     l'Ã©tat au moment du dernier appel.
     v20261007 (dv) : `majBouton()` manquait. `majBoutonArret()` peint
     l'icÃ´ne, mais c'est `majBouton()` qui rÃ©active l'envoi â€” sans lui, le
     bouton restait inerte aprÃ¨s une libÃ©ration. */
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
  /* Â§8.7 : une demande d'arrÃªt ne survit pas Ã  une NOUVELLE demande. */
  chaineInterrompue = false;
  /* v20260922j (bug 12) : `let` â€” le contenu est RE-LU aprÃ¨s les modales
     (le champ peut Ãªtre Ã©ditÃ© pendant une modale via Tab, et l'ancien code
     Ã©crasait cette Ã©dition avec la capture faite AVANT l'ouverture). */
  let contenu = (texte ?? saisieEl.value).trim();
  if (!contenu && fichiersJoints.length === 0) return;
  /* Commande /mcp : ouvre l'inventaire des serveurs MCP â€” rien n'est envoyÃ©. */
  if (/^\/mcp\b/i.test(contenu)) {
    if (texte == null) {
      saisieEl.value = '';
      ajusterSaisie(); majBouton(); majCompteurSaisie();
    }
    ouvrirPanneauMcp();
    return;
  }
  /* v20260922j (bugs 4+5) : verrou posÃ© AVANT toute modale (double EntrÃ©e ->
     2 modales + 2 gÃ©nÃ©rations, 1er AbortController Ã©crasÃ©, â–  inactif) et
     envoi bloquÃ© pendant un upload (fichiers silencieusement perdus +
     orphelins serveur, aucun DELETE, aucune erreur). */
  const verrouiller = () => { occupe = true; majBoutonArret(); };
  const deverrouiller = () => { occupe = false; majBoutonArret(); majBouton(); };
  if (fichiersJoints.some((f) => f.status === 'uploading')) {
    boiteModale({ titre: 'Fichier en cours dâ€™envoi',
      message: 'Un fichier est encore en cours de transfert â€” attendez la fin de lâ€™indexation ou retirez-le avant dâ€™envoyer.',
      labelOk: 'OK', info: true }).catch(() => {});
    return;
  }
  const indexables = fichiersJoints.filter((f) => f.status === 'indexed');
  const echoues = fichiersJoints.filter((f) => f.status === 'failed');
  if (echoues.length && (contenu || indexables.length)) {
    /* v20260922j (bug 4) : les fichiers Ã©chouÃ©s ne partent JAMAIS en silence
       quand le message part quand mÃªme â€” confirmation explicite + purge. */
    verrouiller();
    const accord = await boiteModale({
      titre: 'Fichier non transmis',
      message: (echoues.length === 1
        ? 'Â« ' + echoues[0].name + ' Â» nâ€™a pas pu Ãªtre indexÃ©'
        : echoues.length + ' fichiers nâ€™ont pas pu Ãªtre indexÃ©s')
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
    const accord = await boiteModale({ titre: 'Envoyer ce message ?', message: contenu.slice(0, 160) + (contenu.length > 160 ? 'â€¦' : ''), labelOk: 'Envoyer', labelAnnuler: 'Modifier' });
    if (!accord) return deverrouiller();
    if (texte == null) contenu = saisieEl.value.trim(); /* re-lecture (bug 12) */
    if (!contenu && indexables.length === 0) return deverrouiller();
  }
  /* v9.5 : seuls les fichiers INDEXÃ‰S partent (file_id + nom) â€” le contenu
     ne transite plus par le texte du message. Filtre strict conservÃ©. */
  const attaches = attachmentsEnvoyes();
  if (!contenu && attaches.length === 0) {
    if (fichiersJoints.length) {
      boiteModale({ titre: 'Aucun fichier exploitable',
        message: 'Aucun des fichiers joints nâ€™a pu Ãªtre indexÃ© â€” retirez-les ou joignez un autre fichier.',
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
     mÃ©tadonnÃ©es d'affichage) â€” Â« RÃ©gÃ©nÃ©rer Â» les renvoie Ã  l'identique,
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
  /* v1.2 (anti-bÃ¢clage) : budget d'enchaÃ®nement neuf pour chaque demande â€”
     sans cette remise Ã  zÃ©ro, une conversation dÃ©jÃ  Ã  6 commandes ne
     pourrait plus jamais enchaÃ®ner. v20261007 : les 6 champs (et non 4). */
  reinitialiserChaine(convo);
  nouveauTour();
  try {
    await genererReponse(convo);
  } finally {
    /* La pastille ne vaut que pour CE message : relÃ¢chÃ©e aprÃ¨s l'envoi. */
    if (skillForce) {
      skillForce = null;
      majChipSkill();
    }
  }
}
