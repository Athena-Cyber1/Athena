/* Athéna — docs/chat-files-panel.js (extrait de docs/chat-demo.js) */
/* ---------- v20261001 : fichiers de la conversation + interpréteur HTML ----------
   Bouton « Fichiers » en haut à droite (à gauche de « Partager ») : liste les
   cartes athena-file de la conversation + les pièces jointes analysées. Un
   clic sur un .html/.svg ouvre l'interpréteur : le code tourne dans une iframe
   sandboxée (allow-scripts, sans allow-same-origin → aucun accès au stockage
   ni au DOM parent) avec relais console/erreurs via postMessage. */
function fichiersDeLaConversation() {
  /* §8.7 (la dernière version gagne) : un même chemin réapparu plus bas
     dans le fil (fichier créé puis modifié) REMPLACE l'ancienne carte.
     Avant, le Set first-wins gardait la V1 — le HUD du bouton fichiers
     n'affichait jamais les modifications, toujours le contenu initial.
     L'ORDRE reste celui de la première apparition (Map : insertion
     originale conservée, valeur écrasée par la carte la plus récente). */
  const fichiers = [];
  const cartesParChemin = new Map();
  document.querySelectorAll('#msgs .file-bloc').forEach((carte) => {
    cartesParChemin.set(carte.dataset.chemin || 'fichier.txt', carte);
  });
  const jointsParNom = new Map();
  document.querySelectorAll('#msgs .fichier-joint-item').forEach((item) => {
    const n = item.querySelector('.fichier-joint-nom');
    jointsParNom.set((n && n.textContent) || 'Fichier sans nom', item);
  });
  cartesParChemin.forEach((carte, chemin) => {
    const contenu = carte._contenuComplet != null ? String(carte._contenuComplet) : '';
    fichiers.push({ nom: nomBaseFichier(chemin), chemin, contenu, carte: carte, attache: null, meta: '' });
  });
  jointsParNom.forEach((item, nom) => {
    const m = item.querySelector('.fichier-joint-meta');
    fichiers.push({ nom: nom, chemin: nom, contenu: null, carte: null, attache: item, meta: m ? m.textContent : 'analysé' });
  });
  return fichiers;
}
/* MagicUI File Tree : arborescence hiérarchique dossiers/fichiers avec lignes guides */

let rsideOngletActif = 'menu';
const rsideOngletsOuverts = [];   // [{ id, type: 'code'|'terminal'|'navigateur', label, icon, file }]
let rsideFichierActif = null;
let rsideFichiersLimite = 8;
let rsideTachesTout = false;
const rsideTermHistorique = [];

function tousLesFichiersEspace() {
  const fichiers = fichiersDeLaConversation().slice();
  if (typeof window !== 'undefined' && window.AthenaSandbox && window.AthenaSandbox.vfs) {
    const deja = new Set(fichiers.map((f) => String(f.chemin || f.nom || '').replace(/\\/g, '/')));
    for (const [chemin, contenu] of Object.entries(window.AthenaSandbox.vfs.all())) {
      if (deja.has(chemin)) continue;
      fichiers.push({ chemin, nom: nomBaseFichier(chemin), contenu });
    }
  }
  return fichiers;
}

function rsideAssurerOnglet(tab) {
  const deja = rsideOngletsOuverts.find((t) => t.id === tab.id);
  if (deja) { Object.assign(deja, tab); return deja; }
  rsideOngletsOuverts.push(tab);
  return tab;
}

