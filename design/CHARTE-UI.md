# Charte Graphique Complète — Athéna (« Obsidian Minimal »)

Référence unique et obligatoire pour **toute l’interface d’Athéna sans exception** : barre latérale gauche, fil de discussion, réflexion, terminal, blocs de code, composeur, modale paramètres, explorateur de fichiers flottant et barre latérale droite.

---

## 1. Philosophie & Règles Non-Négociables

1. **Espace respirable avant tout** : aucune densité étouffante, aucune carte imbriquée inutile, aucune bordure décorative superflue. La séparation se fait par l’espace (`16px` à `24px`) et par des filets hairline discrets (`rgba(255,255,255,0.07)`).
2. **Zéro rouge, zéro vert, zéro orange dans l’UI** : aucune pastille verte « OK », aucune barre de progression verte, aucun badge d’erreur rouge criard, aucun bouton destructeur rouge dans le chrome. Toute l’interface vit dans une gamme neutre **Obsidian / Zinc**.
   - **Seule couleur d’accent autorisée dans le chrome** : bleu focus discret `#3b82f6` uniquement sur l’anneau de focus actif d’une barre de recherche ou d’URL.
   - **Seules exceptions hors chrome** : la coloration syntaxique du code source (`hljs`) et la grille de répartition du contexte (`Context Panel`).
3. **Zéro bruit, zéro bouton redondant** :
   - Aucun badge technique (`Stack OK · 0 ms`, `Appel « modèle »…`, `Actions terminées 2/2`, notes de pied de page).
   - Aucun bouton manuel `Exécuter` ou `Lire` sur les blocs outils : **ce sont les modèles qui exécutent les commandes**, pas l’utilisateur.
4. **100 % icônes Lucide, 0 emoji** :
   - Trait fin `stroke-width: 1.65` à `1.75`, `stroke-linecap: round`, `stroke-linejoin: round`.
   - Tailles fixes : `13px` (onglets/badges), `14px` (boutons icônes), `15px` (listes & navigation), `16px` (en-têtes).
   - Couleur au repos : `--texte-muet` (`#71717a`) ; au survol / actif : `--texte` (`#f4f4f5`).

---

## 2. Tokens de Couleurs

### 2.1 Mode Sombre (Défaut — Obsidian Minimal)

| Token CSS | Valeur | Surface / Usage strict |
| :--- | :--- | :--- |
| `--terminal-bg` | `#000000` | Fond pur des terminaux (sidebar & inline chat) |
| `--fond` | `#0a0a0b` | Canvas principal (chat, code viewer, main menu, navigateur) |
| `--sidebar` | `#0e0e10` | Sidebar gauche, en-têtes de panneaux, breadcrumbs |
| `--barre-onglets` | `#121214` | Barre d’onglets haute de la sidebar droite (`44px`) |
| `--carte` | `#141416` | Modales, explorateur flottant, composeur, popovers |
| `--carte-doux` | `#1c1c20` | Survol de ligne de liste, compteurs pilules, champs neutres |
| `--carte-survol` | `#242429` | Onglet actif, item sélectionné, bouton icône actif |
| `--bord` | `rgba(255, 255, 255, 0.07)` | Séparation hairline standard |
| `--bord-fort` | `rgba(255, 255, 255, 0.13)` | Contour de modale, composeur, overlay flottant |
| `--focus` | `#3b82f6` | Focus clavier sur barre de recherche / URL (`box-shadow: 0 0 0 3px rgba(59,130,246,0.18)`) |
| `--texte` | `#f4f4f5` | Texte principal, titres, commandes, onglet actif |
| `--texte-doux` | `#a1a1aa` | Texte secondaire, éléments de liste, sorties terminal |
| `--texte-muet` | `#71717a` | Labels de section, numéros de lignes, placeholders, icônes au repos |
| `--primaire` | `#f4f4f5` | Action primaire unique (bouton Envoyer, Enregistrer) |
| `--sur-primaire` | `#09090b` | Texte/icône sur action primaire |

### 2.2 Mode Clair (Secondaire)

