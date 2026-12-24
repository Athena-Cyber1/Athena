async function chargerJournalAgent() {
  const r = await fetch(URL_JOURNAL_AGENT, { signal: delaiFetch(8000) });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  const d = await r.json();
  return Array.isArray(d.entrees) ? d.entrees : [];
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
function chargerStockage(nom, defaut) {
  try {
    const v = JSON.parse(localStorage.getItem(nom) || 'null');
    return v ?? defaut;
  } catch { return defaut; }
}
function creerConversation() {
  return { id: 'c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
           titre: 'Nouvelle discussion', messages: [], maj: Date.now() };
}
function conversationOuverte() {
  return conversations.find((c) => c.id === idConversation) || conversations[0];
}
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
  const ecrire = (convos) => {
    localStorage.setItem(CLE_COURANTE, JSON.stringify(idConversation));
    localStorage.setItem(CLE_CONVOS, JSON.stringify(convos));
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
function ouvrirConversation(id) {
  idConversation = id;
  /* v20261001 : l'interpréteur HUD et le panneau fichiers dépendent de LA
     conversation affichée — toute création/changement de conversation les
     ferme (sinon le HUD persiste avec le code de l'ancienne discussion). */
  fermerInterpreteur();
  fermerHudFichier();
  basculerPanneauFichiers(false);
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
    else c.messages.forEach((m) => {
      /* v1.2 : les messages _exec (journal technique des commandes, pour le
         modèle uniquement) ne REJOUENT pas en bulles visibles — avant, à
         chaque réouverture on voyait des bulles « Vous : Commande(s)
         exécutée(s)… === RÉSULTAT DE TA DERNIÈRE COMMANDE === », comme si le
         modèle recréait des messages. C'est le défaut exact « il recrée un
         message au lieu de continuer ». */
      if (m && m._exec) return;
      /* v7.2.2 : UN message corrompu (ancien format, champ inattendu) ne doit
         JAMAIS tuer tout le rejeu ni la sidebar - on rend un placeholder et on
         continue (avant : exception -> module mort au chargement). */
      try {
        bulle(m.role === 'user' ? 'user' : 'assistant', m.content, m.outil, { verification: m.verification, rag: m.rag, raisonnement: m.raisonnement, attachments: m.attachments || null, traces: m.traces || null });
      } catch (e) {
        if (console && console.warn) console.warn('rejeu : message non rendu', e);
        bulle('assistant', '(message non affiché - erreur de rejeu)');
      }
    });
    rendreConversations();
    sauverConversations();
  } finally {
    setTimeout(() => { renduVueEnCours = false; }, 0);
  }
  saisieEl.focus();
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