function rsideRendreBarreOnglets() {
  const box = document.getElementById('rside-open-tabs');
  const plusBtn = document.getElementById('rside-btn-menu');
  if (plusBtn) plusBtn.classList.toggle('actif', rsideOngletActif === 'menu' || rsideOngletActif === 'fichiers');
  if (!box) return;
  box.replaceChildren();
  rsideOngletsOuverts.forEach((tab) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'rside-tab-pill' + (rsideOngletActif === tab.id ? ' actif' : '');
    btn.title = tab.label;
    const lbl = document.createElement('span');
    lbl.className = 'rside-tab-pill-lbl';
    lbl.textContent = tab.label;
    const close = document.createElement('span');
    close.className = 'rside-tab-pill-x';
    close.title = 'Fermer l’onglet';
    close.appendChild(icoSvg('x'));
    close.addEventListener('click', (ev) => {
      ev.stopPropagation();
      const idx = rsideOngletsOuverts.findIndex((t) => t.id === tab.id);
      if (idx >= 0) rsideOngletsOuverts.splice(idx, 1);
      if (rsideOngletActif === tab.id) {
        const next = rsideOngletsOuverts[rsideOngletsOuverts.length - 1];
        ouvrirSidebarDroite(next ? next.id : 'menu');
      } else {
        rsideRendreBarreOnglets();
      }
    });
    btn.append(icoSvg(tab.icon || 'file'), lbl, close);
    btn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      if (tab.type === 'code' && tab.file) ouvrirCodeDansSidebar(tab.file);
      else ouvrirSidebarDroite(tab.id);
    });
    box.appendChild(btn);
  });
}

function rsideRendreMainMenu(filtre) {
  if (typeof window !== 'undefined' && window.AthenaOrchestrator) return;
  const q = String(filtre || '').trim().toLowerCase();
  const agList = document.getElementById('rside-agents-list');
  const agCnt = document.getElementById('rside-agents-count');
  const tkList = document.getElementById('rside-tasks-list');
  const tkCnt = document.getElementById('rside-tasks-count');
  const convo = typeof conversationOuverte === 'function' ? conversationOuverte() : null;

  /* Sous-agents / étapes de raisonnement actives ou récentes */
  const agents = [];
  if (convo && Array.isArray(convo.messages)) {
    convo.messages.forEach((m, idx) => {
      if (m && m.role === 'assistant' && Array.isArray(m.raisonnement) && m.raisonnement.length) {
        const label = m.outil && m.outil.nom ? ('Agent · ' + m.outil.nom) : ('Analyse #' + (idx + 1));
        agents.push({ label, idx });
      }
    });
  }
  const agentsFiltres = agents.filter((a) => !q || a.label.toLowerCase().includes(q));
  if (agCnt) agCnt.textContent = String(agentsFiltres.length);
  if (agList) {
    agList.replaceChildren();
    if (!agentsFiltres.length) {
      const e = document.createElement('div');
      e.className = 'rside-muted-empty';
      e.textContent = 'Aucun sous-agent actif';
      agList.appendChild(e);
    } else {
      agentsFiltres.slice(-4).reverse().forEach((a) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'rside-flat-item';
        const sp = document.createElement('span');
        sp.textContent = a.label;
        b.append(icoSvg('checkCircle'), sp);
        b.addEventListener('click', () => {
          const rows = msgsEl ? msgsEl.querySelectorAll('.row.bot') : [];
          const target = rows[rows.length - 1];
          if (target) target.scrollIntoView({ behavior: 'smooth', block: 'center' });
        });
        agList.appendChild(b);
      });
    }
  }

  /* Tâches en arrière-plan (commandes / exécutions de la session) */
  const taches = [];
  if (convo && Array.isArray(convo.messages)) {
    convo.messages.forEach((m) => {
      if (m && Array.isArray(m.traces)) {
        m.traces.forEach((tr) => {
          if (tr && tr.commande) taches.push({ label: String(tr.commande).split(/\r?\n/)[0].slice(0, 72), trace: tr });
        });
      }
    });
  }
  rsideTermHistorique.forEach((h) => taches.push({ label: h.cmd, trace: h }));
  const tachesFiltrees = taches.filter((t) => !q || t.label.toLowerCase().includes(q)).reverse();
  if (tkCnt) tkCnt.textContent = String(tachesFiltrees.length);
  if (tkList) {
    tkList.replaceChildren();
    if (!tachesFiltrees.length) {
      const e = document.createElement('div');
      e.className = 'rside-muted-empty';
      e.textContent = 'Aucune tâche en cours';
      tkList.appendChild(e);
    } else {
      const visibles = rsideTachesTout ? tachesFiltrees : tachesFiltrees.slice(0, 4);
      visibles.forEach((tk) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'rside-flat-item';
        const sp = document.createElement('span');
        sp.textContent = tk.label;
        b.append(icoSvg('terminal'), sp);
        b.addEventListener('click', () => ouvrirSidebarDroite('terminal'));
        tkList.appendChild(b);
      });
      if (tachesFiltrees.length > 4) {
        const more = document.createElement('button');
        more.type = 'button';
        more.className = 'rside-more-link';
        more.textContent = rsideTachesTout ? 'Réduire' : 'Tout afficher';
        more.addEventListener('click', () => { rsideTachesTout = !rsideTachesTout; rsideRendreMainMenu(q); });
        tkList.appendChild(more);
      }
    }
  }
}

