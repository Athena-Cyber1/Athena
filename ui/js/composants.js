function menuSkills() {
  if (menuSkillsEl) return menuSkillsEl;
  const carte = document.querySelector('.composeur-carte');
  if (!carte) return null;
  menuSkillsEl = document.createElement('div');
  menuSkillsEl.id = 'menu-skills';
  menuSkillsEl.className = 'menu-skills';
  menuSkillsEl.hidden = true;
  menuSkillsEl.setAttribute('role', 'listbox');
  menuSkillsEl.setAttribute('aria-label', 'Skills du moteur');
  carte.appendChild(menuSkillsEl);
  return menuSkillsEl;
}

function menuOuvert() {
  return Boolean(menuSkillsEl && !menuSkillsEl.hidden);
}

function fermerMenuSkills() {
  if (!menuSkillsEl) return;
  menuSkillsEl.hidden = true;
  indexSkillActif = -1;
  menuLignes = [];
}

function nouvelleLigneSkill(entree, position) {
  const item = document.createElement('div');
  item.className = 'menu-skill';
  item.setAttribute('role', 'option');
  item.dataset.index = String(position);
  const nom = document.createElement('div');
  nom.className = 'menu-skill-nom';
  const slash = document.createElement('span');
  slash.className = 'slash';
  slash.textContent = '/';
  nom.appendChild(slash);
  nom.appendChild(document.createTextNode(entree.nom));
  const desc = document.createElement('div');
  desc.className = 'menu-skill-desc';
  desc.textContent = entree.description || '';
  item.append(nom, desc);
  item.addEventListener('mousedown', (e) => e.preventDefault()); /* garde le focus */
  item.addEventListener('click', () => choisirEntreeMenu(position));
  return item;
}

function rendreMenuSkills(requete) {
  const menu = menuSkills();
  if (!menu) return;
  const q = String(requete || '').trim().toLowerCase();
  menuLignes = [];
  menu.textContent = '';

  if (!Array.isArray(skillsDispo)) {
    const chargement = document.createElement('div');
    chargement.className = 'menu-skill-vide';
    chargement.textContent = 'Chargement des skills du moteur…';
    menu.appendChild(chargement);
    chargerSkills().then(() => {
      if (menuOuvert()) rendreMenuSkills(saisieEl.value.slice(1));
    });
    return;
  }

  const correspond = (nom, description) => !q
    || String(nom).toLowerCase().includes(q)
    || String(description || '').toLowerCase().includes(q);
  /* Pertinence : le NOM prime sur la description (sinon « /browser-rendu »
     ressortait en premier goal-longue-tache, dont la description cite
     « browser-rendu » — Entrée validait alors le MAUVAIS skill). */
  const pertinence = (nom) => {
    const n = String(nom).toLowerCase();
    if (!q) return 3;
    if (n === q) return 0;
    if (n.startsWith(q)) return 1;
    if (n.includes(q)) return 2;
    return 3; /* correspondance sur la description seule */
  };

  const commandes = [{ nom: 'mcp', description: 'Serveurs MCP branchés : liste des serveurs et de leurs outils' }]
    .filter((c) => correspond(c.nom, c.description))
    .sort((a, b) => pertinence(a.nom) - pertinence(b.nom));
  const skills = skillsDispo
    .filter((s) => correspond(s.nom, s.description))
    .map((s) => ({ nom: s.nom, description: s.description || '' }))
    .sort((a, b) => pertinence(a.nom) - pertinence(b.nom));

  commandes.forEach((c) => menuLignes.push({ type: 'commande', ...c }));
  skills.forEach((s) => menuLignes.push({ type: 'skill', ...s }));

  if (menuLignes.length === 0) {
    const vide = document.createElement('div');
    vide.className = 'menu-skill-vide';
    vide.textContent = skillsDispo.length
      ? 'Aucun skill ne correspond à « ' + q + ' ».'
      : 'Aucun skill disponible (moteur injoignable ?).';
    menu.appendChild(vide);
    indexSkillActif = -1;
    return;
  }
  menuLignes.forEach((entree, i) => menu.appendChild(nouvelleLigneSkill(entree, i)));
  indexSkillActif = Math.min(Math.max(indexSkillActif, 0), menuLignes.length - 1);
  majLigneActive();
}

