/* Athéna — docs/chat-streaming.js (extrait de docs/chat-demo.js) */
/* ---------- v7.1 : panneau « raisonnement en direct » (canal de progression) ----------
   Rendu type « interfaces d'IA classiques » : en direct le panneau est
   déplié (spinner + dernière étape), puis il SE REPLIE à la réponse avec
   « Raisonnement · N étapes · Xs » — un clic pour revoir le détail.
   Les étapes sont une frise (point + trait) plutôt qu'une liste à puces. */
/* ---------- v20260926g (Claude) : RAISONNEMENT AGRÉGÉ ----------
   Les chunks du stream ne sont jamais des étapes : le panneau est UN SEUL
   composant conversationnel (en-tête compact + texte continu + statut).
   agregerRaisonnement() regroupe un tableau brut [{etape, message}] en
   { texte, transitions } — utilisé au rendu, à l'export et au rejeu, pour
   les sauvegardes neuves comme pour les anciennes (tranches historiques). */
function agregerRaisonnement(etapes) {
  const morceaux = [];
  const transitions = [];
  for (const et of etapes || []) {
    const etape = et && et.etape;
    const msg = String((et && et.message) || '').trim();
    if (!msg) continue;
    /* Masquage technique : jamais de noms de provider dans l'UI. */
    if (/^Appel · /.test(msg)) { transitions.push('Appel au modèle…'); continue; }
    if (/^Réponse générée via /.test(msg)) continue;
    if (etape === 'texte') { morceaux.push(msg); continue; }
    /* v20260926g-revue (kimi) : les imports et les longs messages sont du
       TEXTE, pas des transitions — sinon le raisonnement historique est
       perdu à l'affichage. */
    if (etape === 'import' || msg.length > 140) { morceaux.push(msg); continue; }
    if (etape === 'reasoning') { morceaux.push(msg.replace(/^…/, '')); continue; }
    if (etape === 'generation') {
      if (msg === 'Rédaction de la réponse…') { transitions.push(msg); continue; }
      morceaux.push(msg.replace(/^…/, ''));
      continue;
    }
    if (msg.length <= 140) transitions.push(msg);
  }
  /* v20260926g-revue : '\n' entre morceaux (les tranches historiques
     s'affichaient en lignes séparées) ; les blocs multi-\n sont réduits. */
  const texte = morceaux.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  return { texte, transitions };
}
/* v20260926g : construireListeEtapes/estEtapeDoute supprimées — la frise
   d'événements (console de logs) est remplacée par le composant agrégé. */
function detailsRaisonnementDepuisEtapes(etapes) {
  const agg = agregerRaisonnement(etapes);
  if (!agg.texte && !agg.transitions.length) return null;
  const det = document.createElement('details');
  det.className = 'activite-live sh-reasoning';
  const sum = document.createElement('summary');
  sum.className = 'activite-tete ui-tl';
  const doneIco = document.createElement('span');
  doneIco.className = 'ui-tl__done-ico';
  doneIco.appendChild(icoSvg('brain'));
  const titre = document.createElement('span');
  titre.className = 'activite-titre';
  titre.textContent = 'Réflexion';
  const chev = document.createElement('span');
  chev.className = 'sh-reasoning-chev';
  chev.appendChild(icoSvg('chevron'));
  sum.append(doneIco, titre, chev);
  det.appendChild(sum);
  const corps = document.createElement('div');
  corps.className = 'activite-corps';
  if (agg.texte) {
    const pre = document.createElement('pre');
    pre.className = 'pensee-vive';
    pre.textContent = agg.texte;
    corps.appendChild(pre);
  }
  det.appendChild(corps);
  return det;
}
/* v20261007 (ev) : le panneau de raisonnement est le DERNIER nœud de son
   conteneur, dans le DOM lui-même — plus aucune règle `order` en CSS.
   `order` réordonne l'AFFICHAGE sans toucher au DOM : la copie et la lecture
   d'écran, elles, suivaient encore l'ordre ancien (raisonnement en tête). Et
   les sélecteurs de l'ancien bloc (`.bubble.md > …`) ne correspondaient à rien
   : la bulle porte `bubble`, son contenu `md`, et les actions vivent dans `.md`.
   `appendChild` d'un enfant DÉJÀ attaché le déplace — d'où l'idiome. */