function rsideRendreTerminal() {
  if (typeof window !== 'undefined' && window.AthenaTerminal && typeof window.AthenaTerminal.onOpen === 'function') {
    window.AthenaTerminal.onOpen();
  }
}

if (typeof window !== 'undefined') { window.athenaDossierActif = dossierActif; window.athenaOuvrirCode = ouvrirCodeDansSidebar; }
function decouperHtmlHljsParLigne(html) {
  const brut = String(html || '').replace(/\r\n?/g, '\n').split('\n');
  const pile = [];
  return brut.map((ligne) => {
    const prefixe = pile.join('');
    const re = /<(\/)?span\b([^>]*)>/gi;
    let m;
    while ((m = re.exec(ligne)) !== null) {
      if (m[1]) { if (pile.length) pile.pop(); }
      else pile.push('<span' + m[2] + '>');
    }
    const suffixe = '</span>'.repeat(pile.length);
    return prefixe + ligne + suffixe;
  });
}
function ouvrirCodeDansSidebar(f) {
  if (!f) return;
  const chNorm = String(f.chemin || f.nom || '');
  if (!f.data_url && !f._rawLoaded && /\.(pdf|png|jpe?g|gif|webp|bmp|ico|avif|svg|mp3|wav|ogg|flac|m4a|aac|mp4|webm|mov|mkv|docx|xlsx|odt|exe|dll|wasm|zip|bin|sqlite)$/i.test(chNorm)) {
    const racine = dossierActif();
    const cwdP = racine ? ('&cwd=' + encodeURIComponent(racine)) : '';
    fetch('/api/read-raw?chemin=' + encodeURIComponent(chNorm) + cwdP)
      .then((r) => r.ok ? r.json() : null)
      .then((d) => {
        if (d && d.ok !== false) {
          ouvrirCodeDansSidebar(Object.assign({}, f, {
            _rawLoaded: true,
            nom: d.nom || f.nom,
            categorie: d.categorie,
            mime: d.mime,
            octets: d.octets,
            data_url: d.data_url || null,
            contenu: d.texte != null ? d.texte : (f.contenu || ''),
            hex_apercu: d.hex_apercu || null,
          }));
        } else {
          ouvrirCodeDansSidebar(Object.assign({}, f, { _rawLoaded: true }));
        }
      })
      .catch(() => ouvrirCodeDansSidebar(Object.assign({}, f, { _rawLoaded: true })));
    return;
  }
  rsideFichierActif = f;
  const tabId = 'code:' + String(f.chemin || f.nom || 'fichier');
  rsideAssurerOnglet({ id: tabId, type: 'code', label: f.nom || nomBaseFichier(f.chemin || 'fichier'), icon: 'fileCode', file: f });
  ouvrirSidebarDroite(tabId);
  if (typeof window !== 'undefined' && window.AthenaFileViewer && typeof window.AthenaFileViewer.renderUniversalFile === 'function') {
    window.AthenaFileViewer.renderUniversalFile(f, {
      colorerCodeBloc,
      decouperHtmlHljsParLigne,
      formater,
      icoSvg,
      copierTexte,
      tousLesFichiersEspace,
      dossierActif,
      notifier,
    });
  }
}

