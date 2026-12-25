# Brainstorm UX/UI/GUI — Athena

Brainteau de pistes pour améliorer **considérablement** l'expérience, sans
casser la charte (monochromie, zéro décoration animée, zéro emoji livré) ni le
contrat d'ids/classes des tests. Chaque idée est ancrée dans le code réel de
`ui/` et rangée par diagonale, avec une priorisation en fin de document.

Légende priorité : **P1** = gros gain / petit effort · **P2** = gros gain /
effort moyen · **P3** = différenciant / effort fort.

---

## 0. Diagnostics qui motivent les idées

Relevés faits dans le code actuel :

1. **Le composeur est une fente de 30 px.** `.composeur-carte { height: 30px }`
   (composer.css L113) : un message de plus de deux lignes se rédige dans
   une bande où l'on ne voit presque rien de ce qu'on écrit.
2. **Le journal n'a plus de point d'entrée.** `#ouvrir-journal` a été retiré
   de la barre latérale (v20261007 dw) : le HUD `#hud-journal` est rendu par
   `rendreHudJournal()` mais **aucun bouton ne l'ouvre plus**. Fonctionnalité
   orpheline.
3. **La navigation repose sur de la mémoire.** Ctrl+B (sidebar), Alt+A
   (joindre), Alt+E (export), `/` (skills), `/mcp`… cinq conventions
   différentes, aucune découverte possible dans l'app.
4. **Le survol porte l'action.** `.copier` n'apparaît qu'au `:hover`
   (shell.css L72), `opacity: 0` par défaut : invisible au clavier tant qu'on
   n'a pas focus, invisible au doigt.
5. **Cibles tactiles sous la norme.** `.convo-menu`, `.convo-renommer`… font
   **27 px** (layout.css L279) — le minimum accessible usuel est 44 px.
6. **La liste de conversations est plate.** Un tri par date + épingle existe
   dans l'état mais pas de regroupement visuel ; rien n'indique « aujourd'hui /
   cette semaine / plus ancien ».
7. **Le fil est un défilement sans boussole.** Pendant un flux long, si
   l'utilisateur remonte, il perd le fil ; aucun rappel « ↓ nouveau » n'existe.
8. **Le thème clair vit sur un accident.** Charte §2 : les surfaces
   `--fond-*` ne sont déclarées que dans les blocs 1 et 5 ; le bloc sombre
   hérite par repli. Toute retouche du clair peut casser le sombre.

---

## 1. Palette de commandes globale (Ctrl+K) — P1

L'idée à plus fort levier : **une seule surface** qui unifie tout ce qui est
éparpillé.

- `Ctrl+K` ouvre une palette (modale monochrome, recherche instantanée).
- Sources indexées : conversations (titre + contenu, l'extrait de
  `extraitConversation` existe déjà), actions (nouvelle discussion, exporter,
  basculer sidebar, thème clair/sombre, densité), navigation (projets,
  personnaliser, journal), skills (source `chargerSkills()` déjà prête), outils
  MCP (`insererAppelMcp`), fichiers de la conversation.
- **Elle répare au passage le journal orphelin** : « Ouvrir le journal » devient
  une entrée de la palette.
- Découverte des raccourcis : chaque entrée affiche son raccourci ; la palette
  devient la documentation vivante de l'app.
- Implementation : un overlay + un input + un index pondéré (match de titre,
  puis de contenu) ; aucun besoin de framework, un module `palette.js`.

## 2. Composer — la pièce la plus utilisée, la plus à retravailler — P1

- **Auto-hauteur visible** : la carte grandit avec le texte (jusqu'à ~10 lignes,
  puis défilement interne). Le miroir `saisie-mirror` fait déjà la mesure — il
  suffit d'arrêter de fixer `height: 30px` et de laisser `min-height` piloter.
- **Barre d'outils du composeur** réorganisée en deux rangs quand la carte est
  grande : rang 1 = texte, rang 2 = pièces jointes + réglages + envoyer. Le
  pied actuel (`composeur-pied`, avertissement flottant + 3 boutons) est le
  point le plus brouillon de la page.