| Token CSS | Valeur | Usage |
| :--- | :--- | :--- |
| `--fond` | `#ffffff` | Canvas principal |
| `--sidebar` | `#fafafa` | Sidebars & en-têtes |
| `--carte` | `#ffffff` | Modales, composeur, popovers |
| `--carte-doux` | `#f4f4f5` | Survols & pilules neutres |
| `--carte-survol` | `#e4e4e7` | Item actif |
| `--bord` | `#e4e4e7` | Hairline |
| `--bord-fort` | `#d4d4d8` | Contours |
| `--texte` | `#09090b` | Texte principal |
| `--texte-doux` | `#52525b` | Texte secondaire |
| `--texte-muet` | `#71717a` | Labels & numéros de lignes |

---

## 3. Typographie & Échelle

- **Police UI** : `"Inter", system-ui, -apple-system, "Segoe UI", sans-serif` (`-webkit-font-smoothing: antialiased`).
- **Police Code & Terminal** : `"JetBrains Mono", ui-monospace, "SF Mono", Menlo, Consolas, monospace` + `font-variant-numeric: tabular-nums`.

| Niveau | Taille | Graisse | Interligne | Usage |
| :--- | :--- | :--- | :--- | :--- |
| Titre de vue / modale | `16px` (`1rem`) | `600` | `1.35` | En-tête de section Paramètres, titre de page |
| Message chat | `15px` (`0.94rem`) | `400` | `1.65` | Corps des réponses et messages utilisateur |
| Item de liste / action | `13.5px` (`0.85rem`) | `400` | `1.4` | Main Menu, Explorateur, Sidebar gauche |
| Onglet / contrôle | `12.5px` (`0.78rem`) | `500` | `1.2` | Onglets, boutons de barre, breadcrumb |
| Label de section | `12px` (`0.75rem`) | `500` | `1.2` | `Sous-agents`, `Tâches en arrière-plan`, `Fichiers récents` |
| Code / Terminal | `13px` (`0.82rem`) | `400` | `1.62` | Vue Code, blocs code, terminal PowerShell |
| Compteur / badge | `11px` (`0.70rem`) | `500` | `1` | Compteurs neutres (`2`, `50`), numéros de lignes |

---

## 4. Grille d’Espacement, Rayons & Couches (Z-Index)

### 4.1 Espacements (base 4 px)
- `4px` : micro-écart (icône ↔ compteur, onglets)
- `8px` : écart standard entre boutons ou lignes d’une même liste
- `12px` : padding interne des lignes / barres d’en-tête
- `16px`–`20px` : marges de panneau et padding du fil de discussion
- `24px`–`32px` : séparation entre sections dans le Main Menu et entre messages du chat

### 4.2 Rayons de bordure
- `6px` : badges `<kbd>`, micro-boutons fermer onglet
- `8px` : lignes de liste au survol, boutons icônes, onglets actifs, bouton Envoyer (`28×28`)
- `10px` : blocs de code, terminaux inline
- `12px`–`14px` : explorateur flottant, popovers, cartes de réglages
- `16px`–`18px` : modale Paramètres, composeur 2 zones
- `999px` (pill) : barre de recherche principale, champ URL navigateur, compteurs, switches

### 4.3 Hiérarchie Z-Index
- `10` : Sidebar gauche
- `30` : Popovers du composeur (Modèle, Effort, Contexte)
- `50` : Sidebar droite dockée
- `90` : Modale Paramètres (BoardUI)
- `95` : Explorateur de fichiers flottant (`#panneau-fichiers`)
- `100` : Boîtes de dialogue système

---

## 5. Règles d’Interaction & Défilement

- **Défilement du chat (`#msgs`)** : conteneur unique scrollable (`overflow-y: auto; overscroll-behavior: contain; overflow-anchor: none`), parent `.chat-shell` strictement borné (`min-height: 0; overflow: hidden`).
- **Auto-scroll respectueux** : dès que l’utilisateur remonte manuellement dans la conversation, le défilement automatique se met en pause et ne force jamais le retour en bas. Il reprend uniquement quand l’utilisateur revient en bas ou envoie un nouveau message.
- **Clavier** : `Échap` ferme toujours la couche supérieure active (Explorateur flottant → Modale Paramètres → Popovers → Sidebar droite).
- **Transitions** : `120ms–160ms ease` (courtes et silencieuses), désactivées si `prefers-reduced-motion: reduce`.