function ouvrirSidebarDroite(onglet) {
  const rside = document.getElementById('sidebar-droite');
  const btnToggle = document.getElementById('btn-sidebar-droite');
  const vueMenu = document.getElementById('rside-menu');
  const vueFichiers = document.getElementById('panneau-fichiers');
  const vueCode = document.getElementById('rside-code');
  const vueTerm = document.getElementById('rside-terminal');
  const vueNav = document.getElementById('hud-navigateur');
  if (!rside) return;
  const cible = onglet || 'menu';
  rsideOngletActif = cible;
  if (cible === 'terminal') rsideAssurerOnglet({ id: 'terminal', type: 'terminal', label: 'Terminal', icon: 'terminal' });
  if (cible === 'navigateur') rsideAssurerOnglet({ id: 'navigateur', type: 'navigateur', label: 'Navigateur', icon: 'globe' });
  fermerHud();
  const largeur = typeof largeurHudEnregistree === 'function' ? largeurHudEnregistree() : null;
  if (largeur && typeof appliquerLargeurHud === 'function') appliquerLargeurHud(largeur);
  if (pageDemoEl) pageDemoEl.classList.add('hud-ouvert');
  const largSaved = largeurHudEnregistree();
  if (largSaved) appliquerLargeurHud(largSaved);
  rside.hidden = false;
  if (btnToggle) btnToggle.setAttribute('aria-expanded', 'true');

  if (cible === 'fichiers') {
    if (vueFichiers) vueFichiers.hidden = false;
    rendrePanneauFichiers();
    rsideRendreBarreOnglets();
    if (typeof evaluerAdaptationHud === 'function') evaluerAdaptationHud();
    return;
  }
  if (vueFichiers) vueFichiers.hidden = true;
  if (vueMenu) vueMenu.hidden = cible !== 'menu';
  if (vueCode) vueCode.hidden = !String(cible).startsWith('code:');
  if (vueTerm) vueTerm.hidden = cible !== 'terminal';
  if (vueNav) vueNav.hidden = cible !== 'navigateur';

  if (cible !== 'navigateur') hudNavArreterRafraichissement();
  if (cible === 'menu') {
    const sIn = document.getElementById('rside-search');
    rsideRendreMainMenu(sIn ? sIn.value : '');
    if (sIn) setTimeout(() => { try { sIn.focus(); } catch (_) {} }, 20);
  } else if (cible === 'fichiers') {
    rendrePanneauFichiers();
  } else if (cible === 'terminal') {
    rsideRendreTerminal();
  } else if (cible === 'navigateur') {
    ouvrirHudNavigateur(true);
  }
  rsideRendreBarreOnglets();
  if (typeof evaluerAdaptationHud === 'function') evaluerAdaptationHud();
}
try { window.ouvrirSidebarDroite = ouvrirSidebarDroite; } catch (_) {}

function fermerSidebarDroite() {
  const rside = document.getElementById('sidebar-droite');
  const btnToggle = document.getElementById('btn-sidebar-droite');
  hudNavArreterRafraichissement();
  if (hnavRoueTimer) { clearTimeout(hnavRoueTimer); hnavRoueTimer = null; }
  if (hnavTamponTimer) { clearTimeout(hnavTamponTimer); hnavTamponTimer = null; }
  if (typeof hnavCaptureVider === 'function') hnavCaptureVider();
  if (rside) rside.hidden = true;
  if (btnToggle) btnToggle.setAttribute('aria-expanded', 'false');
  if (pageDemoEl) pageDemoEl.classList.remove('hud-ouvert');
  if (typeof evaluerAdaptationHud === 'function') evaluerAdaptationHud();
}

function rafraichirArbreFichiersSiOuvert() {
  try {
    const rside = document.getElementById('sidebar-droite');
    if (!rside || rside.hidden) return;
    if (panneauFichiersEl && !panneauFichiersEl.hidden) rendrePanneauFichiers();
    const vueMenu = document.getElementById('rside-menu');
    if (vueMenu && !vueMenu.hidden) rsideRendreMainMenu();
  } catch (_) {}
}

let rsideFexpSousDossier = '';

