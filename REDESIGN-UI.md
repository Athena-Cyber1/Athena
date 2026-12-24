# Refonte UX/UI/GUI — proposition complète

## Contexte

L’interface actuelle est monolithique :

- `docs/index.html` charge `design/athena-demo.css`, `api-shim.js`, `chat-demo.js`, `keys.js` et le vendor highlight.
- `chat-demo.js` contient ~391 blocs de fonctions, ~6 400 lignes de CSS dans `design/athena-demo.css`.
- Le miroir des assets est généré par `tools/prepare-assets.js` et `tools/sync-design.js`.

Le but est de refactorer l’UI en modules clairs, sans casser le contrat de tests ni la charte graphique.

## Périmètre

Couvrir, sans les modifier individuellement :

- `docs/index.html`
- `design/athena-demo.css`
- `chat-demo.js`
- les miroirs générés (`public/_index.html`, `public/design/*`, `public/chat-demo.js`)
- les tests UI existants

## Contraintes à respecter

1. **Contrat de tests** : garder les ids et classes suivants :
   - IDs : `#app`, `#sidebar`, `#chat-tete`, `#msgs`, `#form`, `#saisie`, `#saisie-mirror`, `#attacher`, `#btn`, `#compteur-saisie`, `#hud-plan`, `#plan-tete`, `#plan-corps`, `#plan-liste`, `#hud-reglages`, `#hud-contexte`, `#hud-journal`, `#hud-navigateur`, `#interpreteur`, `#menu-compte`, `#file-preview`, `#liste-conversations`, `#aucun-resultat`.
   - Classes : `.sidebar`, `.chat-shell`, `.row`, `.row.user`, `.row.bot`, `.bubble`, `.copier`, `.fichier-joint`, `.md`, `.md pre`, `.code-lang`, `.code-copier`, `.exec-bloc`, `.code-exec`, `.exec-sortie`, `.action-tete`, `.action-sortie`, `.action-etat`, `.diffusion`, `.diffusion-texte`, `.statut-ligne`, `.think`, `.chev`, `.convo-ligne`, `.convo-menu`, `.convo-actions`, `.hud-voile`, `.hud-parametres`.

2. **Charte** : thèmes sombre et clair (deux blocs minimum), z-index via tokens `--z-*`, rayonnages via `--rayon*`, monochromie (couleur via tokens), aucun emoji livré.

3. **Texte modèle jamais HTML** : toute transformation HTML passe par échappement.

4. **Hook QA conservé** : `MODE_QA`, `publierHooks(nom, obj)`.

## Structure proposée

```
ui/
  index.html
  css/
    tokens.css
    base.css
    layout.css
    shell.css
    composer.css
    hud.css
    markdown.css
  js/
    icones.js
    api.js
    etat.js
    saisie.js
    rendu.js
    composants.js
    main.js
```

### Responsabilités

| Fichier | Rôle |
|---|---|
| `icones.js` | Présentation SVG des icônes (aucune logique) |
| `api.js` | Accès réseau : fetch, timeout, combinaison de signaux, journal, sonde |
| `etat.js` | État applicatif : conversations, épinglements, projets, clés, thème, préférences. Sans DOM |
| `saisie.js` | Saisie utilisateur : textarea auto-hauteur, compteur, verrou, fichiers |
| `rendu.js` | Transformation métier → HTML : markdown, coloration, blocs exec/fichier/action, plan, raisonnement |
| `composants.js` | Fabriques de DOM et interactions UI : menus, modales, toast, compte, paramètres, HUD navigateur/interpréteur |
| `main.js` | Init, wiring, ordre d’exécution |

### Ordre de chargement des modules

1. `icones.js`
2. `css/tokens.css`
3. `css/base.css`
4. `css/layout.css`
5. `css/shell.css`
6. `css/composer.css`
7. `css/hud.css`
8. `css/markdown.css`
9. `api.js`
10. `etat.js`
11. `saisie.js`
12. `rendu.js`
13. `composants.js`
14. `main.js`

## Plan d’implémentation

### Étape 0 — baseline

```bash
node tools/check.js
node tools/prepare-assets.js
node tools/sync-design.js
npm run test:node
```

### Étape 1 — extraction CSS progressive

Créer `ui/css/tokens.css` en copiant les blocs de tokens et z-index depuis `design/athena-demo.css`.

Créer ensuite `base.css`, `layout.css`, `shell.css`, `composer.css`, `hud.css`, `markdown.css` en déléguant les règles par responsabilité.

Conserver `design/athena-demo.css` et les miroirs comme source de vérité tant que `prepare-assets` et `sync-design` sont passés.

### Étape 2 — découpage JS de `chat-demo.js`

Découper les ~391 blocs de fonctions en :

- `icones.js` : `SVG_ICOS`, `icoSvg`
- `api.js` : fetch, timeout, sonde, journal réseau
- `etat.js` : conversations, épinglements, projets, clés, thème, préférences
- `saisie.js` : saisie, verrou, compteur, fichiers
- `rendu.js` : markdown, coloration, blocs exec/fichier/action, plan, raisonnement
- `composants.js` : menus, modales, toast, compte, paramètres, HUD
- `main.js` : init, wiring, ordre d’exécution

Conserver `publierHooks(nom, obj)` et `MODE_QA`.

### Étape 3 — `ui/index.html`

Point d’entrée unique. Charger les modules dans l’ordre indiqué ci-dessus.

Garder les ids/classes du contrat pour ne pas casser les tests.

### Étape 4 — parallèle ancien / nouveau

Exécuter l’ancien (`design/ + chat-demo.js`) et le nouveau (`ui/`) côte à côte, avec un paramètre `?ui=new` ou un flag de debug.

Vérifier :

- ordre DOM d’un tour ;
- copie octet pour octet ;
- coloration code ;
- z-index et deux thèmes ;
- état visible dans le DOM.

### Étape 5 — coupe

Une fois validé, supprimer les anciens fichiers et basculer `docs/index.html` vers `ui/index.html`.

## Livrables attendus

- `ui/index.html`
- `ui/css/*.css`
- `ui/js/*.js`
- mise à jour de `docs/index.html` pour pointer vers `ui/`
- régénération des miroirs via `tools/prepare-assets.js` et `tools/sync-design.js`

## Tests à exécuter après chaque étape

```bash
node tools/check.js
node tools/prepare-assets.js
npm run test:node
npm run typecheck
npx next build
```