function majLigneActive() {
  if (!menuSkillsEl) return;
  Array.from(menuSkillsEl.children).forEach((el, i) => {
    el.classList.toggle('actif', i === indexSkillActif);
    if (i === indexSkillActif) el.setAttribute('aria-selected', 'true');
    else el.removeAttribute('aria-selected');
  });
  const actif = menuSkillsEl.children[indexSkillActif];
  if (actif && actif.scrollIntoView) actif.scrollIntoView({ block: 'nearest' });
}

function choisirEntreeMenu(position) {
  const entree = menuLignes[position];
  if (!entree) return;
  if (entree.type === 'commande' && entree.nom === 'mcp') {
    saisieEl.value = '';
    ajusterSaisie(); majBouton(); majCompteurSaisie();
    fermerMenuSkills();
    ouvrirPanneauMcp();
    saisieEl.focus();
    return;
  }
  skillForce = entree.nom;
  majChipSkill();
  saisieEl.value = '';
  ajusterSaisie(); majBouton(); majCompteurSaisie();
  fermerMenuSkills();
  saisieEl.focus();
}

function gererToucheMenu(e) {
  if (!menuOuvert()) return false;
  if (e.key === 'ArrowDown') {
    e.preventDefault();
    if (menuLignes.length) {
      indexSkillActif = (indexSkillActif + 1) % menuLignes.length;
      majLigneActive();
    }
    return true;
  }
  if (e.key === 'ArrowUp') {
    e.preventDefault();
    if (menuLignes.length) {
      indexSkillActif = (indexSkillActif - 1 + menuLignes.length) % menuLignes.length;
      majLigneActive();
    }
    return true;
  }
  if (e.key === 'Enter' || e.key === 'Tab') {
    if (indexSkillActif >= 0 && menuLignes[indexSkillActif]) {
      e.preventDefault();
      choisirEntreeMenu(indexSkillActif);
      return true;
    }
    fermerMenuSkills();
    return false;
  }
  if (e.key === 'Escape') {
    e.preventDefault();
    fermerMenuSkills();
    return true;
  }
  return false;
}

function gererMenuSkills() {
  const v = saisieEl.value;
  if (v.startsWith('/')) {
    const menu = menuSkills();
    if (!menu) return;
    if (menu.hidden) {
      menu.hidden = false;
      placerFigeAuDessus(menu);
      indexSkillActif = 0;
    }
    rendreMenuSkills(v.slice(1));
  } else {
    fermerMenuSkills();
  }
}

function majChipSkill() {
  const carte = document.querySelector('.composeur-carte');
  if (!carte) return;
  if (!chipSkillEl) {
    chipSkillEl = document.createElement('div');
    chipSkillEl.className = 'chip-skill';
    chipSkillEl.hidden = true;
    const nom = document.createElement('span');
    nom.className = 'chip-skill-nom';
    const fermer = document.createElement('button');
    fermer.type = 'button';
    fermer.className = 'chip-skill-fermer';
    fermer.setAttribute('aria-label', 'Retirer le skill');
    fermer.title = 'Retirer le skill';
    fermer.textContent = '×';
    fermer.addEventListener('click', () => {
      skillForce = null;
      majChipSkill();
      saisieEl.focus();
    });
    chipSkillEl.append(nom, fermer);
    carte.parentElement.insertBefore(chipSkillEl, carte);
  }
  chipSkillEl.hidden = !skillForce;
  if (skillForce) {
    const nom = chipSkillEl.querySelector('.chip-skill-nom');
    if (nom) nom.textContent = 'Skill : ' + skillForce;
    const info = skillsDispo && skillsDispo.find((s) => s.nom === skillForce);
    chipSkillEl.title = (info && info.description)
      ? info.description
      : 'Skill forcé pour le prochain message';
  }
}

function ouvrirPanneauMcp() {
  const carte = document.querySelector('.composeur-carte');
  if (!carte) return;
  if (!panneauMcpEl) {
    panneauMcpEl = document.createElement('div');
    panneauMcpEl.id = 'panneau-mcp';
    panneauMcpEl.className = 'panneau-mcp';
    panneauMcpEl.hidden = true;
    panneauMcpEl.setAttribute('role', 'dialog');
    panneauMcpEl.setAttribute('aria-label', 'Serveurs MCP branchés');
    carte.appendChild(panneauMcpEl);
  }
  panneauMcpEl.hidden = false;
  placerFigeAuDessus(panneauMcpEl);
  fermerMenuSkills();
  rendrePanneauMcp(null);
  /* v20261007 (S1) : le GET ne lance PLUS aucun serveur (lecture seule du
     registre). Le démarrage passe par un POST explicite — le clic sur
     « Serveurs MCP » EST le consentement, et il est désormais visible dans la
     trace réseau. L'utilisateur voit d'abord la configuration déclarée, puis
     les états réels après connexion. */
  fetch('/api/mcp', { cache: 'no-store' })
    .then((r) => (r.ok ? r.json() : null))
    .then((vue) => {
      rendrePanneauMcp(vue);
      return fetch('/api/mcp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ connecter: true }),
        cache: 'no-store',
      });
    })
    .then((r) => (r.ok ? r.json() : null))
    .then((vue) => { if (vue) rendrePanneauMcp(vue); })
    .catch(() => rendrePanneauMcp(null, true));
}

