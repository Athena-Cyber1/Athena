# Charte UI — Athéna v3 (« Monochrome Zinc »)

Design system unifié d'Athéna, inspiré de **shadcn/ui (AI Elements)** et **AffectUI**, conçu pour les interfaces agentiques de code et d'analyse longue durée.

---

## 1. Principes fondateurs
1. **Zéro orange, zéro couleur décorative** : interface strictement monochrome (gamme Zinc / Neutral). La couleur est réservée exclusivement aux **données** (waffle grid de contexte, diff `+N`/`-M`, coloration syntaxique) et aux **statuts sémantiques** (succès, alerte, erreur).
2. **Zéro emoji, 100 % Lucide** : toutes les icônes proviennent exclusivement de [lucide.dev/icons](https://lucide.dev/icons) (`viewBox="0 0 24 24"`, `fill="none"`, `stroke="currentColor"`, `stroke-width="1.75"`, `stroke-linecap="round"`, `stroke-linejoin="round"`). Tailles standardisées : `13px` (badges), `14px` (outils/actions), `15–16px` (navigation).
3. **Densité calme & lisibilité** : aucune info superflue, aucune boîte imbriquée inutile, aucun texte d'aide redondant. Les traces d'outils restent sur **1 ligne** au repos et se déplient au clic.
4. **Feedback temps réel déterministe** : chaque phase du modèle (réflexion, lecture, écriture, patch, exécution shell/sandbox) a son état exact (`running` / `done` / `error`) qui se fige dès la fin de sa phase.

---

## 2. Palette & Tokens CSS

| Rôle | Sombre (défaut) | Clair | Usage |
| :--- | :--- | :--- | :--- |
| `--fond` | `#09090b` | `#ffffff` | Fond principal (canvas) |
| `--sidebar` | `#0f0f12` | `#fafafa` | Barre latérale |
| `--carte` | `#141417` | `#ffffff` | Cartes, popovers, panels |
| `--carte-doux` | `#1c1c21` | `#f4f4f5` | Survol subtil, pills neutres |
| `--carte-survol` | `#27272a` | `#e4e4e7` | Survol actif |
| `--bord` | `rgba(255,255,255,0.08)` | `#e4e4e7` | Hairline par défaut |
| `--bord-fort` | `rgba(255,255,255,0.15)` | `#d4d4d8` | Bordures d'inputs et cartes focus |
| `--texte` | `#fafafa` | `#09090b` | Texte principal |
| `--texte-doux` | `#a1a1aa` | `#52525b` | Texte secondaire |
| `--texte-muet` | `#71717a` | `#71717a` | Labels discrets, métadonnées |
| `--primaire` | `#fafafa` | `#18181b` | Action primaire (bouton Envoyer, actif) |
| `--sur-primaire` | `#09090b` | `#fafafa` | Texte/icône sur action primaire |
| `--marque` | `#e4e4e7` | `#18181b` | Accent neutre (focus, actif, spinner) |

### Couleurs de données & statuts (usage strict)
- **Succès / Ajouts diff** : `#4ade80` (sombre) / `#16a34a` (clair)
- **Alerte / Saturation 75–89 %** : `#facc15` sur fond `rgba(250,204,21,0.14)`
- **Erreur / Suppressions diff / ≥ 90 %** : `#f87171` (sombre) / `#dc2626` (clair)
- **Catégories Context Window (waffle grid)** :
  - Prompt système : `#38bdf8`
  - Outils : `#3b82f6`
  - Fichiers : `#3b5998`
  - Conversation : `#c084fc`
  - Mémoire : `#4ade80`
  - Libre : `#27272a` (sombre) / `#e4e4e7` (clair)

---

## 3. Typographie, Rayons & Espacements
- **UI** : `"Inter", system-ui, -apple-system, sans-serif` (`-webkit-font-smoothing: antialiased`)
- **Code / Terminal / Métriques** : `ui-monospace, "SF Mono", Menlo, Consolas, monospace` + `font-variant-numeric: tabular-nums` sur tous les compteurs et durées.
- **Rayons** : `--rayon-s: 8px` (boutons, pills, inputs), `--rayon: 12px` (cartes, code blocks, terminaux, context panel), `--rayon-l: 20px` (composeur).
- **Transitions** : `cubic-bezier(0.22, 1, 0.36, 1)` (`140ms–260ms`), respect strict de `prefers-reduced-motion`.

---

## 4. Composants standards

1. **Context Panel (`#hud-contexte`)** : header `Fenêtre de contexte` + pill modèle active, grosse métrique `X sur Y tokens` + badge `%`, grille waffle `6 × 36` (216 micro-tuiles proportionnelles), et 5 lignes de répartition (Prompt système, Outils, Fichiers, Conversation avec action `Compacter`, Mémoire).
2. **Thinking Loader (`.ui-tl`)** *(AffectUI)* : spinner 8 rayons + libellé shimmer qui glisse entre phases (`Réflexion`, `Écrit…`, `Lit…`) et bascule en coche Lucide + durée figée (`Réfléchi pendant X s`) dès que le modèle cesse de réfléchir.
3. **Reasoning (`.sh-reasoning`)** *(shadcn AI Elements)* : trigger minimaliste sur 1 ligne (`Thinking Loader` + chevron), auto-replié dès le premier jeton de réponse, contenu de pensée dans un filet vertical discret (`border-left: 2px solid var(--bord)`).
4. **Terminal (`.sh-terminal`)** *(shadcn AI Elements)* : trace 1-ligne `[icône terminal]` + commande monospace + badge code retour (`0` / `code N`) + chevron ; au clic, déplie une fenêtre terminal sombre (`#09090b`) avec header copier/relancer et sortie `stdout`/`stderr`.
5. **Attachment (`.sh-attachment`)** *(shadcn)* : carte/pill compacte pour les pièces jointes (composeur & fil) avec vignette image ou icône Lucide typée par extension, nom tronqué, taille en gris doux et bouton supprimer `x`.
6. **Code Block (`.ui-code`)** *(shadcn + AffectUI)* : tray neutre + carte interne sombre `#0d0d0d` (clair `#f6f6f6`), en-tête nom/langage + bouton copier blur-morph `copy` → `check`, gouttière de numéros de lignes sticky à gauche (`tabular-nums`, non sélectionnable), coloration WCAG AA 141/141.
7. **Progress Tracker (`.ui-progress`) & Button (`.ui-button`)** *(AffectUI)* : suivi live des actions fichiers/lecture/exécution avec barre animée et coches Lucide, et boutons `primary` / `secondary` / `ghost` / `destructive`.