/* v20261007 (ex) : raisonnementEnFin() n a plus d appelant — le panneau n est plus cree. */
function creerPanneauRaisonnement(conteneur, gardeVue = null) {
  /* Ligne minimaliste « Réflexion  20 s » (style screen) :
     - zéro boîte lourde : une simple ligne discrète cliquable pour lire la pensée ;
     - le chrono tourne UNIQUEMENT pendant la phase de réflexion et s’arrête
       INSTANTANÉMENT dès que le modèle commence à écrire la réponse ou un outil. */
  const etapes = [];
  const t0 = performance.now();
  let tReflDebut = null;
  let dureeReflSec = 0;
  let enReflexion = false;
  let reflexionClose = false;
  let termine = false;
  let aPensee = false;
  let chrono = null;

  const details = document.createElement('details');
  details.className = 'activite-live sh-reasoning';
  details.open = false;
  details.hidden = true;

  const summary = document.createElement('summary');
  summary.className = 'activite-tete ui-tl';

  const spin = document.createElement('span');
  spin.className = 'ui-tl__spin';
  spin.setAttribute('aria-hidden', 'true');
  for (let rI = 0; rI < 8; rI++) {
    const ray = document.createElement('span');
    ray.className = 'ui-tl__ray';
    spin.appendChild(ray);
  }

  const doneIco = document.createElement('span');
  doneIco.className = 'ui-tl__done-ico';
  doneIco.appendChild(icoSvg('brain'));

  const titre = document.createElement('span');
  titre.className = 'activite-titre';
  titre.textContent = 'Réflexion';

  const temps = document.createElement('span');
  temps.className = 'activite-temps';
  temps.textContent = '';

  const chevRefl = document.createElement('span');
  chevRefl.className = 'sh-reasoning-chev';
  chevRefl.appendChild(icoSvg('chevron'));

  summary.append(spin, doneIco, titre, temps, chevRefl);

  const corps = document.createElement('div');
  corps.className = 'activite-corps';

  const liste = document.createElement('ul');
  liste.className = 'activite-etapes';
  liste.hidden = true;
  corps.appendChild(liste);

  details.append(summary, corps);
  if (conteneur && typeof conteneur.appendChild === 'function') {
    conteneur.appendChild(details);
  }

  const formatSec = (sec) => {
    const s = Math.max(0, Math.round(sec));
    if (s < 1) return '';
    return s < 60 ? s + ' s' : Math.floor(s / 60) + ' m ' + (s % 60) + ' s';
  };
  const arreterChrono = () => {
    if (chrono) { clearInterval(chrono); chrono = null; }
  };
  const demarrerChrono = () => {
    if (chrono || typeof setInterval !== 'function') return;
    chrono = setInterval(() => {
      if (termine || !enReflexion) { arreterChrono(); return; }
      const base = tReflDebut != null ? tReflDebut : t0;
      const s = Math.round((performance.now() - base) / 1000);
      if (s >= 1) temps.textContent = formatSec(s);
    }, 500);
  };

  function animerTitre(txt) {
    if (titre.textContent === txt) return;
    titre.textContent = txt;
    titre.classList.remove('ui-tl__phase-in');
    void titre.offsetWidth;
    titre.classList.add('ui-tl__phase-in');
  }

  function marquerReflexion() {
    if (termine || reflexionClose) return;
    aPensee = true;
    details.hidden = false;
    if (!enReflexion) {
      enReflexion = true;
      tReflDebut = performance.now();
      animerTitre('Réflexion');
      details.classList.add('en-cours');
      details.open = true;
      if (typeof window !== 'undefined' && window.AthenaStore && typeof window.AthenaStore.setPhase === 'function') {
        window.AthenaStore.setPhase('reasoning');
      } else if (typeof document !== 'undefined' && document.body) {
        document.body.classList.add('athena-reflexion-en-cours');
        if (typeof window !== 'undefined' && window.AthenaWorking && typeof window.AthenaWorking.syncFromBody === 'function') {
          window.AthenaWorking.syncFromBody();
        }
      }
      demarrerChrono();
    }
  }

  function terminerReflexion() {
    enReflexion = false;
    arreterChrono();
    details.classList.remove('en-cours');
    details.open = false;
    if (typeof window !== 'undefined' && window.AthenaStore && typeof window.AthenaStore.setPhase === 'function') {
      window.AthenaStore.setPhase((occupe || generationsEnCours > 0 || verrouChaine) ? 'streaming' : 'idle');
    } else if (typeof document !== 'undefined' && document.body) {
      document.body.classList.remove('athena-reflexion-en-cours');
      if (typeof window !== 'undefined' && window.AthenaWorking && typeof window.AthenaWorking.syncFromBody === 'function') {
        window.AthenaWorking.syncFromBody();
      }
    }
    if (reflexionClose) return;
    reflexionClose = true;
    if (aPensee) {
      details.hidden = false;
      const base = tReflDebut != null ? tReflDebut : t0;
      dureeReflSec = Math.max(0, Math.round((performance.now() - base) / 1000));
      animerTitre(dureeReflSec >= 1 ? 'Réfléchi pendant' : 'Réfléchi');
      temps.textContent = formatSec(dureeReflSec);
    }
  }

  function definirActivite(texte, enregistrer = false) {
    if (!texte || termine) return;
    if (gardeVue && !gardeVue()) return;
    const msg = String(texte).trim();
    if (!msg) return;
    if (enReflexion) terminerReflexion();
    if (!aPensee) {
      titre.textContent = msg;
    }
    if (enregistrer) {
      const dernier = etapes[etapes.length - 1];
      if (!dernier || dernier.message !== msg) {
        etapes.push({ etape: 'action', message: msg });
        if (etapes.length > 24) etapes.splice(1, etapes.length - 24);
        const li = document.createElement('li');
        li.className = 'activite-etape';
        const spMsg = document.createElement('span');
        spMsg.textContent = msg;
        const spTs = document.createElement('span');
        spTs.className = 'activite-etape-ts';
        spTs.textContent = formatSec((performance.now() - t0) / 1000);
        li.append(spMsg, spTs);
        liste.appendChild(li);
      }
    }
  }

  function ajouter(ev) {
    if (!ev || !ev.etape) return;
    if (ev.etape === 'reasoning') { marquerReflexion(); return; }
    if (ev.etape === 'generation' || ev.etape === 'fin-raisonnement') { terminerReflexion(); return; }
    const msg = String(ev.message || ev.etape || '').trim();
    if (!msg) return;
    const dernier = etapes[etapes.length - 1];
    if (dernier && dernier.message === msg) return;
    etapes.push({ etape: ev.etape, message: msg });
    if (etapes.length > 24) etapes.splice(1, etapes.length - 24);
  }

  /* AffectUI Progress Tracker LIVE — toujours visible dans le fil dès que
     l’IA écrit un fichier, patche, lit, cherche ou exécute une commande. */
  const tracker = document.createElement('div');
  tracker.className = 'ui-progress ui-progress--live';
  tracker.hidden = true;
  const trHead = document.createElement('div');
  trHead.className = 'ui-progress__head';
  const trTitle = document.createElement('h3');
  trTitle.className = 'ui-progress__title';
  trTitle.textContent = 'Actions en cours';
  const trCount = document.createElement('span');
  trCount.className = 'ui-progress__count';
  trCount.textContent = '0/0';
  trHead.append(trTitle, trCount);
  const trBar = document.createElement('div');
  trBar.className = 'ui-progress__bar';
  trBar.setAttribute('role', 'progressbar');
  const trFill = document.createElement('div');
  trFill.className = 'ui-progress__fill';
  trFill.style.transform = 'scaleX(0)';
  trBar.appendChild(trFill);
  const trList = document.createElement('ul');
  trList.className = 'ui-progress__list';
  tracker.append(trHead, trBar, trList);
  if (conteneur && typeof conteneur.appendChild === 'function') {
    conteneur.appendChild(tracker);
  }

  const actionsMap = new Map();
  function majTrackerBar() {
    const total = actionsMap.size;
    if (!total) { tracker.hidden = true; return; }
    tracker.hidden = false;
    let doneN = 0;
    for (const it of actionsMap.values()) {
      if (it.state === 'done' || it.state === 'error') doneN++;
    }
    trCount.textContent = doneN + '/' + total;
    trFill.style.transform = 'scaleX(' + (doneN / total).toFixed(4) + ')';
    const finiTout = doneN === total;
    tracker.toggleAttribute('data-complete', finiTout);
    trTitle.textContent = finiTout ? 'Actions terminées' : 'Actions en cours';
  }

  function debutAction(id, verbe, cible, icone) {
    if (!id) return;
    if (gardeVue && !gardeVue()) return;
    if (enReflexion) terminerReflexion();
    let rec = actionsMap.get(id);
    if (!rec) {
      const li = document.createElement('li');
      li.className = 'ui-progress__item';
      li.dataset.state = 'running';
      const chk = document.createElement('span');
      chk.className = 'ui-progress__check';
      chk.appendChild(icoSvg('loader'));
      const lbl = document.createElement('span');
      lbl.className = 'ui-progress__label';
      const vSpan = document.createElement('span');
      vSpan.textContent = verbe;
      lbl.appendChild(vSpan);
      let tSpan = null;
      if (cible) {
        tSpan = document.createElement('span');
        tSpan.className = 'ui-progress__target';
        tSpan.textContent = cible;
        tSpan.title = cible;
        lbl.appendChild(tSpan);
      }
      const meta = document.createElement('span');
      meta.className = 'ui-progress__meta';
      if (icone) meta.appendChild(icoSvg(icone));
      li.append(chk, lbl, meta);
      trList.appendChild(li);
      rec = { li, chk, vSpan, tSpan, meta, state: 'running', tStart: performance.now() };
      actionsMap.set(id, rec);
    } else if (cible && rec.tSpan && rec.tSpan.textContent !== cible) {
      rec.tSpan.textContent = cible;
      rec.tSpan.title = cible;
    }
    majTrackerBar();
  }

  function finAction(id, ok = true) {
    const rec = actionsMap.get(id);
    if (!rec || rec.state !== 'running') return;
    rec.state = ok ? 'done' : 'error';
    rec.li.dataset.state = rec.state;
    rec.chk.replaceChildren(icoSvg(ok ? 'check' : 'x'));
    const sec = ((performance.now() - rec.tStart) / 1000);
    const dur = document.createElement('span');
    dur.textContent = sec < 1 ? Math.round(sec * 1000) + ' ms' : sec.toFixed(1) + ' s';
    rec.meta.prepend(dur);
    majTrackerBar();
  }

  function finaliser() {
    termine = true;
    terminerReflexion();
    arreterChrono();
    details.classList.remove('en-cours');
    for (const [id, rec] of actionsMap.entries()) {
      if (rec.state === 'running') finAction(id, true);
    }
    if (aPensee) {
      titre.textContent = dureeReflSec >= 1 ? 'Réfléchi pendant' : 'Réfléchi';
      temps.textContent = formatSec(dureeReflSec);
    }
    details.open = false;
  }

  function aContenu() {
    return aPensee;
  }

  function aActions() {
    return false;
  }

  return { el: details, trackerEl: tracker, corps, ajouter, definirActivite, debutAction, finAction, marquerReflexion, terminerReflexion, finaliser, aContenu, aActions, etapes };
}

/* v20260926b (direct) : compteur de diffusion (frappe + sorties live),
   observable en test via window.__athenaFlux. */
const fluxStats = { jetons: 0, sorties: 0 };
window.__athenaFlux = fluxStats;

/* Zone de diffusion EN DIRECT : la réponse s'écrit sous les yeux (texte brut
   + curseur), la réflexion aussi (texte vif dans le panneau). Sans jetons
   (chemin tamponné), reveler() rejoue le texte final en machine à écrire. */
