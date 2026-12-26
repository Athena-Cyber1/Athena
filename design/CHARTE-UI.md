# Charte Graphique Officielle v2.0 — Athéna (« Obsidian Minimal »)

Référence unique et obligatoire pour **toute l’interface d’Athéna sans exception** (Web & Desktop Rust/Tauri v2, mode Sombre et mode Clair) : barre latérale gauche, fil de discussion, réflexion, terminal PTY, blocs de code, composeur pill, barre contextuelle basse, popovers, modale Paramètres, explorateur de fichiers flottant et barre latérale droite.

---

## 1. Philosophie & Règles Non-Négociables

1. **Espace respirable avant tout** : aucune densité étouffante, aucune carte imbriquée inutile, aucune bordure décorative superflue. La séparation se fait par l’espace (`16px`–`24px`) et par des filets hairline (`var(--bord)`).
2. **Parité stricte Sombre / Clair — Zéro couleur en dur hors `:root`** :
   - **Interdiction formelle** d’écrire un hex sombre (`#000`, `#141416`, `#232327`, `rgba(255,255,255,...)`) en dehors des blocs `:root, html[data-theme="dark"]` et `html[data-theme="light"]`.
   - Chaque surface (popovers, explorateur, terminal, sliders, radios, modales) consomme exclusivement des tokens sémantiques CSS.
3. **Zéro rouge, zéro vert, zéro orange dans le chrome** :
   - Toute l’interface vit dans une gamme neutre **Obsidian / Zinc**.
   - **Seule couleur d’accent autorisée dans le chrome** : bleu focus discret `#3b82f6` sur la radio active du sélecteur de modèle et l’anneau de focus actif.
   - **Seules exceptions hors chrome** : coloration syntaxique du code (`hljs`), coloration ANSI des sorties terminal et jauge de saturation du Context Panel.
4. **Zéro chevauchement, zéro débordement d’écran** :
   - **Exclusion mutuelle des popovers** : ouvrir un popover (`Modèle/Effort`, `Dossiers`, `Git`, `Contexte`, `Compte`) ferme automatiquement tous les autres.
   - **Clamp viewport automatique** : aucun popover ne peut sortir du cadre visible (`margin >= 10px` sur les 4 bords, même sur l’écran d’accueil centré).
5. **100 % icônes Lucide, 0 emoji** :
   - Trait fin `stroke-width: 1.65–1.75`, `stroke-linecap: round`, `stroke-linejoin: round`.
   - Tailles fixes : `13px` (onglets/badges), `14px` (boutons icônes), `15px` (listes), `16px` (en-têtes).

---

## 2. Tokens Sémantiques (Parité Dark & Light)

| Token CSS | Mode Sombre (Défaut) | Mode Clair | Usage strict |
| :--- | :--- | :--- | :--- |
| `--fond` | `#09090b` | `#ffffff` | Canvas principal (chat, vue code, main menu, navigateur) |
| `--sidebar` | `#0f0f12` | `#fafafa` | Sidebar gauche, en-têtes, breadcrumbs |
| `--carte` | `#141417` | `#ffffff` | Composeur, popovers, modales, explorateur flottant |
| `--carte-doux` | `#1c1c21` | `#f4f4f5` | Survols doux, badges neutres, champs secondaires |
| `--carte-survol` | `#27272a` | `#e4e4e7` | Item actif, onglet actif, bouton survolé |
| `--bord` | `rgba(255,255,255,0.08)` | `#e4e4e7` | Filet hairline standard |
| `--bord-fort` | `rgba(255,255,255,0.15)` | `#d4d4d8` | Contours de popovers, modales et composeur |
| `--texte` | `#fafafa` | `#09090b` | Texte principal, titres, commandes |
| `--texte-doux` | `#a1a1aa` | `#52525b` | Texte secondaire, items de liste |
| `--texte-muet` | `#71717a` | `#71717a` | Labels, placeholders, numéros de ligne |
| `--primaire` | `#fafafa` | `#18181b` | Action primaire unique (Envoyer, Enregistrer) |
| `--sur-primaire` | `#09090b` | `#fafafa` | Icône/texte sur action primaire |
| `--terminal-bg` | `#000000` | `#f4f4f5` | Fond des terminaux (sidebar PTY & inline chat) |
| `--terminal-texte` | `#f4f4f5` | `#09090b` | Texte et prompt du terminal |
| `--terminal-bord` | `rgba(255,255,255,0.08)` | `#e4e4e7` | Séparations internes du terminal |
| `--slider-track` | `#1b1b1f` | `#e4e4e7` | Piste du slider d’effort glissable |
| `--slider-fill` | `#2c2c33` | `#d4d4d8` | Remplissage actif du slider d’effort |
| `--slider-thumb` | `#f4f4f6` | `#ffffff` | Poignée du slider d’effort |
| `--slider-tick` | `rgba(255,255,255,0.28)` | `rgba(9,9,11,0.24)` | Repères d’effort |
| `--radio-bord` | `rgba(255,255,255,0.28)` | `rgba(9,9,11,0.28)` | Contour radio au repos (Modèle) |
| `--overlay-voile` | `rgba(0,0,0,0.56)` | `rgba(9,9,11,0.36)` | Voile des modales |
| `--overlay-explorateur` | `rgba(0,0,0,0.35)` | `rgba(9,9,11,0.18)` | Voile de l’explorateur de fichiers (sans flou) |