- **Compteur contextualisé** : au lieu de « 0 / 8000 » flottant au-dessus à
  droite (invisible sauf hover), l'afficher sous la carte seulement quand
  > 80 %, avec teinte `--danger` au-delà (le jeton `--contexte-saturation`
  existe déjà pour ce langage d'alerte).
- **Pastille du skill actif** : bonne idée déjà présente — la rendre
  supprimable d'un clic (x) et visible même quand la carte est repliée.
- **Jetons de saisie** : mise en forme légère du miroir (`**gras**`,
  `code`) pendant la frappe — le miroir existe, il n'affiche que la hauteur.
- **Drag & drop partout** : le dépôt de fichier ne marche probablement que sur
  la liste ; cible = toute la fenêtre, avec un voile « Déposez pour joindre ».
- **Coller une image** depuis le presse-papiers (event `paste`) → chip avec
  vignette (le chemin `file-chip-image` existe déjà).

## 3. Fil de discussion — lecture et maîtrise — P1/P2

- **Barre d'actions par message** (P2) : au survol/focus, une rangée
  Copier · Régénérer · **Éditer** · Citer remplace la seule pastille copier.
  Éditer un message utilisateur = re-générer à partir de là (branchement) —
  c'est le gain d'agentivité le plus demandé sur tous les produits du genre.
- **Rappel de position** (P1) : quand l'utilisateur a défilé vers le haut
  pendant un flux, une pastille fixe « ↓ 3 nouveaux messages / Revenir en bas »
  (style `.plan-tete`, même grammaire visuelle). L'observateur de « pastille
  nouvelle réponse » existe déjà (comptage bulles IA) — il faut le brancher
  sur un ancrage visuel, plus seulement un badge.
- **Ancres de fil** (P3) : une ligne de temps latérale fine (points = tours)
  ; chaque point = saut au tour. Utile pour les conversations très longues,
  sans rien coûter en décoration (des points, pas des vignettes).
- **Méta de flux** (P1) : pendant la génération, afficher près du curseur
  `modèle · tokens/s · temps` (les données existent dans le journal de
  latence) ; après, une ligne discrète sous la bulle. L'information « le
  modèle travaille » passe du mystique (point pulsé) au chiffré.
- **Erreurs actionnables** (P1) : une erreur d'API rendue dans la bulle doit
  porter un bouton « Réessayer » (re-post du même payload, déjà conservé dans
  les traces ring 200) et « Copier le diagnostic ». Fini l'erreur en texte mort.
- **`content-visibility: auto` sur `.row`** (P1, perf pure) : un fil de 200
  tours ne peint que ce qui est visible. Zéro changement de structure, une
  ligne de CSS + `contain-intrinsic-size`.
- **Recherche dans le fil ouvert** (P2) : Ctrl+F natif est aveugle au DOM
  virtuel ; un `Ctrl+Shift+F` scoping conversation, surlignage des matches,
  navigation ↓↑.

## 4. Barre latérale — orientation — P1/P2

- **Groupes de dates** (P1) : « Épinglées · Aujourd'hui · Hier · 7 jours ·
  Plus ancien » comme entêtes de section non-décoratives (uppercase 0.72rem,
  le style `side-bloc-titre` existe). `trierPourAffichage()` a déjà l'ordre ;
  il manque le rendu groupé.
- **Cibles 44 px** (P1, a11y) : toutes les actions de ligne passent à
  `min-height: 44px` sur pointeur tactile (media `(pointer: coarse)`), restent
  compactes au pointeur fin.
- **Glisser vers un projet** (P3) : une conversation se dépose sur une entrée
  de la vue Projets.Feedback : la ligne suit le doigt, la cible s'illumine
  (bordure `--primaire`, pas de couleur ajoutée).
- **Multi-sélection** (P3) : maj+clic pour exporter/archiver/supprimer en lot.
  Le panneau `convo-actions` devient une barre d'actions contextuelle flottante.
- **Compteur de non-lus par conversation** (P2) : les réponses arrivées pendant
  qu'une autre discussion était ouverte (les 21 « pastille nouvelle réponse »
  comptent déjà) s'affichent comme un point sur la ligne.

## 5. HUDs (plan, navigateur, interpréteur) — cohérence — P2

Les trois HUD partagent la même coquille mais pas la même grammaire :

- **Une seule coquille HUD** (P2) : même gabarit d'en-tête (icône, titre,
  actions, fermeture), même bord redimensionnable, même mémorisation de
  largeur par HUD (localStorage). Aujourd'hui `hud-navigateur` et
  `interpreteur` divergent (barres d'outils différentes, comportements Esc
  différents).
- **Plan interactif** (P2) : chaque étape du plan devient cliquable pour
  « sauter à la partie du fil correspondante » (ancres posées au rendu) ;
  l'utilisateur peut cocher une étape terminée à la main (le suivi « 2/5 »
  reflète la réalité, pas seulement ce que le modèle déclare).