function creerZoneDiffusion(conteneur, panneau, gardeVue = null) {
  const zone = document.createElement('div');
zone.className = 'diffusion';
  zone.hidden = true;
  let txtEl = document.createElement('div');
  txtEl.className = 'md diffusion-texte';   /* v20261007 (dp) : la queue est du markdown */
  /* v20261007 (et) : le curseur de frappe SUPPRIMÉ. C'était un caractère
     clignotant après le texte en cours de diffusion — sur fond blanc il
     clignotait une fois par demi-seconde devant chaque lecture, et une
     animation infinie n'est jamais décorative pour quelqu'un qui la voit depuis
     longtemps. Le fait que le texte arrive progressivement suffit à signaler
     que la génération est en cours, et l'état « En cours » est déjà porté par
     la carte d'action. */
  zone.appendChild(txtEl);
  conteneur.appendChild(zone);
  /* v1.2 (fluidité) : rendu markdown PROGRESSIF. Avant, la frappe diffusait
     le markdown BRUT (les ``` défilaient en texte), puis la bulle finale
     remplaçait tout d'un coup — le code « n'apparaissait pas fluidement ».
     Maintenant, dès qu'un bloc clôturé est complet, tout ce qui le précède
     est rendu en vrai markdown, et seule la queue continue en brut.
     SÉCURITÉ : les boutons du rendu intermédiaire (Exécuter, Enregistrer,
     Télécharger) sont DÉSACTIVÉS — un clic en cours de frappe exécuterait
     une commande ou un fichier TRONQUÉ. La bulle finale, elle, a les vrais
     boutons. */
  let renduJusqua = 0;
  /* v1.2 (esthétique) : vrai pendant que le curseur est DANS un bloc de code
     non clôturé. Dans ce cas la queue n'est JAMAIS affichée — sinon on voyait
     la commande s'écrire caractère par caractère en markdown brut (« je ne
     dois pas le voir écrire sa commande »). Le bloc apparaît d'un coup, rendu,
     à sa fermeture. */
  let blocOuvert = false;
  const afficherProgressif = () => {
    try {
      const lignes = reponse.split('\n');
      let dansBloc = false, pos = 0, finBloc = -1, debutBloc = -1, enteteBloc = '';
      let indexBloc = 0;
      const blocsVus = [];
      for (const l of lignes) {
        if (!dansBloc && /^\s*```/.test(l)) {
          const oi = l.indexOf('```');
          const fi = l.indexOf('```', oi + 3);
          const ent = l.slice(oi + 3, fi >= 0 ? fi : undefined).trim();
          indexBloc += 1;
          if (fi >= 0) {
            finBloc = pos + fi + 3;
            blocsVus.push({ id: 'b' + indexBloc, h: ent, fini: true });
          } else {
            dansBloc = true; debutBloc = pos; enteteBloc = ent;
            blocsVus.push({ id: 'b' + indexBloc, h: ent, fini: false });
          }
        } else if (dansBloc && l.indexOf('```') >= 0) {
          dansBloc = false;
          enteteBloc = '';
          finBloc = pos + l.indexOf('```') + 3;
          if (blocsVus.length) blocsVus[blocsVus.length - 1].fini = true;
        }
        pos += l.length + 1;
      }
      blocOuvert = dansBloc;
      try {
        if (typeof window !== 'undefined' && window.AthenaWorking && typeof window.AthenaWorking.setLabel === 'function') {
          const enEcritureFichier = Boolean(dansBloc && /^athena-(?:file|patch|edit)\b/i.test(enteteBloc || ''));
          window.AthenaWorking.setLabel(enEcritureFichier ? 'write' : 'working');
        }
      } catch (_) {}
      if (panneau && typeof panneau.debutAction === 'function') {
        const extraireCible = (h, pref) => {
          const r = h.replace(pref, '').trim();
          const m = /(?:chemin|fichier|path|file|motif)\s*=\s*(?:"([^"]+)"|'([^']+)'|(\S+))/i.exec(r);
          return (m && (m[1] || m[2] || m[3])) || r.replace(/^["']|["']$/g, '').slice(0, 80);
        };
        for (const b of blocsVus) {
          const h = b.h;
          let verbe = '', cible = '', icone = '';
          if (/^athena-file\b/i.test(h)) { verbe = 'Écrit'; cible = extraireCible(h, /^athena-file\s*/i); icone = 'fileCode'; }
          else if (/^athena-(?:patch|edit)\b/i.test(h)) { verbe = 'Modifie'; cible = extraireCible(h, /^athena-(?:patch|edit)\s*/i); icone = 'pencil'; }
          else if (/^athena-run\b/i.test(h)) { verbe = 'Exécute'; cible = extraireCible(h, /^athena-run\s*/i); icone = 'play'; }
          else if (/^athena-read\b/i.test(h)) { verbe = 'Lit'; cible = extraireCible(h, /^athena-read\s*/i); icone = 'file'; }
          else if (/^athena-list\b/i.test(h)) { verbe = 'Liste'; cible = extraireCible(h, /^athena-list\s*/i) || '.'; icone = 'folder'; }
          else if (/^athena-grep\b/i.test(h)) { verbe = 'Recherche'; cible = extraireCible(h, /^athena-grep\s*/i); icone = 'search'; }
          else if (/^athena-exec\b/i.test(h)) { verbe = 'Shell'; cible = extraireCible(h, /^athena-exec\s*/i); icone = 'terminal'; }
          else if (/^athena-browser\b/i.test(h)) { verbe = 'Navigateur'; cible = extraireCible(h, /^athena-browser\s*/i); icone = 'globe'; }
          if (verbe) {
            panneau.debutAction(b.id, verbe, cible, icone);
            if (b.fini) panneau.finAction(b.id, true);
          }
        }
      }
      const limite = dansBloc ? Math.max(0, debutBloc)
        : (finBloc < 0 ? 0 : Math.min(finBloc, reponse.length));
      if (limite > renduJusqua) {
        zone.replaceChildren();
        if (limite > 0) {
          zone.appendChild(markdownVersFragment(reponse.slice(0, limite)));
          /* Zéro flash "apparaît puis disparaît" : regroupe déjà les blocs d'outils pendant le streaming */
          regrouperOutilsDansConteneur(zone);
        }
        const queue = dansBloc ? '' : reponse.slice(limite);
        txtEl = document.createElement('div');
        txtEl.className = 'md diffusion-texte';
        if (queue) txtEl.appendChild(formater(completerMarkdownPartiel(queue)));
        zone.append(txtEl);
        zone.querySelectorAll('button').forEach((b) => { b.disabled = true; });
        afficheReponse = reponse;
        afficheQueue = queue;
        renduJusqua = limite;
      }
    } catch (e) {
      try { console.warn('diffusion progressive :', e && e.message ? e.message : e); } catch (eW) {}
    }
    return blocOuvert;
  };
  let penseeEl = null;
  if (panneau && (panneau.corps || panneau.el)) {
    penseeEl = document.createElement('pre');
    penseeEl.className = 'pensee-vive';
    penseeEl.hidden = true;
    (panneau.corps || panneau.el).appendChild(penseeEl);
  }
  let reponse = '';
  let pensee = '';
  let recu = false;
  /* v20261007 : drapeau d'arrêt de la machine à écrire (relé par le bouton ■
     via diffusionActive.arreter() — cf. le handler du bouton d'arrêt). */
  let arreteFrappe = false;
  /* v banc 20261006 (§8.2) : combien de blocs <thinking> complets déjà routés
     vers le panneau (compteur de blocs, pas de jetons). */
  let nbCoT = 0;
  let flushTimer = null;
  /* v20260926f (kimi, lags) : ce qui est DÉJÀ dans le DOM — on n'ajoute que
     le delta (appendData), jamais de réécriture complète du nœud qui grossit. */
  let afficheReponse = '';
  let affichePensee = '';
  /* v1.2 : contenu brut ACTUELLEMENT dans txtEl (la queue après le dernier
     rendu markdown). Séparé d'afficheReponse car, depuis le rendu progressif,
     txtEl ne contient plus toute la réponse mais seulement la queue. */
  let afficheQueue = '';
  const FENETRE_DIFFUSION = 12000;
  const FENETRE_PENSEE = 6000;
  /* Complétion non-destructive du Markdown en cours de streaming :
     - N'efface JAMAIS le texte déjà généré par le modèle ;
     - Masque uniquement un bloc outil interne `athena-*` encore ouvert ;
     - Referme temporairement **, `, ou un bloc de code standard ouvert sur
       la copie de prévisualisation pour un rendu propre sans saut ni brut. */
  function completerMarkdownPartiel(q) {
    let s = String(q || '');
    const fences = s.match(/```/g);
    if (fences && fences.length % 2 === 1) {
      const i = s.lastIndexOf('```');
      if (i >= 0) {
        const reste = s.slice(i);
        if (/^```athena-/i.test(reste)) {
          s = s.slice(0, i);
        } else {
          s = s + '\n```';
        }
      }
    }
    const nbBold = s.split('**').length - 1;
    if (nbBold % 2 === 1) s += '**';
    const sansFences = s.replace(/```[\s\S]*?```/g, '');
    const nbCode = sansFences.split('`').length - 1;
    if (nbCode % 2 === 1) s += '`';
    return s;
  }
  const flusher = () => {
    flushTimer = null;
    if (!gardeVue || gardeVue()) {
      const ouvert = afficherProgressif();
      const debutQueue = Math.max(renduJusqua, reponse.length - FENETRE_DIFFUSION);
      const queue = ouvert ? '' : reponse.slice(debutQueue);
      if (queue !== afficheQueue) {
        txtEl.replaceChildren();
        const affichable = completerMarkdownPartiel(queue);
        if (affichable) txtEl.appendChild(formater(affichable));
        afficheQueue = queue;
      }
      afficheReponse = reponse;
      if (penseeEl) {
        const cibleP = pensee.length > FENETRE_PENSEE ? pensee.slice(-FENETRE_PENSEE) : pensee;
        if (cibleP !== affichePensee) {
          if (cibleP.startsWith(affichePensee)) penseeEl.append(document.createTextNode(cibleP.slice(affichePensee.length)));
          else penseeEl.textContent = cibleP;
          affichePensee = cibleP;
          penseeEl.scrollTop = penseeEl.scrollHeight;
        }
      }
      defilerSiBas();
    }
  };
  /* v20260926h : flush coalescé sur rAF (une image = un rendu) au lieu
     d'un timer 80 ms — la frappe suit le rafraîchissement écran. */
  const planifierFlush = () => {
    if (flushTimer) return;
    if (typeof requestAnimationFrame === 'function') {
      flushTimer = requestAnimationFrame(() => { flushTimer = 0; flusher(); });
    } else {
      flushTimer = setTimeout(() => { flushTimer = 0; flusher(); }, 16);
    }
  };
  function ingerer(ev) {
    if (!ev || ev.type !== 'jeton' || typeof ev.texte !== 'string' || !ev.texte) return;
    recu = true;
    fluxStats.jetons += 1;
    if (ev.canal === 'raisonnement') {
      pensee += ev.texte;
      if (panneau && typeof panneau.marquerReflexion === 'function') panneau.marquerReflexion();
      if (penseeEl) { penseeEl.hidden = false; planifierFlush(); }
    } else {
      /* v1.2 : la réponse affichée est nettoyée AU FIL DE L'EAU — un modèle
         qui balance sa pensée en plein flux ne la montre jamais (sinon on
         voyait « **Thinking:** … » s'écrire sous les yeux). */
      const brut = reponse + ev.texte;
      reponse = nettoyerCoT(brut);
      /* Dès le 1er caractère réel de réponse visible, la phase Réflexion est TERMINÉE :
         on fige son chrono et on coupe son animation immédiatement. */
      if (reponse.trim() && panneau && typeof panneau.terminerReflexion === 'function') {
        panneau.terminerReflexion();
      }
      /* v banc 20261006 (§8.2) : ce que nettoyerCoT retire est de la PENSÉE —
         les blocs <thinking> complets sont routés VERS LE PANNEAU au lieu
         d'être jetés (les blocs non fermés n'apparaissent qu'au final). */
      const blocsCoT = brut.match(MOTIF_PAIRE_COT);
      if (blocsCoT && blocsCoT.length > nbCoT) {
        const neufs = blocsCoT.slice(nbCoT)
          .map((b) => b.replace(MOTIF_ETIQUETTE_COT, '').trim())
          .filter(Boolean);
        nbCoT = blocsCoT.length;
        if (neufs.length) {
          pensee += (pensee ? '\n\n' : '') + neufs.join('\n\n');
          if (panneau && typeof panneau.marquerReflexion === 'function') panneau.marquerReflexion();
          if (penseeEl) { penseeEl.hidden = false; planifierFlush(); }
        }
      }
      if (zone.hidden) zone.hidden = false;
      planifierFlush();
    }
  }
  async function reveler(texteFinal) {
    const cible = String(texteFinal || '');
    /* v20261007 : INTERRUPTIBLE. Le ■ ne pouvait pas arrêter la frappe de
       repli (~48 car./image, jusqu'à ~7 s pour 20 000 caractères) parce que
       le contrôleur était déjà relâché et que rien ne testait l'arrêt ici :
       le bouton affichait « Arrêter » sans effet, occupe restait bloqué et le
       texte n'était pas persisté si F5 pendant la frappe. */
    if (!cible || recu || arreteFrappe) return;
    recu = true;
    if (panneau && typeof panneau.terminerReflexion === 'function') panneau.terminerReflexion();
    if (flushTimer) {
      if (typeof cancelAnimationFrame === 'function') {
        try { cancelAnimationFrame(flushTimer); } catch {}
      } else clearTimeout(flushTimer);
      flushTimer = null;
    }
    zone.hidden = false;
    const pasImage = () => new Promise((res) => {
      if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => res());
      else setTimeout(res, 16);
    });
    const pas = Math.max(180, Math.ceil(cible.length / 22));
    let i = 0;
    while (i < cible.length) {
      if (arreteFrappe) break;
      if ((gardeVue && !gardeVue()) || !zone.isConnected) return;
      i = Math.min(cible.length, i + pas);
      reponse = cible.slice(0, i);
      /* v1.2 : même rendu progressif que le flux — la machine à écrire ne
         diffuse plus le markdown brut. */
      afficherProgressif();
      const ouvertBloc = blocOuvert;
      const debutQueue = Math.max(renduJusqua, reponse.length - FENETRE_DIFFUSION);
      const queue = ouvertBloc ? '' : reponse.slice(debutQueue);
      if (queue !== afficheQueue) {
        txtEl.replaceChildren();
        const affichable = completerMarkdownPartiel(queue);
        if (affichable) txtEl.appendChild(formater(affichable));
        afficheQueue = queue;
      }
      afficheReponse = reponse;
      defilerSiBas();
      await pasImage();
    }
  }
  return { ingerer, reveler, arreter: () => { arreteFrappe = true; }, aRecu: () => recu, texte: () => reponse, pensee: () => pensee };
}

