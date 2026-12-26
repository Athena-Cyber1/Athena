// @ts-check
/**
 * Athéna — Menu « / » des skills moteur + panneau /mcp (inventaire serveurs MCP).
 * Extrait de docs/chat-demo.js pour alléger le cœur de chat et isoler l'UI slash-commands.
 */
(function () {
  'use strict';

  /**
   * Initialise le contrôleur /skills et /mcp.
   * @param {{
   *   saisieEl: HTMLTextAreaElement,
   *   ajusterSaisie: () => void,
   *   majBouton: () => void,
   *   majCompteurSaisie: () => void,
   *   getSkillForce: () => string | null,
   *   setSkillForce: (val: string | null) => void,
   * }} ctx
   */
  function init(ctx) {
    if (!ctx || !ctx.saisieEl) {
      return {
        gererToucheMenu: () => false,
        gererMenuSkills: () => {},
        majChipSkill: () => {},
        fermerMenuSkills: () => {},
        fermerPanneauMcp: () => {},
      };
    }

    const { saisieEl, ajusterSaisie, majBouton, majCompteurSaisie, getSkillForce, setSkillForce } = ctx;

    /** @type {Array<{ nom: string, description?: string }> | null} */
    let skillsDispo = null;
    /** @type {Promise<Array<{ nom: string, description?: string }>> | null} */
    let skillsEnCours = null;
    /** @type {HTMLElement | null} */
    let menuSkillsEl = null;
    /** @type {HTMLElement | null} */
    let panneauMcpEl = null;
    /** @type {HTMLElement | null} */
    let chipSkillEl = null;
    /** @type {Array<{ type: 'commande' | 'skill', nom: string, description: string }>} */
    let menuLignes = [];
    let indexSkillActif = -1;

    function chargerSkills() {
      if (Array.isArray(skillsDispo)) return Promise.resolve(skillsDispo);
      if (skillsEnCours) return skillsEnCours;
      skillsEnCours = fetch('/api/skills', { cache: 'no-store' })
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => {
          skillsDispo = (d && Array.isArray(d.skills))
            ? d.skills.filter((/** @type {any} */ s) => s && typeof s.nom === 'string' && s.nom)
            : [];
          return skillsDispo;
        })
        .catch(() => { skillsDispo = []; return skillsDispo; })
        .finally(() => { skillsEnCours = null; });
      return skillsEnCours;
    }

    /** @param {HTMLElement | null} el */
    function placerFigeAuDessus(el) {
      if (!el) return;
      const carte = document.querySelector('.composeur-carte');
      if (!carte) return;
      const r = carte.getBoundingClientRect();
      el.style.position = 'fixed';
      el.style.top = 'auto';
      el.style.bottom = Math.max(8, Math.round(window.innerHeight - r.top + 8)) + 'px';
      el.style.left = Math.round(Math.max(8, r.left)) + 'px';
      el.style.right = 'auto';
    }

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

    /**
     * @param {{ nom: string, description: string }} entree
     * @param {number} position
     */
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
      item.addEventListener('mousedown', (e) => e.preventDefault());
      item.addEventListener('click', () => choisirEntreeMenu(position));
      item.addEventListener('mouseenter', () => {
        indexSkillActif = position;
        majLigneActive();
      });
      return item;
    }

    /** @param {string} filtre */
    function rendreMenuSkills(filtre) {
      const menu = menuSkills();
      if (!menu) return;
      if (skillsDispo === null) {
        menu.textContent = '';
        const ch = document.createElement('div');
        ch.className = 'menu-skill-vide';
        ch.textContent = 'Chargement des skills…';
        menu.appendChild(ch);
        chargerSkills().then(() => {
          if (menuOuvert()) rendreMenuSkills(saisieEl.value.slice(1));
        });
        return;
      }

      const q = String(filtre || '').trim().toLowerCase();
      menu.textContent = '';
      menuLignes = [];

      /** @param {string} nom @param {string} description */
      const correspond = (nom, description) => !q
        || String(nom).toLowerCase().includes(q)
        || String(description || '').toLowerCase().includes(q);
      /** @param {string} nom */
      const pertinence = (nom) => {
        const n = String(nom).toLowerCase();
        if (!q) return 3;
        if (n === q) return 0;
        if (n.startsWith(q)) return 1;
        if (n.includes(q)) return 2;
        return 3;
      };

      const commandes = [{ nom: 'mcp', description: 'Serveurs MCP branchés : liste des serveurs et de leurs outils' }]
        .filter((c) => correspond(c.nom, c.description))
        .sort((a, b) => pertinence(a.nom) - pertinence(b.nom));
      const skills = skillsDispo
        .filter((s) => correspond(s.nom, s.description || ''))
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

    /** @param {number} position */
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
      setSkillForce(entree.nom);
      majChipSkill();
      saisieEl.value = '';
      ajusterSaisie(); majBouton(); majCompteurSaisie();
      fermerMenuSkills();
      saisieEl.focus();
    }

    /** @param {KeyboardEvent} e */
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
      if (!carte || !carte.parentElement) return;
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
          setSkillForce(null);
          majChipSkill();
          saisieEl.focus();
        });
        chipSkillEl.append(nom, fermer);
        carte.parentElement.insertBefore(chipSkillEl, carte);
      }
      const actif = getSkillForce();
      chipSkillEl.hidden = !actif;
      if (actif) {
        const nom = chipSkillEl.querySelector('.chip-skill-nom');
        if (nom) nom.textContent = 'Skill : ' + actif;
        const info = skillsDispo && skillsDispo.find((s) => s.nom === actif);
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

    /** @param {string} texte */
    function ligneMessagePanneau(texte) {
      const vide = document.createElement('div');
      vide.className = 'panneau-mcp-vide';
      vide.textContent = texte;
      return vide;
    }

    /** @param {any} vue @param {boolean} [echec] */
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
      vue.serveurs.forEach((/** @type {any} */ serveur) => {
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
          serveur.outils.forEach((/** @type {any} */ o) => {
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

    /** @param {string} serveur @param {string} outil */
    function insererAppelMcp(serveur, outil) {
      setSkillForce('mcp-appel');
      majChipSkill();
      saisieEl.value = 'mcp(' + serveur + '.' + outil + ') ';
      saisieEl.focus();
      saisieEl.setSelectionRange(saisieEl.value.length, saisieEl.value.length);
      ajusterSaisie(); majBouton(); majCompteurSaisie();
      fermerPanneauMcp();
    }

    document.addEventListener('click', (e) => {
      const cible = e.target;
      if (!(cible instanceof Node)) return;
      if (menuOuvert() && menuSkillsEl && !menuSkillsEl.contains(cible) && !saisieEl.contains(cible)) {
        fermerMenuSkills();
      }
      if (panneauMcpEl && !panneauMcpEl.hidden
          && !panneauMcpEl.contains(cible) && !saisieEl.contains(cible)) {
        fermerPanneauMcp();
      }
    });

    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      if (panneauMcpEl && !panneauMcpEl.hidden) {
        fermerPanneauMcp();
        saisieEl.focus();
        return;
      }
      if (menuOuvert()) fermerMenuSkills();
    });

    window.addEventListener('resize', () => {
      if (menuSkillsEl && !menuSkillsEl.hidden) placerFigeAuDessus(menuSkillsEl);
      if (panneauMcpEl && !panneauMcpEl.hidden) placerFigeAuDessus(panneauMcpEl);
    });

    setTimeout(() => { chargerSkills(); }, 4000);

    return {
      gererToucheMenu,
      gererMenuSkills,
      majChipSkill,
      fermerMenuSkills,
      fermerPanneauMcp,
    };
  }

  /** @type {any} */ (window).AthenaSkillsMcp = { init };
})();