- **Interpréteur** (P2) : numéros de ligne + coloration dans la textarea
  (superposer un `<pre>` miroir, la même technique que `saisie-mirror`) ;
  bouton « Ouvrir dans un onglet » (blob URL) ; capture de la console dans
  un panneau sous le rendu (les erreurs iframe sont actuellement invisibles).
- **Navigateur** (P3) : onglets de pages, bouton capture d'écran vers le
  composeur (le chemin d'injection d'image existe côté fichiers).

## 6. Réglages & compte — transparence — P1/P2

- **Le bouton triple (modèle · effort · température) est un bon compresseur,
  mais illisible avant clic** : passer à un affichage avec libellés cours
  (« auto · max · 0.6 ») ET icônes dédiées, ou libeller au survol. Idéalement,
  chaque segment est directement cliquable pour n'ouvrir que sa liste.
- **Coût visible** (P1) : dans le HUD réglages, chaque option d'effort affiche
  un descriptif d'une ligne (« plus lent, plus réfléchi »). La température
  affiche son usage (« 0 = déterministe »). L'utilisateur cesse de cliquer au
  hasard.
- **Budget de contexte segmenté** (P1) : le HUD `#hud-contexte` devient une
  barre unique à segments — système / historique / fichiers / marge de sortie
  (données présentes dans `usage` des traces). Seuil 90 % = teinte
  `--contexte-saturation` déjà définie. Message d'action quand saturé :
  « Résumer la discussion » (P3, nécessite un appel modèle).
- **Préférences UI émergées** (P2) : densité (le mécanisme `--dens` +
  `compact-density` existe mais n'a probablement pas d'UI), taille de police
  (root font-size en 3 crans), thème (avec prévisualisation au survol avant
  application). Un seul panneau « Apparence ».
- **Réparer le socle des thèmes** (P1, dette) : déclarer les 8 `--fond-*` de
  surface et les jetons de code dans le bloc sombre inconditionnel pour
  supprimer le repli accidentel décrit en charte §2. C'est invisible mais ça
  sécurise toute évolution visuelle future.

## 7. Vidéos de l'interface — perception et polish — P2

- **Échelle typographique assumée** (P2) : aujourd'hui 0.68/0.70/0.72/0.78/
  0.80/0.82/0.85/0.875/0.9375/1/1.1rem coexistent. Ramener à 4 crans nommés
  (tokens `--fs-s/m/l/xl`) + `tabular-nums` généralisé sur les métadonnées
  temporelles (partiellement fait sur `.convo-h`).
- **Jetons de mouvement** (P2) : les durées (0.10s/0.12s/0.13s/0.15s/0.16s/
  0.18s/0.22s/0.24s) deviennent `--t-rapide/--t-courte/--t-panneau` + une
  courbe unique `--ease`. Zéro animation nouvelle — seulement des durées
  cohérentes — et `reduce-animation` continue de tout couper.
- **États vides utiles** (P2) : nouvelle discussion = un bloc centré discret
  (titre + 3 suggestions cliquables en texte, style `chip-skill`). C'est le
  seul moment où l'écran est vide : c'est là qu'on guide.
- **Hiérarchie du fil** (P2) : l'identité « qui parle » repose sur la position
  et la couleur de bulle. Ajouter un marqueur vertical discret (barre 2 px à
  gauche des bulles bot, `--texte-doux`) : le balayage visuel des longues
  réponses devient immédiat, sans couleur ajoutée.
- **Focus visible unifié** (P1) : outline 2px déjà défini — vérifier qu'aucun
  bouton custom ne l'écrase (`.convo-menu`, `.file-chip-remove`, etc.) et
  donner un focus-ring `--primaire` + offset homogène partout.

## 8. Clavier & accessibilité — P1

