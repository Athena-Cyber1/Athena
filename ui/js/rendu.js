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

function afficherJournal() {
  msgsEl.replaceChildren();
  const vue = document.createElement('section');
  vue.className = 'workspace-view journal-view';
  const h = document.createElement('h2');
  h.textContent = 'Journal et requêtes';
  const intro = document.createElement('p');
  intro.textContent = 'Tout ce qui a été envoyé : commandes et écritures de l’agent local, et requêtes de vos discussions.';
  const barre = document.createElement('div');
  barre.className = 'journal-barre';
  const retour = document.createElement('button');
  retour.type = 'button';
  retour.className = 'journal-btn';
  retour.textContent = '← Retour à la discussion';
  retour.addEventListener('click', () => ouvrirConversation(idConversation));
  const rafraichir = document.createElement('button');
  rafraichir.type = 'button';
  rafraichir.className = 'journal-btn';
  rafraichir.textContent = '↻ Actualiser';
  rafraichir.addEventListener('click', () => afficherJournal());
  barre.append(retour, rafraichir);
  vue.append(h, intro, barre);
  /* — Agent local : exécutions + écritures — */
  const hAgent = document.createElement('h3');
  hAgent.textContent = 'Agent local (exécutions et fichiers)';
  vue.appendChild(hAgent);
  const zoneAgent = document.createElement('div');
  zoneAgent.textContent = 'Chargement…';
  vue.appendChild(zoneAgent);
  chargerJournalAgent().then((entrees) => {
    zoneAgent.replaceChildren();
    if (!entrees.length) {
      zoneAgent.textContent = 'Aucune entrée — aucune commande ni écriture enregistrée pour le moment.';
      return;
    }
    const lignes = [...entrees].reverse().map((e) => {
      if (e && e.ecriture) {
        return [heureCourte(e.ts), 'écriture', String(e.ecriture).slice(-80), 'oui', tailleFichier(e.octets || 0) + (e.ecrase ? ' (remplacé)' : '')];
      }
      return [heureCourte(e.ts), 'commande', String((e && e.commande) || '').slice(0, 80), (e && e.ok) ? 'oui' : 'non (code ' + ((e && e.code) ?? '?') + ')', ((e && e.duree_ms) ?? '?') + ' ms'];
    });
    zoneAgent.appendChild(tableauSimple(['Heure', 'Type', 'Détail', 'Réussi', 'Mesure'], lignes));
  }).catch(() => {
    zoneAgent.textContent = 'Agent local injoignable (127.0.0.1:3020) — démarrez node mini-services/local-agent/index.js pour voir son journal.';
  });
  /* — Requêtes des discussions — */
  const hReq = document.createElement('h3');
  hReq.textContent = 'Requêtes envoyées (discussions)';
  vue.appendChild(hReq);
  let totalMessages = 0;
  let totalPieces = 0;
  const lignes = conversations.map((c) => {
    const msgs = Array.isArray(c.messages) ? c.messages : [];
    const questions = msgs.filter((m) => m && m.role === 'user').length;
    const pieces = msgs.reduce((n, m) => n + (Array.isArray(m.attachments) ? m.attachments.length : 0), 0);
    totalMessages += msgs.length;
    totalPieces += pieces;
    return [c.titre || 'Sans titre', String(questions), String(pieces), heureCourte(c.maj)];
  });
  const resume = document.createElement('p');
  resume.textContent = conversations.length + ' discussion(s), ' + totalMessages + ' message(s), ' + totalPieces + ' pièce(s) jointe(s).';
  vue.append(resume, tableauSimple(['Discussion', 'Questions', 'Pièces jointes', 'Dernière activité'], lignes));
  msgsEl.appendChild(vue);
}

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