function rendrePanneauFichiers(filtreInit, sousDossierArg) {
  if (!panneauFichiersEl) return;
  if (typeof sousDossierArg === 'string') rsideFexpSousDossier = sousDossierArg;
  panneauFichiersEl.replaceChildren();

  const box = document.createElement('div');
  box.className = 'rside-fexp';

  const bar = document.createElement('div');
  bar.className = 'rside-fexp-bar';
  const search = document.createElement('input');
  search.type = 'search';
  search.className = 'rside-fexp-search';
  search.placeholder = 'Rechercher un fichier dans le projet…';
  search.value = String(filtreInit || '');
  const btnClose = document.createElement('button');
  btnClose.type = 'button';
  btnClose.className = 'rside-fexp-close';
  btnClose.title = 'Fermer (Échap)';
  btnClose.setAttribute('aria-label', 'Fermer');
  btnClose.appendChild(icoSvg('x'));
  btnClose.addEventListener('click', () => { panneauFichiersEl.hidden = true; });
  bar.append(icoSvg('search'), search, btnClose);

  const crumbBar = document.createElement('div');
  crumbBar.className = 'rside-fexp-crumbbar';
  const racine = dossierActif();
  const nomRacine = racine ? (racine.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || racine) : 'Espace de travail';
  if (rsideFexpSousDossier) {
    const up = document.createElement('button');
    up.type = 'button';
    up.className = 'rside-fexp-up';
    up.textContent = '← Parent';
    up.addEventListener('click', () => {
      const parts = rsideFexpSousDossier.replace(/\\/g, '/').split('/').filter(Boolean);
      parts.pop();
      rendrePanneauFichiers(search.value, parts.join('/'));
    });
    crumbBar.appendChild(up);
  }
  const crumbTxt = document.createElement('span');
  crumbTxt.textContent = nomRacine + (rsideFexpSousDossier ? ' / ' + rsideFexpSousDossier.replace(/\\/g, '/') : '');
  crumbTxt.title = racine || nomRacine;
  crumbBar.appendChild(crumbTxt);

  const body = document.createElement('div');
  body.className = 'rside-fexp-body';
  const loadingEl = document.createElement('div');
  loadingEl.className = 'rside-fexp-label';
  loadingEl.textContent = 'Chargement des fichiers…';
  body.appendChild(loadingEl);

  let entreesCourantes = [];
  let idxSel = 0;

  const formaterTaille = (o) => {
    if (!Number.isFinite(o) || o < 0) return '';
    if (o < 1024) return o + ' o';
    if (o < 1024 * 1024) return (o / 1024).toFixed(1) + ' Ko';
    return (o / (1024 * 1024)).toFixed(1) + ' Mo';
  };

  const rendreListe = (q) => {
    body.replaceChildren();
    const needle = String(q || '').trim().toLowerCase();
    const filtres = entreesCourantes.filter((f) => !needle || String(f.nom || f.chemin || '').toLowerCase().includes(needle));
    const lbl = document.createElement('div');
    lbl.className = 'rside-fexp-label';
    lbl.textContent = needle ? ('Résultats (' + filtres.length + ')') : ('Fichiers (' + filtres.length + ')');
    body.appendChild(lbl);
    if (!filtres.length) {
      const vide = document.createElement('div');
      vide.className = 'rside-muted-empty';
      vide.textContent = needle ? 'Aucun fichier correspondant.' : 'Dossier vide.';
      body.appendChild(vide);
      return;
    }
    if (idxSel >= filtres.length) idxSel = 0;
    const visibles = filtres.slice(0, Math.max(rsideFichiersLimite, 40));
    visibles.forEach((f, idx) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'rside-fexp-item' + (idx === idxSel ? ' actif' : '');
      const estDir = f.type === 'd' || f.dossier === true;
      const nomAff = String(f.nom || f.chemin || '');
      const ext = (nomAff.split('.').pop() || '').toLowerCase();
      const estCode = /^(js|ts|tsx|jsx|py|json|html?|css|scss|sh|ps1|rs|go|c|cpp|h|java|sql|yml|yaml|toml|md)$/i.test(ext);
      const spNom = document.createElement('span');
      spNom.className = 'rside-fexp-item-nom';
      spNom.textContent = estDir ? (nomAff + '/') : nomAff;
      const spMeta = document.createElement('span');
      spMeta.className = 'rside-fexp-item-meta';
      spMeta.textContent = estDir ? 'Dossier' : (f.taille != null ? formaterTaille(f.taille) : (f.source || ''));
      b.title = String(f.cheminRel || f.chemin || nomAff);
      b.append(icoSvg(estDir ? 'folder' : (estCode ? 'fileCode' : 'file')), spNom, spMeta);
      b.addEventListener('click', () => {
        if (estDir) {
          const nextSub = rsideFexpSousDossier ? (rsideFexpSousDossier + '/' + nomAff) : nomAff;
          rendrePanneauFichiers('', nextSub);
        } else {
          ouvrirDepuisListeFichiers(f);
        }
      });
      body.appendChild(b);
    });
    if (filtres.length > visibles.length) {
      const reste = filtres.length - visibles.length;
      const more = document.createElement('button');
      more.type = 'button';
      more.className = 'rside-fexp-more';
      more.textContent = 'En afficher ' + reste + ' de plus…';
      more.addEventListener('click', () => { rsideFichiersLimite += 40; rendreListe(search.value); });
      body.appendChild(more);
    }
  };

  let fuzzyTimer = null;
  let fuzzySeq = 0;
  search.addEventListener('input', () => {
    idxSel = 0;
    const q = search.value.trim();
    rendreListe(q);
    clearTimeout(fuzzyTimer);
    if (q.length >= 2) {
      const seq = ++fuzzySeq;
      fuzzyTimer = setTimeout(() => {
        const cwdP = racine ? ('&cwd=' + encodeURIComponent(racine)) : '';
        fetch('/api/search-files?q=' + encodeURIComponent(q) + cwdP + '&limit=60')
          .then((r) => r.ok ? r.json() : null)
          .then((d) => {
            if (seq !== fuzzySeq || !d || !Array.isArray(d.entrees)) return;
            entreesCourantes = d.entrees.map((e) => ({
              nom: e.chemin_rel || e.nom,
              chemin: e.chemin,
              cheminRel: e.chemin_rel || e.nom,
              type: 'f',
              dossier: false,
              taille: e.taille,
              disque: true,
            }));
            rendreListe('');
          }).catch(() => {});
      }, 140);
    }
  });
  search.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape') { ev.stopPropagation(); panneauFichiersEl.hidden = true; return; }
    if (ev.key === 'ArrowDown') { ev.preventDefault(); idxSel += 1; rendreListe(search.value); return; }
    if (ev.key === 'ArrowUp') { ev.preventDefault(); idxSel = Math.max(0, idxSel - 1); rendreListe(search.value); return; }
    if (ev.key === 'Enter') {
      ev.preventDefault();
      const actifBtn = body.querySelector('.rside-fexp-item.actif') || body.querySelector('.rside-fexp-item');
      if (actifBtn) actifBtn.click();
    }
  });

  box.append(bar, crumbBar, body);
  box.addEventListener('click', (ev) => ev.stopPropagation());
  panneauFichiersEl.onclick = () => { panneauFichiersEl.hidden = true; };
  panneauFichiersEl.appendChild(box);
  setTimeout(() => { try { search.focus(); } catch (_) {} }, 20);

  // Charger les vrais fichiers du dossier local actif (via /api/list) + fichiers virtuels en racine
  const cibleRel = rsideFexpSousDossier || '.';
  const cwdParam = racine ? ('&cwd=' + encodeURIComponent(racine)) : '';
  fetch('/api/list?chemin=' + encodeURIComponent(cibleRel) + cwdParam)
    .then((r) => r.ok ? r.json() : null)
    .then((data) => {
      const disque = (data && data.ok !== false && Array.isArray(data.entrees))
        ? data.entrees.map((e) => ({
            nom: e.nom,
            chemin: e.chemin,
            cheminRel: rsideFexpSousDossier ? (rsideFexpSousDossier + '/' + e.nom) : e.nom,
            type: (e.type === 'd' || e.dossier === true) ? 'd' : 'f',
            dossier: e.type === 'd' || e.dossier === true,
            taille: e.taille,
            disque: true,
          }))
        : [];
      if (!rsideFexpSousDossier) {
        const connus = new Set(disque.map((x) => String(x.nom || '').toLowerCase()));
        const locaux = tousLesFichiersEspace().filter((x) => !connus.has(String(x.chemin || x.nom || '').toLowerCase()))
          .map((x) => Object.assign({ nom: x.chemin || x.nom, type: 'f', dossier: false, source: 'session' }, x));
        entreesCourantes = disque.concat(locaux);
      } else {
        entreesCourantes = disque;
      }
      rendreListe(search.value);
    })
    .catch(() => {
      entreesCourantes = tousLesFichiersEspace().map((x) => Object.assign({ nom: x.chemin || x.nom, type: 'f', dossier: false }, x));
      rendreListe(search.value);
    });
}