/* ---------- v7.4.1 : fenêtre d'historique envoyée à l'API ---------- */
/* v1.2 (audit) : les bornes historiques (30 messages / 8000 car.) mutilaient
   le contexte — milieux de messages remplacés par « tronqué », fins de tâche
   bâclées par manque d'infos. Les modèles actuels avalent 10× plus : on ne
   coupe qu'au-delà de 100 messages / 60000 car., et la compression auto du
   shim (95 % de la limite) prend le relais proprement par résumé. */
/* v1.2 (pleine puissance) : 100 messages / 60 000 car. bridaient le contexte
   bien avant saturation. Le shim sait compresser intelligemment (résumé LLM
   à 95 % de la fenêtre réelle) : on lui laisse le travail et on ne multiplie
   plus les seuils arbitraires. Fenêtre large + compression par le shim. */
const FENETRE_API = 400;
const MAX_CONTENU_API = 380000;
/* Plafond GLOBAL du corps envoyé : 400 × 380 000 caractères représentaient
   ~152 Mo de JSON théorique (gel du navigateur, 413, quotas gaspillés). On
   garde la fenêtre large par message mais on borne le total, en conservant
   toujours les messages les plus récents en priorité. */
const MAX_TOTAL_API = 1200000;
const MARQUEUR_COUPURE = '\n\n[… tronqué …]';