function afficherProjets() {
  /* Vue de gestion complète : les épinglées d'abord (Ouvrir / Désépingler),
     puis les autres conversations (Ouvrir / Épingler) — on peut ré-épingler
     sans retourner à la liste de la barre latérale (backlog Task 14). */
  const epinglees = trierPourAffichage().filter((c) => c.epingle);
  const autres = trierPourAffichage().filter((c) => !c.epingle);
  const contenu = document.createElement('div');
  contenu.className = 'projets-liste';
  function ligneProjet(c, actionEpingler) {
    const ligne = document.createElement('div');
    ligne.className = 'ligne-projet';
    const copie = document.createElement('div');
    copie.className = 'ligne-projet-copie';
    const titre = document.createElement('span');
    titre.className = 'ligne-projet-titre';
    titre.textContent = c.titre;
    const meta = document.createElement('small');
    const nbMessages = c.messages.length;
    meta.textContent = (nbMessages ? nbMessages + ' message' + (nbMessages > 1 ? 's' : '') : 'vide') + ' · ' + dateLisible(c.maj);
    copie.append(titre, meta);
    const actions = document.createElement('div');
    actions.className = 'ligne-projet-actions';
    const ouvrir = document.createElement('button');
    ouvrir.type = 'button';
    ouvrir.className = 'projet-action';
    ouvrir.textContent = 'Ouvrir';
    ouvrir.addEventListener('click', () => ouvrirConversation(c.id));
    const bascule = document.createElement('button');
    bascule.type = 'button';
    bascule.className = 'projet-action';
    bascule.textContent = actionEpingler ? 'Épingler' : 'Désépingler';
    bascule.addEventListener('click', () => { basculerEpingle(c.id); afficherProjets(); });
    actions.append(ouvrir, bascule);
    ligne.append(copie, actions);
    return ligne;
  }
  if (epinglees.length === 0) {
    const vide = document.createElement('p');
    vide.className = 'projets-vide';
    vide.textContent = 'Aucun projet pour l’instant. Épinglez une conversation ci-dessous (ou ↑ dans la barre latérale).';
    contenu.appendChild(vide);
  } else {
    epinglees.forEach((c) => contenu.appendChild(ligneProjet(c, false)));
  }
  if (autres.length > 0) {
    const separateur = document.createElement('div');
    separateur.className = 'ligne-projet-separateur';
    separateur.textContent = 'Autres conversations';
    contenu.appendChild(separateur);
    autres.forEach((c) => contenu.appendChild(ligneProjet(c, true)));
  }
  afficherVue('Projets', 'Vos espaces de travail : les conversations épinglées de la barre latérale, et les autres à portée de clic.', contenu);
}