async function ouvrirDepuisListeFichiers(f) {
  if (!f) return;
  if (panneauFichiersEl) panneauFichiersEl.hidden = true;
  if (f.contenu != null) {
    ouvrirCodeDansSidebar(f);
    return;
  }
  if (f.disque && (f.cheminRel || f.chemin)) {
    const cible = f.cheminRel || f.chemin;
    const racine = dossierActif();
    const cwdParam = racine ? ('&cwd=' + encodeURIComponent(racine)) : '';
    try {
      const rRaw = await fetch('/api/read-raw?chemin=' + encodeURIComponent(cible) + cwdParam);
      const dRaw = await rRaw.json().catch(() => ({}));
      if (rRaw.ok && dRaw && dRaw.ok !== false) {
        ouvrirCodeDansSidebar({
          chemin: cible,
          nom: dRaw.nom || f.nom || cible,
          categorie: dRaw.categorie,
          mime: dRaw.mime,
          octets: dRaw.octets,
          data_url: dRaw.data_url || null,
          contenu: dRaw.texte != null ? dRaw.texte : '',
          hex_apercu: dRaw.hex_apercu || null,
        });
        return;
      }
    } catch (_) {}
    try {
      const r = await fetch('/api/read?chemin=' + encodeURIComponent(cible) + cwdParam);
      const d = await r.json().catch(() => ({}));
      if (r.ok && d && d.ok !== false) {
        const contenuLu = d.texte != null ? d.texte : (d.contenu != null ? d.contenu : '');
        ouvrirCodeDansSidebar({ chemin: cible, nom: f.nom || cible, contenu: contenuLu });
        return;
      }
    } catch (_) {}
  }
  if (f.carte) {
    f.carte.scrollIntoView({ block: 'center', behavior: 'smooth' });
    const tete = f.carte.querySelector('.file-ouvre');
    if (tete) tete.click();
    return;
  }
  if (f.attache) f.attache.scrollIntoView({ block: 'center', behavior: 'smooth' });
}
if (typeof window !== 'undefined' && !window.__athenaCtrlPBound) {
  window.__athenaCtrlPBound = true;
  document.addEventListener('keydown', (ev) => {
    if ((ev.ctrlKey || ev.metaKey) && !ev.shiftKey && !ev.altKey && String(ev.key || '').toLowerCase() === 'p') {
      ev.preventDefault();
      basculerPanneauFichiers(true);
    }
  });
}
function basculerPanneauFichiers(force) {
  const rside = document.getElementById('sidebar-droite');
  if (!rside) return;
  if (force === false) { fermerSidebarDroite(); return; }
  if (force === true) { ouvrirSidebarDroite('fichiers'); return; }
  ouvrirSidebarDroite('fichiers');
}
/* Pont injecté DANS le srcdoc : relais console/erreurs/chargement vers le
   parent. Concaténé en « <scr'+'ipt> » pour ne jamais fermer le script hôte. */