---

## 6. Spécification Composant par Composant

### 6.1 Sidebar Gauche (`260px`)
- En-tête minimal : texte `Athéna` uniquement (aucun logo encadré).
- Bouton `Nouvelle discussion`, liens `Projets` et `Paramètres`.
- Liste `Récents` : titres alignés à gauche (`text-align: left`), **aucun horodatage**, menu `…` discret au survol.
- Pied : avatar initial + nom utilisateur seul (aucun sous-titre superflu).

### 6.2 Fil de Discussion, Réflexion & Commandes
- **Colonne centrée** (`max-width: 780px`), espacement `24px` entre messages.
- **Réflexion** : déclencheur minimal 1 ligne (`[spinner 8 rayons / icône brain]` + `Réflexion` / `Réfléchi pendant X s` + chevron). Dépliée : uniquement le texte de pensée sur filet vertical discret (aucune ligne technique `Appel « modèle »…`).
- **Terminal inline (`.sh-term`)** : fond noir pur `#000000`, en-tête sobre (`Terminal` + commande + bouton `Copier` + chevron), prompt `PS> `, sortie blanche/grise lisible. **Aucun bouton `Exécuter` / `Lire` manuel, aucune couleur rouge ou verte.**
- **Blocs de code (`.ui-code`)** : fond sombre `#0a0a0b`, en-tête langage + `Copier` + `Wrap`, gouttière de numéros de lignes sticky à gauche.

### 6.3 Composeur (2 zones, sans trait séparateur)
- Carte arrondie (`18px`), fond `--carte`, bordure `--bord-fort`.
- **Zone haute** : `textarea` pleine largeur respirable (`padding: 13px 16px 8px`).
- **Zone basse** (sans `border-top`) : `+` joindre, sélecteur **Modèle** (avec recherche), sélecteur **Effort** (séparé, masqué si non supporté), compteur **Contexte** unifié (`2,1k/1M`) à gauche ; bouton **Envoyer** compact (`28×28 px`, `border-radius: 8px`) à droite.

### 6.4 Sidebar Droite (« Obsidian Minimal »)
- **Barre d’onglets haute (`44px`)** : onglets ouverts en pilules (`fichier`, `Terminal`, `Navigateur`) + bouton rond `+` (Main Menu) + croix fermer à droite.
- **Main Menu (`+`)** : fond `#0a0a0b`, padding large (`34px 26px`), barre pill `Rechercher ou saisir une URL` (focus bleu `#3b82f6`), liste plate (`Ouvrir un fichier`, `Terminal`, `Navigateur`), sections `Sous-agents` et `Tâches en arrière-plan` avec compteurs neutres.
- **Explorateur de fichiers (Superposition flottante)** : centré en overlay (`width: min(580px, 92vw)`, `top: 16vh`, fond `#141416`, voile flouté), barre `Fichiers` + recherche, `Fichiers récents` en liste plate, clic = ferme l’overlay et ouvre le fichier en onglet **Vue Code**.
- **Vue Code d’un fichier** : fil d’Ariane sur 1 ligne (`Athena › docs › …`) + `Copier` à droite, code plein espace `#0a0a0b` avec numéros de lignes.
- **Terminal (`#000000`)** : fond noir pur, en-tête chemin shell (`C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe`), texte monospace blanc `#f4f4f5`, prompt `PS>` en bas.
- **Navigateur** : barre unique ultra-fine (`← → ⟳`, URL pill, ouvrir externe), contenu plein espace dessous, zéro bannière ni badge.

### 6.5 Modale Paramètres (BoardUI)
- Modale centrée (`840×620 px`, voile flouté), sidebar gauche (`224px`) avec recherche et groupes (`Général`, `Modèles & accès`, `Avancé`), panneau droit avec en-tête fixe, cartes de réglages aérées, switches pilules monochromes, gestionnaire de clés API synchronisé sur `athena_api_keys` et raccourcis `<kbd>`.