function fermerPanneauMcp() {
  if (panneauMcpEl) panneauMcpEl.hidden = true;
}

function ligneMessagePanneau(texte) {
  const vide = document.createElement('div');
  vide.className = 'panneau-mcp-vide';
  vide.textContent = texte;
  return vide;
}

function rendrePanneauMcp(vue, echec = false) {
  if (!panneauMcpEl) return;
  panneauMcpEl.textContent = '';

  const entete = document.createElement('div');
  entete.className = 'panneau-mcp-entete';
  const titre = document.createElement('strong');
  titre.textContent = 'Serveurs MCP branchés';
  const fermer = document.createElement('button');
  fermer.type = 'button';
  fermer.className = 'panneau-mcp-fermer';
  fermer.setAttribute('aria-label', 'Fermer');
  fermer.title = 'Fermer (Échap)';
  fermer.textContent = '×';
  fermer.addEventListener('click', () => { fermerPanneauMcp(); saisieEl.focus(); });
  entete.append(titre, fermer);
  panneauMcpEl.appendChild(entete);

  if (echec) {
    panneauMcpEl.appendChild(ligneMessagePanneau('Inventaire MCP injoignable — réessayez dans un instant.'));
    return;
  }
  if (!vue) {
    panneauMcpEl.appendChild(ligneMessagePanneau('Connexion aux serveurs… (premier appel : ~10 s)'));
    return;
  }
  if (vue.dispo === false || !Array.isArray(vue.serveurs) || vue.serveurs.length === 0) {
    panneauMcpEl.appendChild(ligneMessagePanneau(
      'Aucun serveur MCP connecté — configurez mini-services/llm-chat/mcp.json.'));
    return;
  }
  vue.serveurs.forEach((serveur) => {
    const bloc = document.createElement('div');
    bloc.className = 'panneau-mcp-serveur';
    const ligne = document.createElement('div');
    ligne.className = 'panneau-mcp-ligne';
    const nom = document.createElement('span');
    nom.className = 'panneau-mcp-nom';
    nom.textContent = serveur.nom;
    const etat = document.createElement('span');
    etat.className = 'panneau-mcp-etat etat-' + String(serveur.etat || 'inconnu');
    etat.textContent = serveur.etat === 'connecte'
      ? (serveur.nombre_outils + ' outil' + (serveur.nombre_outils > 1 ? 's' : ''))
      : (serveur.etat || 'inconnu');
    ligne.append(nom, etat);
    bloc.appendChild(ligne);
    if (serveur.erreur) {
      const cause = document.createElement('div');
      cause.className = 'panneau-mcp-erreur';
      cause.textContent = serveur.erreur;
      bloc.appendChild(cause);
    }
    if (Array.isArray(serveur.outils) && serveur.outils.length) {
      const outils = document.createElement('div');
      outils.className = 'panneau-mcp-outils';
      serveur.outils.forEach((o) => {
        const bouton = document.createElement('button');
        bouton.type = 'button';
        bouton.className = 'panneau-mcp-outil';
        bouton.textContent = o.nom;
        bouton.title = (o.description || o.nom) + (o.parametres && o.parametres.length
          ? '\nParamètres : ' + o.parametres.join(', ') : '');
        bouton.addEventListener('click', () => insererAppelMcp(serveur.nom, o.nom));
        outils.appendChild(bouton);
      });
      bloc.appendChild(outils);
    }
    panneauMcpEl.appendChild(bloc);
  });
}

function insererAppelMcp(serveur, outil) {
  skillForce = 'mcp-appel';
  majChipSkill();
  saisieEl.value = 'mcp(' + serveur + '.' + outil + ') ';
  saisieEl.focus();
  saisieEl.setSelectionRange(saisieEl.value.length, saisieEl.value.length);
  ajusterSaisie(); majBouton(); majCompteurSaisie();
  fermerPanneauMcp();
}