const PONT_INTERPRETEUR = [
  '<scr' + 'ipt>(function(){',
  'function env(type,data){try{parent.postMessage(Object.assign({source:"athena-interpreteur",type:type},data||{}),"*")}catch(e){}}',
  '["log","info","warn","error"].forEach(function(n){var o=console[n]?console[n].bind(console):null;',
  'console[n]=function(){var a=[].slice.call(arguments).map(function(x){try{return typeof x==="string"?x:JSON.stringify(x)}catch(e){return String(x)}});',
  'env("console",{niveau:n,texte:a.join(" ")});if(o)o.apply(null,arguments)}});',
  'window.addEventListener("error",function(e){env("erreur",{texte:e.message+" (ligne "+(e.lineno||0)+")"})});',
  'window.addEventListener("unhandledrejection",function(e){env("erreur",{texte:"Promise rejetee : "+((e.reason&&e.reason.message)||e.reason)})});',
  'window.addEventListener("load",function(){env("charge",{elements:document.querySelectorAll("*").length,titre:document.title||""})});',
  '})();</scr' + 'ipt>',
].join('');
function integrerPont(html) {
  const code = String(html == null ? '' : html);
  const tete = /<head[^>]*>/i.exec(code);
  if (tete) { const i = tete.index + tete[0].length; return code.slice(0, i) + PONT_INTERPRETEUR + code.slice(i); }
  const doctype = /<!doctype[^>]*>/i.exec(code);
  if (doctype) { const i = doctype.index + doctype[0].length; return code.slice(0, i) + PONT_INTERPRETEUR + code.slice(i); }
  return PONT_INTERPRETEUR + code;
}
function largeurHudEnregistree() {
  try {
    const n = Number(localStorage.getItem('athena_largeur_hud'));
    return Number.isFinite(n) && n >= 320 ? n : 0;
  } catch { return 0; }
}
function appliquerLargeurHud(px) {
  const min = 360, max = Math.max(min, Math.round(window.innerWidth * 0.72));
  const v = Math.min(Math.max(Math.round(px), min), max);
  document.documentElement.style.setProperty('--hud-largeur', v + 'px');
  evaluerAdaptationHud();
}
let adaptationHudManuelle = false;
function evaluerAdaptationHud() {
  const app = document.getElementById('app');
  if (!app || !pageDemoEl) return;
  const hudNav = document.getElementById('hud-navigateur');
  const ouvertNav = !!hudNav && !hudNav.hidden;
  if (!ouvertNav || adaptationHudManuelle || app.classList.contains('sidebar-fermee')) {
    app.classList.remove('hud-economie');
    return;
  }
  const hud = Math.round(hudNav.getBoundingClientRect().width);
  app.classList.toggle('hud-economie', hud > 0 && (window.innerWidth - hud) < 920);
}
window.addEventListener('resize', evaluerAdaptationHud);
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    const rsideEsc = document.getElementById('sidebar-droite');
    if (rsideEsc && !rsideEsc.hidden) fermerSidebarDroite();
  }
});
try { window.athenaRenderMarkdown = formater; } catch (_) {}