function messagesEffectifsPourContexte(convo) {
  return window.AthenaContextHUD
    ? window.AthenaContextHUD.messagesEffectifsPourContexte(convo)
    : ((convo && Array.isArray(convo.messages)) ? convo.messages : []);
}

function placerMarqueurCompact(convo) {
  if (window.AthenaContextHUD) window.AthenaContextHUD.placerMarqueurCompact(convo);
}

function afficherMarqueurCompact() {
  const c = (typeof conversationOuverte === 'function') ? conversationOuverte() : null;
  placerMarqueurCompact(c);
}

function preparerHistorique(messages) {
  if (!Array.isArray(messages) || messages.length === 0) return messages;
  const activeConvo = (typeof conversationOuverte === 'function') ? conversationOuverte() : null;
  if (activeConvo && messages === activeConvo.messages && activeConvo.compaction && activeConvo.compaction.summary) {
    messages = messagesEffectifsPourContexte(activeConvo);
  }
  const coupure = (c) => {
    // début + fin conservés : la question en cours est presque toujours
    // en queue du message ; seul le milieu est sacrifié.
    const utile = MAX_CONTENU_API - MARQUEUR_COUPURE.length;
    const tete = Math.floor(utile * 0.55);
    return c.slice(0, tete) + MARQUEUR_COUPURE + c.slice(-(utile - tete));
  };
  const propres = [];
  for (let mi = 0; mi < messages.length; mi++) {
    const m = messages[mi];
    if (!m || typeof m !== 'object') continue;
    const hasContent = typeof m.content === 'string' && m.content.trim() !== '';
    const hasAtt = Array.isArray(m.attachments) && m.attachments.length > 0;
    const hasTC = m.role === 'assistant' && Array.isArray(m.tool_calls) && m.tool_calls.length > 0;
    if (!hasContent && !hasAtt && !hasTC) continue;
    if (m._exec && Array.isArray(m._toolResults) && m._toolResults.length > 0) {
      const prevP = propres[propres.length - 1];
      if (prevP && prevP.role === 'assistant' && Array.isArray(prevP.tool_calls) && prevP.tool_calls.length > 0) {
        for (const tr of m._toolResults) {
          const cTr = String((tr && tr.content) || '');
          propres.push({
            role: 'tool',
            tool_call_id: String((tr && tr.tool_call_id) || ''),
            name: String((tr && tr.name) || 'tool'),
            content: cTr.length > MAX_CONTENU_API ? coupure(cTr) : cTr,
          });
        }
        continue;
      }
    }
    const brutM = hasContent
      ? m.content
      : (hasAtt ? ('Analyse le(s) fichier(s) joint(s) : ' + m.attachments.map((a) => (a && a.name) || 'fichier').join(', ')) : '');
    const content = brutM.length > MAX_CONTENU_API ? coupure(brutM) : brutM;
    const role = (m.role === 'assistant' || m.role === 'system' || m.role === 'tool') ? m.role : 'user';
    const item = { role, content };
    if (hasTC) item.tool_calls = m.tool_calls;
    if (role === 'tool' && m.tool_call_id) {
      item.tool_call_id = String(m.tool_call_id);
      if (m.name) item.name = String(m.name);
    }
    propres.push(item);
  }
  if (propres.length === 0) return propres;
  /* Plafond global : on parcourt du plus récent au plus ancien ; les messages
     qui dépassent le budget total sont coupés (ou retirés s'ils sont trop
     anciens), sans jamais dépasser MAX_TOTAL_API. */
  (function bornerTotal() {
    let total = 0;
    for (let i = propres.length - 1; i >= 0; i -= 1) {
      const c = propres[i].content;
      if (total + c.length > MAX_TOTAL_API) {
        const reste = Math.max(0, MAX_TOTAL_API - total);
        if (reste > 400) {
          const utile = reste - MARQUEUR_COUPURE.length;
          if (utile > 0) {
            const tete = Math.floor(utile * 0.55);
            propres[i] = { role: propres[i].role, content: c.slice(0, tete) + MARQUEUR_COUPURE + c.slice(-(utile - tete)) };
            total += propres[i].content.length;
          }
        } else {
          propres.splice(i, 1);
        }
      } else {
        total += c.length;
      }
    }
  })();
  if (propres.length <= FENETRE_API) return propres;
  /* v1.2 (contexte) : l'ancienne formule ne gardait que le SYSTEME + les 399
     DERNIERS messages. Dès 400 messages de session, TOUT le début disparaissait
     sans trace — la demande initiale, le cadre posé, les décisions premières —
     et le modèle « oubliait la conversation » alors que l'historique affiché,
     lui, était intact. On garde MAINTENANT la TÊTE autant que la QUEUE, avec un
     marqueur explicite à la coupure pour que le modèle sache qu'un milieu manque
     au lieu de croire à une session qui a commencé au milieu. */
  const tete = propres[0].role === 'system' ? [propres[0]] : [];
  const debut = tete.length;
  const TETE_GARDE = 8;
  const queue = FENETRE_API - debut - TETE_GARDE - 1; // -1 : place au marqueur
  if (queue <= 0) return tete.concat(propres.slice(-(FENETRE_API - debut)));
  const gardeDebut = propres.slice(debut, debut + TETE_GARDE);
  const gardeFin = propres.slice(-queue);
  const retires = propres.length - debut - TETE_GARDE - queue;
  const marqueur = {
    role: 'system',
    content: '[Athéna · mémoire : ' + retires + ' messages du milieu de cette conversation ont été '
      + 'retirés pour tenir dans la fenêtre d\'envoi. Ce qui précède (demande initiale, cadre, '
      + 'décisions) et ce qui suit (suite récente) sont intacts — ne réinvente donc pas ce qui a '
      + 'déjà été dit, et réponds en tenant compte de la demande initiale.]',
  };
  return tete.concat(gardeDebut, [marqueur], gardeFin);
}

/* ---------- Sonde de santé rapide (v9.4 : utilisée entre les réessais) ---------- */
async function etatService() {
  /* v20260926d (kimi) : le timer survivait sur le chemin d'exception. */
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 3000);
  try {
    const r = await fetch('/api/chat', { cache: 'no-store', signal: ctrl.signal });
    if (!r.ok) return { up: false, pret: false };
    const d = await r.json();
    return { up: true, pret: Boolean(d.modele_charge) };
  } catch { return { up: false, pret: false }; }
  finally { clearTimeout(t); }
}

/* v9.4 / v10.6 (F20) — erreurs serveur HUMANISÉES. L'ancien ordre renvoyait
   le message BRUT AVANT la table FR : tout détail technique (stack, JSON,
   anglais) atterrissait tel quel dans la bulle. Désormais :
   - 5xx et réseau → TOUJOURS la table FR (rien de technique ne fuit) ;
   - 4xx → le message serveur S'IL est lisible (c'est lui qui dit quoi
     corriger), sinon la table ;
   - un détail technique reconnu (Traceback, JSON, HTML, exception…) est
     systématiquement remplacé. */
