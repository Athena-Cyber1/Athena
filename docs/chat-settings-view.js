/* Athéna — docs/chat-settings-view.js (extrait de docs/chat-demo.js) */
/* ---------- v20261007 (dy) — magasin des clés API ----------
   Séparé de `preferences` pour une raison précise : `preferences` est
   ré-affichée telle quelle dans les réglages et exportée. Un secret rangé là
   finirait affiché en clair. Ici on ne montre que les 4 derniers caractères. */
const CLE_CLES_API = 'athena_api_keys';
const FOURNISSEURS_CLES = [
  { id: 'nvidia', label: 'NVIDIA NIM', placeholder: 'nvapi-…' },
  { id: 'openrouter', label: 'OpenRouter', placeholder: 'sk-or-v1-…' },
  { id: 'groq', label: 'Groq', placeholder: 'gsk_…' },
  { id: 'openai', label: 'OpenAI', placeholder: 'sk-…' },
  { id: 'deepseek', label: 'DeepSeek', placeholder: 'sk-…' },
  { id: 'mistral', label: 'Mistral', placeholder: '…' },
  { id: 'together', label: 'Together', placeholder: '…' },
  { id: 'gemini', label: 'Google Gemini', placeholder: 'AIza…' },
  { id: 'zai', label: 'Z.AI (GLM)', placeholder: '…' },
  { id: 'cerebras', label: 'Cerebras', placeholder: 'csk-…' },
  { id: 'nebius', label: 'Nebius', placeholder: '…' },
  { id: 'xai', label: 'xAI (Grok)', placeholder: 'xai-…' },
];
function normaliserFournisseurCle(nom, valeur) {
  const v = String(valeur || '').trim();
  const n = String(nom || '').trim().toLowerCase().replace(/[^a-z0-9]/g, '');
  if (FOURNISSEURS_CLES.some((f) => f.id === n)) return n;
  if (n.includes('nvidia') || n.includes('nim') || /^nvapi-/i.test(v)) return 'nvidia';
  if (n.includes('openrouter') || /^sk-or-/i.test(v)) return 'openrouter';
  if (n.includes('groq') || /^gsk_/i.test(v)) return 'groq';
  if (n.includes('gemini') || n.includes('google') || /^AIza/.test(v)) return 'gemini';
  if (n.includes('xai') || n.includes('grok') || /^xai-/i.test(v)) return 'xai';
  if (n.includes('cerebras') || /^csk-/i.test(v)) return 'cerebras';
  if (n.includes('deepseek')) return 'deepseek';
  if (n.includes('mistral')) return 'mistral';
  if (n.includes('together')) return 'together';
  if (n.includes('nebius')) return 'nebius';
  if (n.includes('zai') || n.includes('glm') || n.includes('zhipu')) return 'zai';
  if (n.includes('openai') || /^sk-/i.test(v)) return 'openai';
  return n || 'nvidia';
}
function chargerClesApi() {
  const map = {};
  try {
    /* Migration douce depuis l’ancien magasin cles-api vers athena_api_keys */
    const legacy = localStorage.getItem('cles-api');
    if (legacy) {
      const arr = JSON.parse(legacy);
      if (Array.isArray(arr)) {
        arr.forEach((c) => {
          if (c && typeof c.cle === 'string' && c.cle.trim()) {
            const prov = normaliserFournisseurCle(c.nom, c.cle);
            map[prov] = c.cle.trim();
          }
        });
      }
      localStorage.removeItem('cles-api');
    }
    const brut = localStorage.getItem(CLE_CLES_API);
    const obj = brut ? JSON.parse(brut) : {};
    if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
      for (const [k, v] of Object.entries(obj)) {
        if (typeof v === 'string' && v.trim()) map[k.toLowerCase()] = v.trim();
      }
    }
    if (legacy && Object.keys(map).length) {
      localStorage.setItem(CLE_CLES_API, JSON.stringify(map));
    }
  } catch {}
  return Object.entries(map).map(([nom, cle]) => ({ nom, cle }));
}
function enregistrerClesApi(cles) {
  try {
    const obj = {};
    (Array.isArray(cles) ? cles : []).forEach((c) => {
      if (c && typeof c.cle === 'string' && c.cle.trim()) {
        const prov = normaliserFournisseurCle(c.nom, c.cle);
        obj[prov] = c.cle.trim();
      }
    });
    localStorage.setItem(CLE_CLES_API, JSON.stringify(obj));
    /* Efface les pauses fournisseur + cache dynamique pour débloquer et
       découvrir immédiatement tous les modèles actifs de cette clé API. */
    try { localStorage.removeItem('athena_pauses_providers'); } catch {}
    try { localStorage.removeItem('athena_pauses_fournisseurs'); } catch {}
    try { if (window.__athenaPauses && typeof window.__athenaPauses.reset === 'function') window.__athenaPauses.reset(); } catch {}
    try { if (window.AthenaDiscovery && typeof window.AthenaDiscovery.viderCache === 'function') window.AthenaDiscovery.viderCache(); } catch {}
    return true;
  } catch { return false; }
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
  document.querySelectorAll('.bui-settings-backdrop').forEach((el) => el.remove());
  const voile = document.createElement('div');
  voile.className = 'bui-settings-backdrop';
  voile.setAttribute('role', 'presentation');
  const vue = document.createElement('section');
  vue.className = 'bui-settings-modal hud-parametres';
  vue.setAttribute('role', 'dialog');
  vue.setAttribute('aria-modal', 'true');
  vue.setAttribute('aria-label', 'Paramètres');

  const sidebar = document.createElement('aside');
  sidebar.className = 'bui-sidebar';
  const sideTitre = document.createElement('div');
  sideTitre.className = 'bui-sidebar-title';
  sideTitre.textContent = 'Paramètres';
  const searchWrap = document.createElement('div');
  searchWrap.className = 'bui-search-wrap';
  searchWrap.appendChild(icoSvg('search'));
  const searchInput = document.createElement('input');
  searchInput.type = 'search';
  searchInput.className = 'bui-search';
  searchInput.placeholder = 'Rechercher…';
  searchInput.setAttribute('aria-label', 'Rechercher un paramètre');
  searchWrap.appendChild(searchInput);

  const tabs = document.createElement('nav');
  tabs.className = 'bui-nav';
  tabs.setAttribute('aria-label', 'Catégories de paramètres');

  const mainPane = document.createElement('div');
  mainPane.className = 'bui-main';
  const head = document.createElement('div');
  head.className = 'bui-head';
  const headCopy = document.createElement('div');
  headCopy.className = 'bui-head-copy';
  const headH = document.createElement('h3');
  const headDesc = document.createElement('p');
  headCopy.append(headH, headDesc);
  const contenu = document.createElement('div');
  contenu.className = 'bui-body';

  const groupesParametres = [
    {
      titre: 'Général',
      items: [
        { nom: 'Apparence', icone: 'palette', desc: 'Thème, densité et animations de l’interface.' },
        { nom: 'Discussion', icone: 'message', desc: 'Envoi, exécution automatique et confort de lecture.' },
        { nom: 'Raccourcis', icone: 'keyboard', desc: 'Raccourcis clavier disponibles dans Athéna.' },
      ],
    },
    {
      titre: 'Modèles & accès',
      items: [
        { nom: 'Open-Weight', icone: 'cpu', desc: 'Modèles locaux sur ton PC (Ollama, LM Studio, llama.cpp) ou serveur Cloud (vLLM, RunPod, Vast.ai).' },
        { nom: 'Clés API', icone: 'key', desc: 'Clés fournisseurs stockées localement dans le navigateur.' },
        { nom: 'Confidentialité', icone: 'shield', desc: 'Données locales, export et réinitialisation.' },
      ],
    },

  ];
  const metaParNom = new Map();
  groupesParametres.forEach((g) => g.items.forEach((it) => metaParNom.set(it.nom, it)));

  function afficherOnglet(nom) {
      contenu.replaceChildren();
    tabs.querySelectorAll('button.bui-nav-item').forEach((bouton) => bouton.classList.toggle('active', bouton.dataset.tab === nom));
    const meta = metaParNom.get(nom);
    headH.textContent = nom;
    headDesc.textContent = (meta && meta.desc) || '';
    const description = headDesc;
    if (nom === 'Apparence') {
      description.textContent = 'Réglez la densité et les mouvements de l’interface.';
      contenu.append(
        creerChoixTheme(),
        creerChoixPolice(),
        creerInterrupteur('animationsReduites', 'Réduire les animations', 'Désactive les mouvements décoratifs.'),
        creerInterrupteur('densiteCompacte', 'Affichage compact', 'Réduit l’espace vertical autour des messages.'),
      );
    } else if (nom === 'Open-Weight') {
      description.textContent = 'Connecte un modèle à poids ouverts sur ton PC (Ollama, LM Studio, llama.cpp) ou sur un serveur Cloud OpenAI-compatible (vLLM, SGLang, RunPod, Vast.ai…).';
      let storeOw = {};
      try { storeOw = JSON.parse(localStorage.getItem(CLE_CLES_API) || '{}') || {}; } catch (_) { storeOw = {}; }

      const champUrl = (cle, titre, desc, placeholder) => {
        const inp = document.createElement('input');
        inp.type = 'text';
        inp.className = 'setting-champ';
        inp.value = typeof storeOw[cle] === 'string' ? storeOw[cle] : '';
        inp.placeholder = placeholder;
        inp.spellcheck = false;
        inp.setAttribute('aria-label', titre);
        return { row: creerLigneOption(titre, desc, inp), inp };
      };

      const fOllama = champUrl('ollama_url', 'Ollama (PC local)', 'Détecté automatiquement sur ce port (sans clé).', 'http://127.0.0.1:11434/v1');
      const fLms = champUrl('lmstudio_url', 'LM Studio / llama.cpp (PC local)', 'Serveur local OpenAI-compatible (sans clé).', 'http://127.0.0.1:1234/v1');
      const fCustomUrl = champUrl('custom_url', 'Endpoint Cloud / Serveur Open-Weight', 'URL de base /v1 (vLLM, SGLang, RunPod, Vast.ai, Modal…).', 'https://mon-gpu.runpod.net/v1');
      const fCustomModel = champUrl('custom_model', 'Modèle Cloud par défaut (optionnel)', 'Utilisé si le serveur n’expose pas /v1/models.', 'Qwen/Qwen3-32B');

      const inpCustomKey = document.createElement('input');
      inpCustomKey.type = 'password';
      inpCustomKey.className = 'setting-champ';
      inpCustomKey.value = typeof storeOw.custom === 'string' ? storeOw.custom : '';
      inpCustomKey.placeholder = 'Optionnelle (Bearer token)';
      inpCustomKey.autocomplete = 'off';
      inpCustomKey.spellcheck = false;
      inpCustomKey.setAttribute('aria-label', 'Clé API serveur Open-Weight');
      const fCustomKey = creerLigneOption('Clé API Cloud (optionnelle)', 'Laisse vide si le serveur n’exige pas d’authentification.', inpCustomKey);

      const msgOw = document.createElement('p');
      msgOw.className = 'cles-message';
      const btnDetect = document.createElement('button');
      btnDetect.type = 'button';
      btnDetect.className = 'ui-button';
      btnDetect.dataset.variant = 'primary';
      btnDetect.dataset.size = 'sm';
      btnDetect.textContent = 'Enregistrer & Détecter les modèles';
      btnDetect.addEventListener('click', async () => {
        btnDetect.disabled = true;
        btnDetect.textContent = 'Détection en cours…';
        try {
          let cur = {};
          try { cur = JSON.parse(localStorage.getItem(CLE_CLES_API) || '{}') || {}; } catch (_) { cur = {}; }
          const setOrDel = (k, v) => {
            const s = String(v || '').trim();
            if (s) cur[k] = s;
            else delete cur[k];
          };
          setOrDel('ollama_url', fOllama.inp.value);
          setOrDel('lmstudio_url', fLms.inp.value);
          setOrDel('custom_url', fCustomUrl.inp.value);
          setOrDel('custom_model', fCustomModel.inp.value);
          setOrDel('custom', inpCustomKey.value);
          localStorage.setItem(CLE_CLES_API, JSON.stringify(cur));
          try { if (window.AthenaDiscovery && typeof window.AthenaDiscovery.viderCache === 'function') window.AthenaDiscovery.viderCache(); } catch (_) {}
          try { if (window.__athenaPauses && typeof window.__athenaPauses.reset === 'function') window.__athenaPauses.reset(); } catch (_) {}
          const r = await fetch('/api/modeles', { method: 'POST', cache: 'no-store' });
          const d = await r.json().catch(() => ({}));
          const owList = (Array.isArray(d.modeles) ? d.modeles : []).filter((m) => m && (m.providerKey === 'ollama' || m.providerKey === 'lmstudio' || m.providerKey === 'custom') && m.up);
          window.dispatchEvent(new CustomEvent('athena-modeles-rafraichir'));
          msgOw.textContent = owList.length
            ? (owList.length + ' modèle(s) Open-Weight prêt(s) dans le sélecteur : ' + owList.slice(0, 4).map((m) => m.model).join(', ') + (owList.length > 4 ? '…' : ''))
            : 'Configuration enregistrée. Aucun serveur local/cloud n’a répondu pour l’instant (vérifie qu’Ollama/LM Studio/vLLM est démarré).';
        } catch (_) {
          msgOw.textContent = 'Configuration enregistrée localement.';
        } finally {
          btnDetect.disabled = false;
          btnDetect.textContent = 'Enregistrer & Détecter les modèles';
        }
      });

      const footOw = document.createElement('div');
      footOw.className = 'bui-actions-row';
      footOw.appendChild(btnDetect);
      contenu.append(fOllama.row, fLms.row, fCustomUrl.row, fCustomKey, fCustomModel.row, footOw, msgOw);
    } else if (nom === 'Clés API') {
      /* v20261007 (dy) : ajout de clés API. Il n'existait AUCUN réglage de clé :
         la seule façon d'en ajouter était d'éditer le fichier à la main, ce
         qui interdisait tout usage autre que celui de qui a écrit le code.
         Les secrets sont dans `keys.js`, jamais dans `preferences` : ce dernier
         est exporté et affiché tel quel dans les réglages, y做不到 un secret.
         D'où le magasin séparé `cles-api`, en localStorage comme le reste.
         On ne montre JAMAIS la clé en clair : champ mot de passe, et seule la
         fin est lisible pour qu'on puisse distinguer deux saisies. */
      description.textContent = 'Une clé par fournisseur (stockée localement dans athena_api_keys).';
      const listeBox = document.createElement('div');
      listeBox.className = 'bui-keys-list';
      const selectProv = document.createElement('select');
      selectProv.className = 'setting-champ';
      selectProv.setAttribute('aria-label', 'Fournisseur API');
      FOURNISSEURS_CLES.forEach((f) => {
        const opt = document.createElement('option');
        opt.value = f.id;
        opt.textContent = f.label;
        selectProv.appendChild(opt);
      });
      const cleChamp = document.createElement('input');
      cleChamp.type = 'password';
      cleChamp.className = 'setting-champ';
      cleChamp.placeholder = FOURNISSEURS_CLES[0].placeholder;
      cleChamp.autocomplete = 'off';
      cleChamp.setAttribute('aria-label', 'Clé API');
      cleChamp.spellcheck = false;
      selectProv.addEventListener('change', () => {
        const f = FOURNISSEURS_CLES.find((x) => x.id === selectProv.value);
        if (f) cleChamp.placeholder = f.placeholder;
      });
      cleChamp.addEventListener('input', () => {
        const v = cleChamp.value.trim();
        if (/^nvapi-/i.test(v)) selectProv.value = 'nvidia';
        else if (/^sk-or-/i.test(v)) selectProv.value = 'openrouter';
        else if (/^gsk_/i.test(v)) selectProv.value = 'groq';
        else if (/^AIza/.test(v)) selectProv.value = 'gemini';
        else if (/^xai-/i.test(v)) selectProv.value = 'xai';
        else if (/^csk-/i.test(v)) selectProv.value = 'cerebras';
        const f = FOURNISSEURS_CLES.find((x) => x.id === selectProv.value);
        if (f) cleChamp.placeholder = f.placeholder;
      });
      const ajouter = document.createElement('button');
      ajouter.type = 'button';
      ajouter.className = 'ui-button';
      ajouter.dataset.variant = 'primary';
      ajouter.dataset.size = 'sm';
      ajouter.textContent = 'Enregistrer la clé';
      const message = document.createElement('p');
      message.className = 'cles-message';
      const rendreListeCles = () => {
        listeBox.replaceChildren();
        const cles = chargerClesApi();
        if (!cles.length) {
          const vide = document.createElement('p');
          vide.className = 'bui-keys-empty';
          vide.textContent = 'Aucune clé enregistrée.';
          listeBox.appendChild(vide);
          return;
        }
        cles.forEach((c) => {
          const item = document.createElement('div');
          item.className = 'bui-key-item';
          const meta = document.createElement('div');
          meta.className = 'bui-key-meta';
          const badge = document.createElement('span');
          badge.className = 'bui-key-provider';
          badge.textContent = c.nom;
          const mask = document.createElement('span');
          mask.className = 'bui-key-mask';
          mask.textContent = '••••' + c.cle.slice(-4);
          meta.append(badge, mask);
          const del = document.createElement('button');
          del.type = 'button';
          del.className = 'bui-key-del';
          del.title = 'Supprimer la clé ' + c.nom;
          del.setAttribute('aria-label', 'Supprimer la clé ' + c.nom);
          del.appendChild(icoSvg('x'));
          del.addEventListener('click', () => {
            const reste = chargerClesApi().filter((x) => x.nom !== c.nom);
            enregistrerClesApi(reste);
            rendreListeCles();
            message.textContent = 'Clé ' + c.nom + ' supprimée.';
            if (typeof chargerModelesHud === 'function') chargerModelesHud(true);
          });
          item.append(meta, del);
          listeBox.appendChild(item);
        });
      };
      ajouter.addEventListener('click', () => {
        const valeur = cleChamp.value.trim();
        if (!valeur) { message.textContent = 'La clé est vide.'; return; }
        const prov = normaliserFournisseurCle(selectProv.value, valeur);
        const cles = chargerClesApi();
        const deja = cles.findIndex((c) => c.nom === prov);
        if (deja >= 0) cles[deja] = { nom: prov, cle: valeur };
        else cles.push({ nom: prov, cle: valeur });
        enregistrerClesApi(cles);
        rendreListeCles();
        cleChamp.value = '';
        message.textContent = 'Clé ' + prov + ' active — modèles mis à jour.';
        if (typeof chargerModelesHud === 'function') chargerModelesHud(true);
      });
      rendreListeCles();
      contenu.append(
        creerLigneOption('Fournisseur', 'Détecté automatiquement selon le préfixe de la clé.', selectProv),
        creerLigneOption('Clé API', 'Enregistrée localement pour débloquer les modèles du fournisseur.', cleChamp),
      );
      const actions = document.createElement('div');
      actions.className = 'cles-actions';
      actions.append(ajouter);
      contenu.append(actions, message, listeBox);
    } else if (nom === 'Discussion') {
      description.textContent = 'Choisissez le comportement de vos échanges.';
      contenu.append(
        creerInterrupteur('defilementAuto', 'Défilement automatique', 'Suit les nouveaux messages en bas de la discussion.'),
        creerInterrupteur('confirmationEnvoi', 'Confirmer avant l’envoi', 'Demande une confirmation avant chaque message.'),
        creerInterrupteur('outilsWeb', 'Outils web', 'Recherche internet, curl et lecture de pages quand la question le demande.'),
        /* v20261007 (ex) : l'interrupteur « Raisonnement visible » a ete retire
           avec le panneau. Il ne pilotait plus rien — le panneau n'etait deja
           plus cree, et la case restait cochee sans effet. */
        creerInterrupteur('executionAuto', 'Exécution automatique des commandes', 'Les blocs athena-exec partent seuls sur l’agent local (127.0.0.1:3020) — sans modale « Exécuter sur ce PC ? ». Décocher pour reprendre la confirmation manuelle.'),
        creerLigneChamp('dossierTravail', 'Dossier de travail (fichiers créés)', 'Dossier du PC où le modèle enregistre les fichiers (chemins relatifs). Vide = dossier de l’agent. Ex. C:\\Users\\moi\\Documents\\Athena',
          'C:\\Users\\moi\\Documents\\Athena'),
        creerLigneNombre('contexteLocal', 'Contexte des modèles locaux (tokens)', 'num_ctx RÉEL de votre modèle local (Ollama stock = 4096 ; 16384 si configuré). Sert la jauge et la compression auto.'),
      );
    } else if (nom === 'Confidentialité') {
      description.textContent = 'Les données de cette démo restent sur cet appareil.';
      const mkBuiBtn = (txt, variant, onClick) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'ui-button';
        b.dataset.variant = variant;
        b.dataset.size = 'sm';
        b.textContent = txt;
        b.addEventListener('click', onClick);
        return b;
      };
      const rowExp = creerLigneOption('Exporter la discussion', 'Télécharger la conversation courante au format Markdown.', mkBuiBtn('Exporter (.md)', 'secondary', () => exporterConversation(idConversation)));
      const rowAll = creerLigneOption('Exporter tout l’historique', 'Sauvegarder toutes les discussions locales.', mkBuiBtn('Tout exporter', 'secondary', exporterToutesConversations));
      const rowImp = creerLigneOption('Importer des discussions', 'Restaurer un ou plusieurs fichiers Markdown.', mkBuiBtn('Importer', 'secondary', () => entreeImportFichiers.click()));
      const rowClr = creerLigneOption('Effacer cette session', 'Supprime les messages de la discussion ouverte.', mkBuiBtn('Effacer', 'danger', () => {
        const c = conversationOuverte();
        c.messages = [];
        c.maj = Date.now();
        sauverConversations();
        ouvrirConversation(c.id);
      }));
      contenu.append(rowExp, rowAll, rowImp, rowClr);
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
  function rendreNavParams(filtre) {
    tabs.replaceChildren();
    const q = String(filtre || '').trim().toLowerCase();
    let totalVisibles = 0;
    groupesParametres.forEach((g) => {
      const visibles = g.items.filter((it) => !q || it.nom.toLowerCase().includes(q) || it.desc.toLowerCase().includes(q));
      if (!visibles.length) return;
      totalVisibles += visibles.length;
      const lbl = document.createElement('div');
      lbl.className = 'bui-nav-group';
      lbl.textContent = g.titre;
      tabs.appendChild(lbl);
      visibles.forEach((it) => {
        const bouton = document.createElement('button');
        bouton.type = 'button';
        bouton.className = 'bui-nav-item';
        bouton.dataset.tab = it.nom;
        if (headH.textContent === it.nom) bouton.classList.add('active');
        bouton.append(icoSvg(it.icone), document.createTextNode(it.nom));
        bouton.addEventListener('click', () => afficherOnglet(it.nom));
        tabs.appendChild(bouton);
      });
    });
    if (q && totalVisibles === 0) {
      const empty = document.createElement('div');
      empty.className = 'bui-nav-empty';
      const msg = document.createElement('p');
      msg.textContent = 'Aucun paramètre trouvé.';
      const reset = document.createElement('button');
      reset.type = 'button';
      reset.className = 'ui-button';
      reset.dataset.variant = 'secondary';
      reset.dataset.size = 'sm';
      reset.textContent = 'Effacer la recherche';
      reset.addEventListener('click', () => {
        searchInput.value = '';
        rendreNavParams('');
        searchInput.focus();
      });
      empty.append(msg, reset);
      tabs.appendChild(empty);
    }
  }
  searchInput.addEventListener('input', () => rendreNavParams(searchInput.value));
  rendreNavParams('');

  const fermer = () => {
      voile.remove();
    document.removeEventListener('keydown', surTouche);
  };
  const surTouche = (e) => { if (e.key === 'Escape') { e.stopPropagation(); fermer(); } };
  const croix = document.createElement('button');
  croix.type = 'button';
  croix.className = 'bui-close hud-croix';
  croix.setAttribute('aria-label', 'Fermer les paramètres');
  croix.appendChild(icoSvg('x'));
  croix.addEventListener('click', fermer);
  head.append(headCopy, croix);
  mainPane.append(head, contenu);
  sidebar.append(sideTitre, searchWrap, tabs);
  vue.append(sidebar, mainPane);
  voile.appendChild(vue);
  vue.addEventListener('click', (e) => e.stopPropagation());
  voile.addEventListener('click', fermer);
  document.addEventListener('keydown', surTouche);
  document.body.appendChild(voile);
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

/* appliquerPreferences() est exécuté dans docs/chat-init.js après le chargement
   de tous les modules chat-*.js et browser-hud.js. */
/* v7.2.2 (BUG CRITIQUE — « L'UI bug ») : ouvrirConversation() était exécuté
   ICI, 178 lignes AVANT la déclaration d'une const du module (à l'époque :
   ICONES_ETAPES).
   Dès qu'une conversation contenait des étapes de raisonnement (v7.1+ —
   c'est le cas de TOUTES les conversations récentes), le rejeu au
   CHARGEMENT lisait cette const en Temporal Dead Zone -> ReferenceError ->
   le module ENTIER mourait : sidebar vide, bulles assistant absentes,
   bouton Envoyer sans listener, sonde morte — « l'UI bug ». L'appel est
   déplacé en FIN de module (toutes les déclarations y sont évaluées) ; un
   blindage par message est en place dans ouvrirConversation(). */