---

## 3. Typographie & Échelle

- **Police UI** : `"Inter", system-ui, -apple-system, "Segoe UI", sans-serif` (`-webkit-font-smoothing: antialiased`).
- **Police Code & Terminal** : `ui-monospace, "SF Mono", Menlo, Consolas, monospace` + `font-variant-numeric: tabular-nums`.

| Niveau | Taille | Graisse | Interligne | Usage |
| :--- | :--- | :--- | :--- | :--- |
| Titre de vue / modale | `16px` (`1rem`) | `600` | `1.35` | En-tête de section, titre de modale |
| Message chat | `15px` (`0.94rem`) | `400` | `1.65` | Corps des réponses et messages |
| Item de liste / action | `13.5px` (`0.85rem`) | `400` | `1.4` | Main Menu, Explorateur, Popovers |
| Onglet / contrôle | `12.5px` (`0.78rem`) | `500` | `1.2` | Onglets, pilules barre basse, breadcrumb |
| Label de section | `12px` (`0.75rem`) | `500` | `1.2` | `Sous-agents`, `Tâches en arrière-plan` |
| Code / Terminal | `13px` (`0.82rem`) | `400` | `1.62` | Vue Code, blocs code, Terminal PTY |
| Compteur / badge | `11px` (`0.70rem`) | `500` | `1` | Compteurs neutres, badge Git |

---

## 4. Grille d’Espacement, Rayons & Hiérarchie Z-Index

### 4.1 Hiérarchie Z-Index Stricte (unique source de vérité)
| Token | Valeur | Couche |
| :--- | :---: | :--- |
| `--z-base` | `0` | Flux principal |
| `--z-dans` | `1` | Gouttières sticky de code |
| `--z-collant` | `10` | En-tête chat & sidebar gauche |
| `--z-pastille` | `20` | Bouton retour en bas |
| `--z-sidebar-mob` | `40` | Sidebar mobile |
| `--z-hud` | `50` | Sidebar droite dockée |
| `--z-menu` | `65` | Tous les popovers & menus (`Modèle/Effort`, `Dossiers`, `Git`, `Contexte`, `Compte`) |
| `--z-voile` | `75` | Voiles de fond |
| `--z-modale` | `85` | Explorateur de fichiers flottant, Modale Paramètres, Modales `ATHENA.md` & Orchestrateur |
| `--z-toast` | `100` | Notifications toast |

### 4.2 Défilement & Mouvement
- `#msgs` utilise `overflow-y: auto; overscroll-behavior: contain; overflow-anchor: auto;` sans `content-visibility: auto` sur `.row` (zéro saut au défilement vers le haut).
- Transitions fluides `140ms–200ms cubic-bezier(0.22, 1, 0.36, 1)`, automatiquement désactivées si `prefers-reduced-motion: reduce`.

---

## 5. Composants Clés

- **Composeur Pill** : barre pilule unifiée (`+` joindre, champ centré verticalement, sélecteur unifié **Modèle + Effort** avec radio circulaire bleu + slider d’effort glissable, bouton Envoyer rond).
- **Barre contextuelle basse** : `⎇ Branche Git` (avec compteur + diff en 1 clic) + `📁 Dossier local` (popover + Explorateur natif) à gauche ; compteur **Contexte** à droite.
- **Sidebar Droite** : onglets ouverts + `+` Main Menu (`Ouvrir un fichier`, `Terminal PTY`, `Navigateur`, `Mémoire ATHENA.md`, `Sous-agents`, `Tâches en arrière-plan`).
- **Navigateur** : WebView2 natif 60+ FPS en mode Desktop Rust, Playwright Chromium en mode Web local, protection anti-récursion (impossible d’ouvrir Athéna dans son propre iframe).
- **Explorateur de fichiers** : superposition centrée sans flou arrière (`var(--carte)` + `var(--overlay-explorateur)`).