function detailLisible(brut) {
  const t = String(brut || '').trim();
  if (!t || t.length > 300) return false;
  if (/Traceback|Exception\b|\bError:\s|TypeError|ReferenceError|RangeError|\{["']|<\/?[a-z][\w-]*[\s>]/i.test(t)) return false;
  return true;
}
function humaniserErreur(detail, statut) {
  const brut = String(detail || '').trim();
  /* v banc 20261006 (§8.2) : réflexion seule sur toute la cascade → dire CE
     qui s'est passé et la sortie, au lieu du jargon provider (« nvidia :
     réponse vide (raisonnement seul, sans réponse) »). */
  if (/raisonnement seul/.test(brut)) {
    return 'Le modèle n\u2019a pas fini de réfléchir : aucun contenu de réponse '
      + 'n\u2019a été produit (pensée seule, sans texte). Réessayez avec un effort '
      + 'plus bas (bouton Effort) ou laissez la cascade changer de modèle.';
  }
  const lisible = detailLisible(brut);
  const base = {
    400: 'La requête a été refusée par le service.',
    422: 'La demande n\u2019a pas pu être traitée — vérifiez le format (fichier, corps) et réessayez.',
    429: 'Le service est saturé : trop de demandes à la fois. Réessayez dans un instant.',
    500: 'Le service du modèle a rencontré une erreur interne. Réessayez dans un instant.',
    502: 'Le service du modèle est momentanément injoignable (surcharge ou redémarrage). Réessayez dans un instant.',
    503: 'Le modèle se recharge ou est occupé. Réessayez dans un instant.',
    504: 'La génération a dépassé le délai disponible. Essayez une question plus courte.',
  };
  const repli = base[statut] || ('Erreur du service (' + (statut || 'réseau') + '). Réessayez dans un instant.');
  /* v20261007 : statut 200 = le flux NDJSON est arrivé, c'est le PIPELINE qui a
     rendu une erreur (cascade épuisée, quota, réflexion seule). Sans cette
     entrée, un détail technique de plus de 300 caractères était remplacé par
     « Erreur du service (réseau) » — un diagnostic faux dans le cas le plus
     fréquent. */
  if (Number(statut) === 200) return lisible ? brut : 'Le pipeline a échoué : ' + repli;
  if (Number(statut) >= 500) return repli;
  return lisible ? brut : repli;
}

/* ---------- Appel API robuste (v9.4 : repli repensé) ---------- ----------
   AVANT : 5 essais × 5 s re-POSTaient la génération COMPLÈTE à l'aveugle.
   Sous charge (génération + vérification > délai de la passerelle), chaque
   repli relançait un pipeline entier : le modèle s'empilait les demandes et
   l'utilisateur voyait « service indisponible » alors que le modèle
   travaillait. DÉSORMAIS : 3 essais max, ESPACÉS de 3 s (le commentaire
   « 8 s » était faux), avec sonde de santé entre chaque, et un message final
   honnête selon la cause réelle.
   v20261007 : (a) la sonde n'écrase plus une cause établie ; (b) le délai
   maximal (DELAI_CHAT_MS) n'est PAS rejoué — 3 × 11 min de silence
   n reimbursent pas ; (c) le second POST n'a lieu que si le premier n'a rien
   consumé côté moteur. */
/* v20261007 : CORPS DE REQUÊTE factorisé. Les deux fonctions d'appel
   (appelerApiClassique → sans flux, appelerApi → stream) dupliquaient 19 lignes
   de construction de corps, et elles avaient DÉJÀ divergé (conversation_id,
   plan, effort). Toute évolution devait être faite deux fois — c'est
   exactement le mécanisme par lequel un champ a été oublié d'un côté.
   `stream` est le SEUL paramètre qui les distingue. */
function corpsChat(historique, attachments, stream) {
  /* Champs optionnels envoyés seulement si VALIDES : la route Next valide au
     strict (fil nul / modèle inconnu / joint vide = 400 « corps invalide » dès
     qu'un skill forçait l'envoi au moteur). */
  const plan = planActif();
  /* v20261224 : identifiant d'idempotence + trace par appel HTTP. Unique par
     requête (la chaîne d'outils enchaîne plusieurs appels légitimes dans le
     même tour) ; le moteur déduplique les relances réseau sur message_id. */
  const appelId = 'm' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
  const traceId = 'tr' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
  return {
    messages: historique,
    outils: preferences.outilsWeb !== false,
    ...(stream ? { stream: true } : {}),
    message_id: appelId,
    trace_id: traceId,
    /* v20261007 (Q1) : identifiant de TOUR. Le shim s'en sert pour remettre à
       zéro son plafond de requêtes provider au bon moment : la chaîne d'outils
       peut faire plusieurs requêtes pour UNE question de l'utilisateur, et le
       plafond était réarmé à chaque requête HTTP (donc inoffensif). */
    tour_id: tourId(),
    /* v20260922m (F2/F13) : conversation_id stable par conversation UI → le
       fil côté moteur devient réutilisable (compteur honnête, corrélation logs,
       format canonique « fil-xxxxxxxx »). */
    ...(typeof idConversation === 'string' && idConversation ? { conversation_id: idConversation } : {}),
    /* §8.7-4 (plan réinjecté) : le plan visible du HUD repart à CHAQUE tour. */
    ...(plan.length ? { plan } : {}),
    /* P0 (audit fainéant) : effort du HUD → route.ts → sidecar → moteur →
       pont (reasoning_effort). */
    effort: effortChoisi,
    /* v10.9.4 (HUD) : modèle choisi (sinon cascade par défaut). */
    ...(modeleChoisi && typeof modeleChoisi.id === 'string' && modeleChoisi.id ? { model_id: modeleChoisi.id } : {}),
    /* Dossier local actif (projet choisi) → injecté dans le prompt système du modèle. */
    ...(dossierActif() ? { dossier: dossierActif() } : {}),
    /* Menu « / » : skill forcé (le sidecar le priorise sur type/motifs). */
    ...(skillForce ? { skill: skillForce } : {}),
    ...(attachments && attachments.length
      /* même filtre qu'avant la factorisation : les pièces arrivent DÉJÀ
         enrichies (contenu + nom) depuis genererReponse → ne pas rappeler
         enrichirPieces ici (double lecture du Map, double troncature). */
      ? { attachments: attachments.filter((a) => a && typeof a.file_id === 'string' && a.file_id) }
      : {}),
  };
}

const absous = new Set();
/* v20261007 (Q1) : un identifiant par QUESTION posée par l'utilisateur. Toutes
   les requêtes de la chaîne d'outils d'un même tour (message → commande →
   suite → relance anti-promesse) partagent le même identifiant, donc le plafond
   de requêtes provider du shim reste valable pour toute la question ; un
   nouvel envoi de texte, « Régénérer » ou « Continuer » en crée un nouveau. */
let tourCourant = null;
function tourId() {
  if (!tourCourant) tourCourant = 't' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
  return tourCourant;
}
function nouveauTour() { tourCourant = null; }

async function appelerApiClassique(historique, signal = null, attachments = []) {
  let cause = 'inconnue';
  /* v20261007 (Q1) : 1 SEUL réessai au lieu de 3. Le repli rejoue le pipeline
     COMPLET (historique entier + pièces jointes), donc 3 essais = jusqu'à
     3 générations payées de plus, chacune pouvant consommer jusqu'à 12
     requêtes provider : un incident réseau isolé devenait un incident de
     ~36 requêtes. On ne rejoue que ce qui a une chance d'être transitoire,
     et seulement si le premier essai n'a rien reçu du tout. */
  /* v20261224 : UN SEUL essai. Le second essai rejouait tout le pipeline
     (historique entier + pièces) après un échec déjà coûteux — cumulé au
     repli de appelerApi, une question déclenchait jusqu'à 3 générations.
     La relance est désormais explicite (« Régénérer »). */
  const MAX_ESSAIS_CLASSIQUE = 1;
  for (let essai = 0; essai < MAX_ESSAIS_CLASSIQUE; essai++) {
    /* v20261007 : un délai dépassé n'est pas rejoué (cf. (b)). */
    if (cause === 'delai') break;
    if (essai > 0) {
      /* v20260926d : attente interruptible (Stop) ; v20260926f (lags) : 3 s
         au lieu de 8 — un bilan de santé suit juste après, et l'échec
         affiche quoi faire au lieu de faire poireauter. */
      await new Promise((res) => {
        if (signal && signal.aborted) { res(); return; }
        const t = setTimeout(() => { if (signal) signal.removeEventListener('abort', annuler); res(); }, 3000);
        const annuler = () => { clearTimeout(t); res(); };
        if (signal) signal.addEventListener('abort', annuler, { once: true });
      });
      if (signal && signal.aborted) throw new DOMException('Abandon', 'AbortError');
      /* v20261007 : la sonde ne doit PLUS écraser une cause déjà établie.
         Bug : sur GitHub Pages le shim répond {modele_charge:true} à
         GET /api/chat, donc `up` et `pret` étaient TOUJOURS vrais → cause
         écrasée par 'occupe' à chaque réessai → toute coupure réseau ou tout
         corps illisible était rapporté à l'utilisateur comme « le modèle
         termine une génération précédente », avec la mauvaise action conseillée
         (attendre au lieu de Régénérer). */
      const sante = await etatService();
      if (!cause || cause === 'inconnue') {
        if (!sante.up) cause = 'injoignable';
        else if (!sante.pret) cause = 'chargement';
      }
    }
    try {
      const r = await fetch(endpointChat(), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(corpsChat(historique, attachments, false)),
        /* v20261007 : borné comme le chemin flux (DELAI_CHAT_MS). */
        signal: signalCombine(DELAI_CHAT_MS, signal),
      });
      const texte = await r.text();
      try {
        const d = JSON.parse(texte);
        if (!r.ok) return { ok: false, erreur: humaniserErreur(d.erreur, r.status), statut: r.status };
        if (d.modele_repli) notifier('Le modèle choisi ne répond pas — repli sur le modèle auto.');
        return { ok: true, reponse: d.reponse || '(réponse vide)', outil: d.outil || null, correction: Boolean(d.correction), verification: d.verification || null, rag: d.rag || null, tache: d.tache || null, raisonnement: d.raisonnement || null, tronquee: Boolean(d.tronquee), provider: typeof d.provider === 'string' ? d.provider : null, model: typeof d.model === 'string' ? d.model : null, modele_repli: Boolean(d.modele_repli), usage: d.usage || null, llm_appels: typeof d.llm_appels === 'number' ? d.llm_appels : null, run_id: d.run_id || null, trace_id: d.trace_id || null, tool_calls: Array.isArray(d.tool_calls) ? d.tool_calls : null };
      } catch { cause = 'reponse'; /* corps non JSON -> réessai */ }
    } catch (err) {
      if (err && err.name === 'AbortError') throw err;  // stop demandé : ne pas réessayer
      /* v20261007 : un délai dépassé n'est PAS une coupure réseau — ne pas
         parler de « connexion interrompue » quand le budget du tour est
         atteint, et ne pas le rejouer. */
      if (err && err.name === 'TimeoutError') { if (!cause || cause === 'inconnue') cause = 'delai'; }
      else if (!cause || cause === 'inconnue' || cause === 'reponse') cause = 'reseau';
    }
  }
  const finales = {
    chargement: 'Le modèle se recharge (chargement ~30 s). Réessayez dans un instant — ou attendez que l’indicateur du composeur repasse à « prêt ».',
    injoignable: 'Le service du modèle ne répond pas pour le moment : il redémarre automatiquement. Réessayez dans un instant.',
    occupe: 'Le modèle termine encore une génération précédente. Patientez quelques secondes, puis utilisez « Régénérer ».',
    reseau: 'Connexion interrompue pendant l’appel. Utilisez « Régénérer » pour relancer la réponse.',
    reponse: 'Le service a renvoyé une réponse invalide (redémarrage en cours ?). Réessayez dans un instant.',
    delai: 'Le tour a dépassé ' + Math.round(DELAI_CHAT_MS / 60000) + ' min sans réponse (budget de la cascade atteint). Utilisez « Régénérer » ou choisissez un modèle précis.',
    inconnue: 'Le service n’a pas abouti après plusieurs tentatives. Réessayez dans un instant.',
  };
  return { ok: false, erreur: finales[cause] || finales.inconnue, cause };
}
/* v20260926b (direct) : surJeton reçoit les événements {type:'jeton',
   canal:'reponse'|'raisonnement', texte} — l'UI affiche la frappe EN DIRECT.
   Le compteur jetonsRecus permet le repli « machine à écrire » quand le
   chemin est tamponné (pas de jetons : stack locale). */
async function appelerApi(historique, signal = null, surProgression = null, attachments = [], surJeton = null) {
  let aRecuEvenement = false;
  let jetonsRecus = 0;
  /* v20261007 : chaîne de cascade reçue sur l'événement d'erreur (affichée
     sous le bandeau d'échec) + métadonnées du tour (raisonnement agrégé,
     compression, durée) portées par le `final`. */
  let cadenaEchec = null;
  let metaTour = null;
  try {
    const r = await fetch(endpointChat(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      /* v20261007 : corps factorisé (corpsChat) — identique à la voie classique
         sauf `stream`, ce qui garantit qu'un champ ne peut plus être oublié
         d'un côté (conversation_id, plan, effort, skill, pièces). */
      body: JSON.stringify(corpsChat(historique, attachments, true)),
      /* v20261007 : borné (DELAI_CHAT_MS = budget shim + marge) ET annulable
         par le ■ du tour — les deux signaux sont combinés, l'arrêt restant
         prioritaire. */
      signal: signalCombine(DELAI_CHAT_MS, signal),
    });
    const runId = r.headers.get('x-athena-run-id') || '';
    if (runId && signal) {
      const annulerRun = () => {
        try {
          fetch('/api/runs/' + encodeURIComponent(runId) + '/cancel', { method: 'POST' }).catch(() => {});
        } catch (_) {}
      };
      if (signal.aborted) annulerRun();
      else signal.addEventListener('abort', annulerRun, { once: true });
    }
    const ctype = r.headers.get('content-type') || '';
    if (r.ok && ctype.includes('ndjson') && r.body) {
      const lecteur = r.body.getReader();
      const dec = new TextDecoder();
      let tampon = '';
      let final = null;
      let erreurFlux = null;
      /* v20260922j (bug 2) : UNE seule routine de parsing, réutilisée pour
         les lignes complètes ET le reliquat final — la dernière ligne émise
         sans \n terminal était perdue (réponse complète affichée « flux
         interrompu », raisonnement perdu), et le décodeur n'était jamais
         flushé (caractère multioctet à cheval sur deux chunks -> mojibake). */
      const traiterLigne = (brute) => {
        const ligne = brute.trim();
        if (!ligne) return;
        try {
          const ev = JSON.parse(ligne);
          if (ev.type === 'progress') {
            aRecuEvenement = true;
            /* v banc 20261005 : quota journalier épuisé → TOAST : la ligne de
               statut du panneau est écrasée en µs par l'appel suivant (jamais
               peinte), l'utilisateur doit comprendre le relais. */
            if (ev.etape === 'quota') notifier(ev.message || 'Quota gratuit épuisé — passage aux autres providers…');
            if (surProgression) surProgression(ev);
          }
          else if (ev.type === 'jeton') { aRecuEvenement = true; jetonsRecus += 1; if (surJeton) surJeton(ev); }
          /* v banc 20261006 (§3) : trace d'appel — on la retient (pied de
             bulle + HUD journal), sans marquer le flux comme « événement »
             de contenu. */
          else if (ev.type === 'trace') {
            dernierTracer = ev.trace || null;
            if (ev.trace) {
              try {
                window.__athenaDebug.traces.push(ev.trace);
                if (window.__athenaDebug.traces.length > 200) window.__athenaDebug.traces.shift();
              } catch (_) {}
            }
          }
          else if (ev.type === 'final') {
            final = ev;
            /* v20261224 : usage réel + nombre d'appels LLM du run exposés au
               journal de debug (le HUD affiche déjà p/c/raison). */
            if (ev.usage || typeof ev.llm_appels === 'number') {
              try {
                if (!window.__athenaDebug) window.__athenaDebug = { traces: [], journal: [] };
                const u = ev.usage || null;
                window.__athenaDebug.traces.push({
                  t: Date.now(),
                  provider: ev.provider || null,
                  servi: ev.model || null,
                  ms: typeof ev.duree_ms === 'number' ? ev.duree_ms : null,
                  erreur: null,
                  usage: u ? { prompt: u.prompt_tokens || 0, complet: u.completion_tokens || 0, raison: u.reasoning_tokens || 0 } : null,
                  payload: { llm_appels: typeof ev.llm_appels === 'number' ? ev.llm_appels : null, run_id: ev.run_id || null, trace_id: ev.trace_id || null },
                });
                if (window.__athenaDebug.traces.length > 200) window.__athenaDebug.traces.shift();
              } catch (_) {}
            }
            /* v20261007 : le shim envoie maintenant le raisonnement agrégé, la
               note de compression, la durée du tour et la chaîne parcourue.
               On les conserve au lieu de les laisser dans le flux : le
               raisonnement était perdu (ou tronqué à 4 000 car.) alors que le
               moteur l'avait calculé. */
            try {
              metaTour = {
                ms: typeof ev.ms === 'number' ? ev.ms : null,
                compression: ev.compression || null,
                chain: Array.isArray(ev.chain) ? ev.chain : null,
                requetes: Array.isArray(ev.chain) ? ev.chain.length : null,
              };
              if (Array.isArray(ev.chain)) {
                ev.chain.forEach((m) => {
                  window.__athenaDebug.journal.push(
                    '#' + (m.rang || '?') + ' ' + (m.nom || m.id || '?')
                    + ' → ' + (m.ok ? 'OK ' + (m.ms || 0) + ' ms'
                      : (m.statut ? 'HTTP ' + m.statut : 'échec') + ' en ' + (m.ms || 0) + ' ms'
                        + (m.essais > 1 ? ' (' + m.essais + ' essais)' : '')));
                });
                if (window.__athenaDebug.journal.length > 100) window.__athenaDebug.journal.splice(0, window.__athenaDebug.journal.length - 100);
              }
            } catch (_) {}
          }
          else if (ev.type === 'erreur') {
            erreurFlux = humaniserErreur(ev.erreur, 200);
            /* v banc 20261006 (§3) : journal de cascade (quoi a échoué,
               dans quel ordre) — rangé, affiché dans le HUD journal. */
            if (ev.debug && Array.isArray(ev.debug)) {
              try {
                ev.debug.forEach((l) => window.__athenaDebug.journal.push(String(l)));
                if (window.__athenaDebug.journal.length > 100) window.__athenaDebug.journal.splice(0, window.__athenaDebug.journal.length - 100);
              } catch (_) {}
            }
            /* v20261007 : CHAÎNE DE CASCADE structurée (rang, statut, durée,
               raison par modèle). On la range dans le journal ET on en garde un
               résumé lisible : c'est la réponse à « qu'est-ce qui a échoué,
               dans quel ordre, et pourquoi ». */
            if (Array.isArray(ev.chain)) {
              try {
                ev.chain.forEach((m) => {
                  window.__athenaDebug.journal.push(
                    (m.rang ? '#' + m.rang + ' ' : '') + (m.nom || m.id || '?')
                    + ' → ' + (m.ok ? 'OK ' + (m.ms || 0) + ' ms'
                      : (m.statut ? 'HTTP ' + m.statut : 'échec') + ' en ' + (m.ms || 0) + ' ms'
                        + (m.essais > 1 ? ' (' + m.essais + ' essais)' : '')
                        + (m.raison ? ' — ' + m.raison : '')));
                });
                if (window.__athenaDebug.journal.length > 100) window.__athenaDebug.journal.splice(0, window.__athenaDebug.journal.length - 100);
                cadenaEchec = ev.chain;
              } catch (_) {}
            }
          }
        } catch { /* ligne partielle -> ignorée */ }
      };
      for (;;) {
        const { done, value } = await lecteur.read();
        if (done) break;
        tampon += dec.decode(value, { stream: true });
        let idx;
        while ((idx = tampon.indexOf('\n')) >= 0) {
          traiterLigne(tampon.slice(0, idx));
          tampon = tampon.slice(idx + 1);
        }
      }
      /* fin de flux : flush du décodeur + reliquat (dernière ligne sans \n) */
      tampon += dec.decode();
      traiterLigne(tampon);
      /* v20261007 : la chaîne de cascade est renvoyée avec l'erreur → l'UI peut
     afficher « 4 modèles ont échoué (HTTP 429, 404, timeout ×2) » au lieu
     d'une phrase qui n'expliquait rien. */
  if (erreurFlux) return { ok: false, erreur: erreurFlux, chain: cadenaEchec, meta: metaTour };
      if (final) {
        /* v10.9.4 (HUD) : repli discret si le modèle choisi n'a pas répondu */
        if (final.modele_repli) notifier('Le modèle choisi ne répond pas — repli sur le modèle auto.');
        /* v20260926d : final PARTIEL (reponse null) — pas de '(réponse vide)'
           ici, genererReponse reprend la frappe déjà diffusée. */
        return { ok: true, reponse: final.reponse || (final.partiel ? '' : '(réponse vide)'), outil: final.outil || null, correction: Boolean(final.correction), verification: final.verification || null, rag: final.rag || null, tache: final.tache || null, conversation_id: final.conversation_id || null, raisonnement: final.raisonnement || null, jetonsRecus, partiel: Boolean(final.partiel), tronquee: Boolean(final.tronquee), provider: typeof final.provider === 'string' ? final.provider : null, model: typeof final.model === 'string' ? final.model : null, modele_repli: Boolean(final.modele_repli), usage: final.usage || null, llm_appels: typeof final.llm_appels === 'number' ? final.llm_appels : null, run_id: final.run_id || null, trace_id: final.trace_id || null, tool_calls: Array.isArray(final.tool_calls) ? final.tool_calls : null, compaction: final.compaction || null, meta: metaTour };
      }
      return { ok: false, erreur: 'Le flux de raisonnement a été interrompu avant la réponse — renvoyez votre message.' };
    }
    /* JSON classique (correction, sidecar sans flux) -> même lecture */
    const texte = await r.text();
    let d = null;
    try { d = JSON.parse(texte); } catch { d = null; }
    if (!r.ok) {
      /* v20260922j (bug 7) : un échec HTTP non-NDJSON (502 HTML de la
         passerelle, 503…) ne doit JAMAIS déclencher le re-POST aveugle du
         chemin classique — jusqu'à 3 relances du pipeline complet, captures
         d'entraînement en double. Erreur humaine immédiate ; « Régénérer »
         reste à l'utilisateur. */
      return { ok: false, erreur: humaniserErreur(d && d.erreur, r.status), statut: r.status };
    }
    if (d) {
      if (d.modele_repli) notifier('Le modèle choisi ne répond pas — repli sur le modèle auto.');
      return { ok: true, reponse: d.reponse || '(réponse vide)', outil: d.outil || null, correction: Boolean(d.correction), verification: d.verification || null, rag: d.rag || null, tache: d.tache || null, raisonnement: d.raisonnement || null, tronquee: Boolean(d.tronquee), provider: typeof d.provider === 'string' ? d.provider : null, model: typeof d.model === 'string' ? d.model : null, modele_repli: Boolean(d.modele_repli), usage: d.usage || null, llm_appels: typeof d.llm_appels === 'number' ? d.llm_appels : null, run_id: d.run_id || null, trace_id: d.trace_id || null, tool_calls: Array.isArray(d.tool_calls) ? d.tool_calls : null };
    }
    return { ok: false, erreur: 'Réponse illisible du service — utilisez « Régénérer ».', cause: 'reponse' };
  } catch (err) {
    if (err && err.name === 'AbortError') throw err;  // stop demandé : ne pas réessayer
    /* v7.1 : si le flux s'est interrompu APRÈS des étapes reçues (délai
       serveur, coupure réseau), NE PAS re-sender — le pipeline serait
       réexécuté en entier ; on signale l'interruption. */
    if (aRecuEvenement) {
      return { ok: false, erreur: 'Le flux de raisonnement a été interrompu en cours de route (délai du serveur ou coupure) — renvoyez votre message.' };
    }
    /* v20261224 : plus de repli automatique vers appelerApiClassique.
       Avant, toute coupure avant le premier événement rejouait le pipeline
       complet (2e génération payée, parfois 3 avec le retry classique). Ici on
       rend une erreur honnête ; « Régénérer » reste explicite. */
    return { ok: false, erreur: 'Connexion interrompue pendant l’appel. Utilisez « Régénérer » pour relancer la réponse.', cause: 'reseau' };
  }
}