/* Regroupement rétractable minimal des blocs d'outils (style Screen 1/2/3) :
   réunit les outils consécutifs en une seule ligne sobre rétractable sans icône
   ("Exploré des fichiers, exécuté des commandes, modifié des fichiers ›"). */
/* Regroupement des blocs d'outils (délégué à docs/tool-ui.js — modulaire & zéro duplication) */
function regrouperOutilsDansConteneur(conteneur) {
  if (typeof window !== 'undefined' && window.AthenaToolUI && typeof window.AthenaToolUI.regrouperOutilsDansConteneur === 'function') {
    window.AthenaToolUI.regrouperOutilsDansConteneur(conteneur, icoSvg);
  }
}
function fusionnerGroupesOutilsSuite(suiteBox) {
  if (typeof window !== 'undefined' && window.AthenaToolUI && typeof window.AthenaToolUI.fusionnerGroupesOutilsSuite === 'function') {
    window.AthenaToolUI.fusionnerGroupesOutilsSuite(suiteBox);
  }
}

gererCompteEl.addEventListener('click', () => {
  menuCompteEl.hidden = true;
  ouvrirCompteEl.setAttribute('aria-expanded', 'false');
  afficherCompte();
});
preferencesCompteEl.addEventListener('click', () => {
  menuCompteEl.hidden = true;
  ouvrirCompteEl.setAttribute('aria-expanded', 'false');
  afficherParametres();
});
aideCompteEl.addEventListener('click', () => {
  menuCompteEl.hidden = true;
  ouvrirCompteEl.setAttribute('aria-expanded', 'false');
  afficherVue('Aide et assistance', 'Retrouvez ici les réglages de discussion, les pièces jointes et les projets de cette démo.');
});
plierConversationsEl.addEventListener('click', () => {
  const masque = !listeConversationsEl.hidden;
  listeConversationsEl.hidden = masque;
  plierConversationsEl.setAttribute('aria-expanded', String(!masque));
});
