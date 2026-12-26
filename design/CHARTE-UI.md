# Charte Graphique — Athéna (« Obsidian Minimal »)

Une charte volontairement courte, calme et lisible, pensée pour laisser l'espace respirer et mettre le contenu (conversation, code, fichiers, navigation) au premier plan.

---

## 1. Principes essentiels

1. **Un espace qui respire** : grandes zones sombres unies, marges généreuses, aucun empilement de cartes ou de bordures inutiles.
2. **Zéro rouge, zéro vert, zéro orange dans l’interface** : toute la structure repose sur des gris neutres profonds. Un seul accent bleu sobre (`#3b82f6`) est utilisé uniquement pour le focus clavier d’un champ actif.
3. **Zéro bouton ou info inutile** : pas de badges de statut bavards, pas de pieds de page décoratifs, pas de doublons d’actions. Si un élément n’est pas directement utile, on le retire.
4. **100 % icônes Lucide, 0 emoji** : traits fins (`1.6px` à `1.75px`), taille `14–16px`, toujours en gris doux (`#8e8e93`), passant au blanc doux (`#f4f4f5`) au survol.
5. **Listes plates plutôt que boîtes** : les menus, fichiers, sous-agents et tâches sont des lignes simples sur le fond, avec un léger survol (`#18181b`) et un séparateur par l’espace (`20–24px`) plutôt que par des traits.

---

## 2. Palette (Mode Sombre — défaut)

| Token | Valeur | Rôle |
| :--- | :--- | :--- |
| `--fond` | `#0a0a0b` | Fond principal (chat, code, main menu, navigateur) |
| `--sidebar` | `#0e0e10` | Barre latérale gauche & en-têtes |
| `--barre-onglets` | `#121214` | Barre d’onglets supérieure (`42px`) |
| `--surface-pilule` | `#1c1c20` | Onglet actif, champ de recherche, compteur discret |
| `--survol` | `#18181b` | Survol d’une ligne de liste ou d’un bouton icône |
| `--bord` | `rgba(255, 255, 255, 0.07)` | Séparation hairline très discrète |
| `--bord-fort` | `rgba(255, 255, 255, 0.13)` | Contour d’input ou de pop-over |
| `--focus` | `#3b82f6` | Anneau de focus sur champ de recherche / URL actif |
| `--texte` | `#f4f4f5` | Texte principal (titres, items actifs) |
| `--texte-doux` | `#a1a1aa` | Texte secondaire, éléments de liste |
| `--texte-muet` | `#71717a` | Labels de section, numéros de lignes, placeholders |

*Note : la coloration syntaxique du code conserve ses couleurs dédiées pour la lisibilité du code source, sans jamais déborder sur l’interface.*

---

## 3. Typographie & Rythme

- **Interface** : `Inter`, system-ui, sans-serif
  - Titre de section : `12px`, `Medium (500)`, `--texte-muet`
  - Item de liste / action : `13.5px`, `Regular (400)`, `--texte` / `--texte-doux`
  - Onglet / fil d’Ariane : `12.5px`, `Medium (500)`
- **Code & Terminal** : `JetBrains Mono` / `SF Mono` / `Consolas`, `13px`, interligne `1.6`, `tabular-nums`.
- **Rayons** :
  - `999px` (pill) : barre de recherche principale, onglet actif, petits compteurs (`2`, `12`).
  - `8px` : lignes au survol, boutons icônes, menus.
  - `12px` : panneaux flottants, cartes de code.
- **Espacements** :
  - Hauteur barre d’onglets : `42px`
  - Hauteur ligne de liste : `36px` (`padding: 0 10px`, `gap: 10px` icône ↔ texte)
  - Écart entre sections dans le Main Menu : `24px`

---

## 4. Anatomie de la Sidebar Droite (4 vues)

1. **Barre d’onglets haute (`42px`)**
   - Onglets ouverts en pilules discrètes (`main.js`, `Terminal`, `Navigateur`) + bouton rond `+` pour ouvrir le **Main Menu**.
   - À droite : bouton fermer la sidebar (rien de superflu).
2. **Main Menu (`+`)**
   - Barre de recherche pill en haut : `Rechercher ou saisir une URL` (contour focus bleu discret).
   - Actions principales en liste plate : `Ouvrir un fichier`, `Terminal`, `Navigateur`.
   - Section **`Sous-agents`** + compteur gris discret : liste plate des agents lancés.
   - Section **`Tâches en arrière-plan`** + compteur gris discret : liste plate des commandes/tâches récentes + `Tout afficher`.
3. **Explorateur de fichiers**
   - En-tête sur 1 ligne : badge `Fichiers` + champ `Rechercher des fichiers…`.
   - Label `Fichiers récents` + liste plate aérée (icône fichier + nom), clic = ouvre le fichier dans un onglet Code.
4. **Vue Code d’un fichier**
   - Fil d’Ariane sobre (`Athena › docs › chat-demo.js`) + bouton `Copier` discret à droite.
   - Code source plein espace sur `#0a0a0b` avec numéros de lignes gris discrets à gauche.
5. **Navigateur**
   - Barre unique ultra-fine : `←` `→` `⟳`, champ URL pill pleine largeur, icône `Ouvrir dans un onglet`.
   - Contenu plein espace dessous, zéro bannière ni badge superflu.