- **Aide raccourcis** (P1) : `?` ouvre une modale listant tous les
  raccourcis (donne sa raison d'être à Ctrl+K §1). Chaque raccourci présent
  dans le code doit y figurer — l'inventaire complet n'existe nulle part.
- **Échap hiérarchisé** (P1) : un seul gestionnaire global avec une pile
  (palette > modale > menu conversation > panneau MCP > menu skills > HUD
  navigateur > interpréteur). Aujourd'hui trois écouteurs indépendants se
  marchent dessus.
- **Liste de conversations navigable au clavier** (P2) : roving tabindex +
  `aria-current="true"` sur la ligne active + flèches ↑↓ (le pattern du menu
  skills existe, le réutiliser).
- **Annonce d'écran-lecteur sobre** (P2) : `#msgs` est `aria-live=polite` sur
  TOUT le log — un flux token par token est un enfer de synthèse vocale.
  Créer une région live séparée qui n'annonce que « réponse terminée » et les
  titres d'étape du plan.
- **Titre de page vivant** (P1, gratuit) : pendant un flux,
  `document.title = "(…) Athena"` ; terminé, rétablir. Le run continue en
  arrière-plan d'un autre onglet reste traçable.

## 9. Perçu & performance — P2

- **Virtualisation de la liste** (P3, seulement si les fils deviennent très
  longs malgré `content-visibility`) — garder le DOM réel pour la recherche
  native aussi longtemps que possible.
- **Pré-rendu du dernier tour** (P3) : à l'ouverture d'une conversation,
  peindre les 5 derniers tours avant le reste (le scroll ancres « être en
  bas » s'en trouve stabilisé).
- **hljs différé** (P2) : la coloration est synchrone au rendu de chaque
  bloc ; la passer en `requestIdleCallback` par lots (le vendor est déjà
  chargé avant, l'ordre des scripts n'a pas à changer).
- **Images jointes en lazy** — déjà fait (`loading=lazy`), conserver.

## 10. Idées différenciantes (P3, à challenger)

- **Variantes A/B** : régénérer une réponse SANS écraser — les deux bulles
  cohabitent avec un sélecteur ‹ 1/2 ›. L'arbre de messages devient possible
  (fork au niveau d'un message utilisateur).
- **Split view** : deux conversations côte à côte (ou conversation +
  interpréteur en split natif plutôt que HUD rétractable). Gros chantier
  layout, mais l'app devient un poste de travail.
- **Résumé de reprise** : à la réouverture d'une discussion restée inactive
  48 h, une carte « Où on en était » (3 puces extraites du plan persisté).
- **Export enrichi** : Markdown existe ; ajouter HTML autonome (fichier
  unique, styles embarqués, monochrome) et copie-image d'un bloc de code.
- **Partage = instantané lisible** : le bouton Partager génère un fichier HTML
  autonome à envoyer — la conversation vit hors de l'app, fidèle à la charte.

---

## 11. Priorisation — proposition de séquencement

| Vague | Contenu | Pourquoi d'abord |
|---|---|---|
| **1 — Fondations invisibles** | Socle tokens thèmes (§6), focus unifié (§7), jetons de mouvement (§7), cibles 44 px (§4), `content-visibility` (§3), titre vivant (§8) | Sécurise tout le reste ; aucun redesign visible mais toutes les évolutions s'appuient dessus |
| **2 — Les trois irritants quotidiens** | Composeur auto-hauteur + pied réorganisé (§2), rappel « revenir en bas » (§3), groupes de dates sidebar (§4) | Ce que l'utilisateur touche 100 fois par jour |
| **3 — Maîtrise** | Ctrl+K + aide `?` + pile Échap (§1, §8), méta de flux, erreurs actionnables, budget de contexte segmenté (§3, §6) | L'app passe d'« utilisable » à « maîtrisée » ; le journal redevient accessible |
| **4 — Profondeur** | Barre d'actions message + édition/branchement (§3), plan interactif, préférences UI émergées, HUDs unifiés (§3, §5, §6) | Les gains d'agentivité |
| **5 — Différenciation** | Variantes A/B, split view, résumé de reprise, exports, partage HTML (§10) | L'identité propre d'Athena |

## 12. Garde-fous transverses (rappel pour TOUTE idée retenue)

1. Conserver le contrat d'ids/classes des tests ; les nouveaux éléments
   prennent des ids sémantiques nouveaux.
2. Monochromie : toute nouvelle distinction d'état passe par la forme, la
   graisse ou la densité — pas par une couleur ajoutée.
3. Aucune animation décorative : chaque animation ajoutée signale un état
   (arrivée d'un message, changement de seuil, cible de dépôt).
4. Bump `?v=` epoch sur chaque fichier touché (`cache-manifest.json`).
5. Texte du modèle jamais injecté en HTML brut (échappement inchangé).
6. Les deux thèmes doivent être vérifiés après chaque retouche visuelle
   (le repli accidentel du sombre est réparé en vague 1, justement pour ça).