function afficherParametres(ongletActif = 'Apparence') {
  /* v20261007 (dy) : les paramètres deviennent un HUD SUPERPOSÉ.
     Avant, `afficherParametres()` faisait `msgsEl.replaceChildren()` : les
     réglages REMPLAÇAÎENT la conversation. Régler la densité ou lire une clé
     faisait perdre sa place dans le fil, et il fallait tout fermer pour
     retrouver où on en était — pour un panneau qu'on ouvre et referme en trois
     secondes. Le fil reste donc derrière, intact.
     Monté dans `.chat-shell`, au niveau du corps : un position:fixed enchâssé
     dans l'en-tête serait prisonnier d'un ancêtre transformé. */
  fermerHud();
  const voile = document.createElement('div');
  voile.className = 'hud-voile';
  voile.setAttribute('role', 'presentation');
  const vue = document.createElement('section');
  vue.className = 'workspace-view settings-view hud-parametres';
  vue.setAttribute('role', 'dialog');
  vue.setAttribute('aria-modal', 'true');
  vue.setAttribute('aria-label', 'Paramètres');
  const entete = document.createElement('div');
  entete.className = 'settings-head';
  const titre = document.createElement('h2');
  titre.textContent = 'Paramètres';
  const intro = document.createElement('p');
  intro.textContent = 'Ajustez l’espace de discussion à votre façon.';
  entete.append(titre, intro);
  const layout = document.createElement('div');
  layout.className = 'settings-layout';
  const tabs = document.createElement('nav');
  tabs.className = 'settings-tabs';
  tabs.setAttribute('aria-label', 'Catégories de paramètres');
  const contenu = document.createElement('div');
  contenu.className = 'settings-content';
  const categories = ['Apparence', 'Discussion', 'Confidentialité', 'Clés API', 'Raccourcis', 'Entraînement'];

  function afficherOnglet(nom) {
    arreterSondeEntrainement();
    contenu.replaceChildren();
    tabs.querySelectorAll('button').forEach((bouton) => bouton.classList.toggle('active', bouton.textContent === nom));
    const h = document.createElement('h3');
    h.textContent = nom;
    const description = document.createElement('p');
    contenu.append(h, description);
    if (nom === 'Apparence') {
      description.textContent = 'Réglez la densité et les mouvements de l’interface.';
      contenu.append(
        creerChoixTheme(),
        creerInterrupteur('animationsReduites', 'Réduire les animations', 'Désactive les mouvements décoratifs.'),
        creerInterrupteur('densiteCompacte', 'Affichage compact', 'Réduit l’espace vertical autour des messages.'),
      );
    } else if (nom === 'Clés API') {
      /* v20261007 (dy) : ajout de clés API. Il n'existait AUCUN réglage de clé :
         la seule façon d'en ajouter était d'éditer le fichier à la main, ce
         qui interdisait tout usage autre que celui de qui a écrit le code.
         Les secrets sont dans `keys.js`, jamais dans `preferences` : ce dernier
         est exporté et affiché tel quel dans les réglages, y做不到 un secret.
         D'où le magasin séparé `cles-api`, en localStorage comme le reste.
         On ne montre JAMAIS la clé en clair : champ mot de passe, et seule la
         fin est lisible pour qu'on puisse distinguer deux saisies. */
      description.textContent = 'Une clé par fournisseur. Elles restent sur cet appareil et ne sont jamais renvoyées ailleurs que vers le fournisseur concerné.';
      const magasin = chargerClesApi();
      const lister = () => {
        const cles = chargerClesApi();
        if (!cles.length) return 'Aucune clé enregistrée.';
        return cles.map((c) => '• ' + c.nom + ' — ' + c.cle.slice(-4).padStart(4, '·')).join('\n');
      };
      const apercu = document.createElement('pre');
      apercu.className = 'cles-apercu';
      apercu.textContent = lister();
      const nomChamp = document.createElement('input');
      nomChamp.type = 'text';
      nomChamp.className = 'setting-champ';
      nomChamp.placeholder = 'Nom (OpenRouter, Ollama, NVIDIA…)';
      nomChamp.setAttribute('aria-label', 'Nom du fournisseur');
      const cleChamp = document.createElement('input');
      /* type=password : une clé affichée en clair dans un panneau que l'on
         ouvre devant quelqu'un est une fuite. */
      cleChamp.type = 'password';
      cleChamp.className = 'setting-champ';
      cleChamp.placeholder = 'sk-…';
      cleChamp.autocomplete = 'off';
      cleChamp.setAttribute('aria-label', 'Clé API');
      cleChamp.spellcheck = false;
      const ajouter = document.createElement('button');
      ajouter.type = 'button';
      ajouter.className = 'settings-tab';
      ajouter.textContent = 'Ajouter cette clé';
      const message = document.createElement('p');
      message.className = 'cles-message';
      ajouter.addEventListener('click', () => {
        const nom = nomChamp.value.trim();
        const valeur = cleChamp.value.trim();
        if (!valeur) { message.textContent = 'La clé est vide.'; return; }
        const cles = chargerClesApi();
        const deja = cles.findIndex((c) => (c.nom || '').toLowerCase() === nom.toLowerCase());
        if (deja >= 0) cles[deja] = { nom: nom || 'sans nom', cle: valeur };
        else cles.push({ nom: nom || 'sans nom', cle: valeur });
        enregistrerClesApi(cles);
        apercu.textContent = lister();
        nomChamp.value = '';
        cleChamp.value = '';
        message.textContent = deja >= 0 ? 'Clé mise à jour.' : 'Clé enregistrée.';
      });
      contenu.append(
        creerLigneOption('Fournisseur', 'Le nom sert seulement d\'étiquette.', nomChamp),
        creerLigneOption('Clé API', 'Champ masqué : seule la fin est affichée dans la liste.', cleChamp),
      );
      const actions = document.createElement('div');
      actions.className = 'cles-actions';
      actions.append(ajouter);
      contenu.append(actions, apercu, message);
      if (magasin.length) {
        const toutEffacer = document.createElement('button');
        toutEffacer.type = 'button';
        toutEffacer.className = 'settings-tab';
        toutEffacer.textContent = 'Effacer toutes les clés';
        toutEffacer.addEventListener('click', () => {
          enregistrerClesApi([]);
          apercu.textContent = lister();
          message.textContent = 'Toutes les clés ont été effacées.';
        });
        contenu.append(toutEffacer);
      }
    } else if (nom === 'Discussion') {
      description.textContent = 'Choisissez le comportement de vos échanges.';
      contenu.append(
        creerInterrupteur('defilementAuto', 'Défilement automatique', 'Suit les nouveaux messages en bas de la discussion.'),
        creerInterrupteur('confirmationEnvoi', 'Confirmer avant l’envoi', 'Demande une confirmation avant chaque message.'),
        creerInterrupteur('outilsWeb', 'Outils web', 'Recherche internet, curl et lecture de pages quand la question le demande.'),
        /* v20261007 (ex) : l'interrupteur « Raisonnement visible » a ete retire
           avec le panneau. Il ne pilotait plus rien — le panneau n'etait deja
           plus cree, et la case restait cochee sans effet. */        creerInterrupteur('executionAuto', 'Exécution automatique des commandes', 'Les blocs athena-exec partent seuls sur l’agent local (127.0.0.1:3020) — sans modale « Exécuter sur ce PC ? ». Décocher pour reprendre la confirmation manuelle.'),
        creerLigneChamp('dossierTravail', 'Dossier de travail (fichiers créés)', 'Dossier du PC où le modèle enregistre les fichiers (chemins relatifs). Vide = dossier de l’agent. Ex. C:\\Users\\moi\\Documents\\Athena',
          'C:\\Users\\moi\\Documents\\Athena'),
        creerLigneNombre('contexteLocal', 'Contexte des modèles locaux (tokens)', 'num_ctx RÉEL de votre modèle local (Ollama stock = 4096 ; 16384 si configuré). Sert la jauge et la compression auto.'),
      );
    } else if (nom === 'Confidentialité') {
      description.textContent = 'Les données de cette démo restent sur cet appareil.';
      const bouton = document.createElement('button');
      bouton.type = 'button';
      bouton.className = 'settings-tab';
      bouton.style.marginTop = '18px';
      bouton.textContent = 'Effacer l’historique de cette session';
      bouton.addEventListener('click', () => {
        const c = conversationOuverte();
        c.messages = [];
        c.maj = Date.now();
        sauverConversations();
        ouvrirConversation(c.id);
      });
      const exporterCourante = document.createElement('button');
      exporterCourante.type = 'button';
      exporterCourante.className = 'settings-tab';
      exporterCourante.style.marginTop = '8px';
      exporterCourante.textContent = 'Exporter la conversation courante (.md)';
      exporterCourante.addEventListener('click', () => exporterConversation(idConversation));
      const exporterTout = document.createElement('button');
      exporterTout.type = 'button';
      exporterTout.className = 'settings-tab';
      exporterTout.style.marginTop = '8px';
      exporterTout.textContent = 'Exporter toutes les conversations (.md)';
      exporterTout.addEventListener('click', exporterToutesConversations);
      const importerFichiers = document.createElement('button');
      importerFichiers.type = 'button';
      importerFichiers.className = 'settings-tab';
      importerFichiers.style.marginTop = '8px';
      importerFichiers.textContent = 'Importer des conversations (.md)';
      importerFichiers.addEventListener('click', () => entreeImportFichiers.click());
      contenu.append(bouton, exporterCourante, exporterTout, importerFichiers);
    } else if (nom === 'Entraînement') {
      description.textContent = 'Vos échanges et vos corrections servent à ré-entraîner l’IA. Tout reste sur cet appareil.';
      const info = document.createElement('p');
      info.id = 'entrainement-info';
      info.textContent = 'Chargement…';
      const progres = document.createElement('p');
      progres.id = 'entrainement-progres';
      progres.style.marginTop = '6px';
      const lancer = document.createElement('button');
      lancer.type = 'button';
      lancer.id = 'entrainement-lancer';
      lancer.className = 'settings-tab';
      lancer.style.marginTop = '14px';
      lancer.textContent = 'Entraîner avec mes conversations';
      lancer.addEventListener('click', lancerEntrainement);
      const etiquetteWeb = document.createElement('p');
      etiquetteWeb.style.marginTop = '16px';
      etiquetteWeb.style.maxWidth = '420px';
      etiquetteWeb.textContent = 'Entraînement depuis le web : donnez des sujets, l’IA cherche des informations et s’entraîne dessus.';
      const sujetsWeb = document.createElement('input');
      sujetsWeb.id = 'entrainement-sujets';
      sujetsWeb.type = 'text';
      sujetsWeb.placeholder = 'Sujets séparés par « ; » (ex. : LoRA ; Qwen2.5)';
      const boutonWeb = document.createElement('button');
      boutonWeb.type = 'button';
      boutonWeb.id = 'entrainement-web';
      boutonWeb.className = 'settings-tab';
      boutonWeb.style.marginTop = '8px';
      boutonWeb.textContent = 'Chercher sur le web et entraîner';
      boutonWeb.addEventListener('click', lancerEntrainementWeb);
      const voir = document.createElement('button');
      voir.type = 'button';
      voir.id = 'entrainement-voir';
      voir.className = 'settings-tab';
      voir.style.marginTop = '14px';
      voir.textContent = 'Voir / corriger les exemples capturés';
      voir.addEventListener('click', () => {
        const cible = document.getElementById('entrainement-exemples');
        cible.hidden = !cible.hidden;
        voir.textContent = cible.hidden ? 'Voir / corriger les exemples capturés' : 'Masquer les exemples';
        rafraichirEntrainement();
      });
      const exemplesBox = document.createElement('div');
      exemplesBox.id = 'entrainement-exemples';
      exemplesBox.hidden = true;
      const vider = document.createElement('button');
      vider.type = 'button';
      vider.className = 'settings-tab';
      vider.style.marginTop = '12px';
      vider.textContent = 'Vider les conversations enregistrées';
      vider.addEventListener('click', async () => {
        /* v9.4 : modale de confirmation au lieu de window.confirm */
        if (await boiteModale({ titre: 'Effacer les conversations enregistrées ?', message: 'Toutes les conversations enregistrées pour l’entraînement seront supprimées.', labelOk: 'Effacer', labelAnnuler: 'Annuler', danger: true })) {
          /* v20260922j (bug 9) : vérif r.ok — l'échec n'est plus silencieux */
          /* v20260922k : le serveur exige désormais une confirmation
             explicite ({confirm:true}) — plus aucun wipe accidentel. */
          fetch('/api/entrainer', {
            method: 'DELETE',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ confirm: true }),
            signal: delaiFetch(10000),
          })
            .then((r) => { if (!r.ok) throw new Error('échec ' + r.status); return r.json(); })
            .then(() => rafraichirEntrainement())
            .catch(() => {
              const p = document.getElementById('entrainement-progres');
              if (p) p.textContent = 'Échec de la suppression — réessayez dans un instant.';
            });
        }
      });
      contenu.append(info, progres, lancer, etiquetteWeb, sujetsWeb, boutonWeb, voir, exemplesBox, vider);
      rafraichirEntrainement();
      if (!minuteurEntrainement) minuteurEntrainement = setInterval(rafraichirEntrainement, 3000);
    } else {
      description.textContent = 'Raccourcis disponibles dans la zone de message.';
      const liste = document.createElement('div');
      liste.className = 'shortcut-list';
      [['Envoyer un message', 'Entrée'], ['Arrêter la génération', '■'], ['Joindre un fichier', 'Alt + A'], ['Nouvelle discussion', 'Alt + N'], ['Régénérer la dernière réponse', 'Alt + R'], ['Historique de saisie', '↑ / ↓'], ['Barre latérale', 'Ctrl + B'], ['Exporter la conversation', 'Alt + E']].forEach(([action, touche]) => {
        const ligne = document.createElement('div');
        ligne.className = 'shortcut-row';
        const libelle = document.createElement('span');
        libelle.textContent = action;
        const raccourci = document.createElement('kbd');
        raccourci.textContent = touche;
        ligne.append(libelle, raccourci);
        liste.appendChild(ligne);
      });
      contenu.appendChild(liste);
    }
  }
  categories.forEach((nom) => {
    const bouton = document.createElement('button');
    bouton.type = 'button';
    bouton.className = 'settings-tab';
    bouton.textContent = nom;
    bouton.addEventListener('click', () => afficherOnglet(nom));
    tabs.appendChild(bouton);
  });
  layout.append(tabs, contenu);
  vue.append(entete, layout);
  /* v20261007 (dy) : fermeture par la croix, le voile, ou Échap. */
  const fermer = () => { vue.remove(); voile.remove(); document.removeEventListener('keydown', surTouche); };
  const surTouche = (e) => { if (e.key === 'Escape') { e.stopPropagation(); fermer(); } };
  const croix = document.createElement('button');
  croix.type = 'button';
  croix.className = 'hud-croix';
  croix.setAttribute('aria-label', 'Fermer les paramètres');
  croix.appendChild(icoSvg('x'));
  croix.addEventListener('click', fermer);
  entete.appendChild(croix);
  voile.addEventListener('click', fermer);
  document.addEventListener('keydown', surTouche);
  const coquille = document.querySelector('.chat-shell');
  if (coquille) { coquille.append(voile, vue); } else { document.body.append(voile, vue); }
  afficherOnglet(ongletActif);
}

function afficherCompte() {
  const details = document.createElement('div');
  details.className = 'setting-row';
  const copy = document.createElement('span');
  copy.className = 'setting-copy';
  htmlInterne(copy, '<span>Neyzoxx</span><small>Plan gratuit · compte local</small>');
  const action = document.createElement('button');
  action.type = 'button';
  action.className = 'settings-tab';
  action.textContent = 'Voir les préférences';
  action.addEventListener('click', () => afficherParametres());
  details.append(copy, action);
  afficherVue('Compte', 'Gérez vos informations et les préférences associées à cette session.', details);
}
