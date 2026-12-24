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

## Analyse détaillée de l’interface actuelle

### 1.1 Front statique (GitHub Pages)

- `docs/index.html` (390 lignes) + `docs/chat-demo.js` (~534 KB, ~10636 lignes) + `docs/api-shim.js` (~199 KB) + `design/athena-demo.css` (~220 KB).
- Miroirs publics : `public/_index.html`, `public/chat-demo.js`, `public/api-shim.js`, `public/design/athena-demo.css` (synchronisés par `tools/prepare-assets.js`, `tools/sync-design.js`).
- Règle de version `?v=` epoch (documentée dans index.html) + `docs/cache-manifest.json` (test `cache-eol.test.cjs`).
- Le HTML charge : script inline anti-flash (theme), CSP meta, logo, CSS, 4 @font-face Inter auto-hébergées, vendor hljs, chat-demo.js. Zéro CDN, emoji rendus par l’OS.
- JS : ~150 fonctions top-level. DOM : `#app, #sidebar, #msgs, #file-preview`, form#form, `#hud-plan`, `#hud-navigateur`, `#interpreteur`, `#hud-reglages/#hud-contexte/#hud-journal`, `#hud-fichier`.
- Globals à préserver : `window.__athenaDebug{traces,journal,latence}`, `window.__athenaPlan`/`__athenaPlanLire`, `window.__athenaFlux`, `window.__athenaCtrlsExec`, `verrouChaine`, `occupe`, `controleurEnCours`, `tourCourant`.

### 1.2 Shim (`docs/api-shim.js`)

Intercepte `window.fetch` : `/api/chat`, `/api/modeles`, `/api/files`, `/api/entrainer`, `/api/design` → providers (pollinations gratuit ; autres via clés `keys.js`/localStorage ; worker proxy tokenrouter/nvidia). État par requête (v20261007 : registre par requête, plus `etatDefaut` partagé). Traces ring 200 (`{type:'trace'}` NDJSON), journal de cascade, budget de POSTs.

### 1.3 Next (`src/`)

- `src/middleware.ts` : CSP, `GET /` renvoie `PAGES_INDEX_HTML` (`src/lib/pages-index-html.ts`).
- `src/app/layout.tsx` : importe `design/athena-demo.css`, Geist, `data-theme="dark"`, script inline anti-flash.
- Routes `src/app/api/*` : `route` (Hello) ; `chat` (GET/POST ; stream NDJSON : `progress{etape}` / `jeton{texte}` / `trace{trace}` / `final{usage,run_id,trace_id,model,modele_repli,chain,duree_ms,…}` / `erreur{erreur,debug,chain}` ; ReadableStream passthrough, lignes NDJSON, flush décodeur) ; `runs` (POST), `runs/[runId]` (GET), `runs/[runId]/cancel` (POST), `runs/[runId]/events` (GET SSE, `after` + `Last-Event-ID`, `X-Accel-Buffering: no`) ; `files` (GET/POST/DELETE), `files/[id]` (GET/DELETE/HEAD), `[filId]/messages` (GET), `modeles`, `skills`, `exec`, `write`, `mcp`, `entrainer` (GET/POST/PATCH/DELETE), `design` (GET/POST/DELETE), `browser` (GET/POST), `relais`. Tous proxient vers un sidecar (port local) avec garde d’origine, traceId, limites.

### 1.4 Protocol de streaming

- Chat : `appelerApi` (chat-demo.js) lit le body via `getReader()` + `TextDecoder`, découpe sur `\n`, flush final.
- Abort du fetch → si `runId` (header `x-athena-run-id`) : `POST /api/runs/:id/cancel`.
- Exec local : `lireFluxExec`, bornes AbortController (`delaiFetch`, `appelAgent`, `BORNE_FLUX_MS`).
- Browser HUD : flux binaire via `/api/browser?flux=…`.
- Runs events : `GET /api/runs/:id/events?after=…` avec `Last-Event-ID`.

### 1.5 Features UI

- Sidebar conversations/projets/personnaliser, recherche, filtres, compte ; bascule sidebar (`#bascule-sidebar`, `Ctrl+B`).
- Plan (`#hud-plan` repliable ; `#plan-tete`, `#plan-corps`, `.plan-liste`, `#plan-suivi` « fait/total », `.plan-actif`).
- Messages (`#msgs`, `role=log aria-live=polite`) : bulles `.row.user/.row.bot`, `.action` avec états ok/err/echec, blocs outils `.exec-bloc`, `.nav-bloc`, `.read-bloc`, `.file-bloc`, `.thinking`/`.diffusion`, `details.raisonnement`, suites.
- Outils/DAG : chaînes d’outils (`verrouChaine`, `arreterFluxsExecs`, `tuerExecsAgent`), MCP (`#panneau-mcp`, commande `/mcp`, `insererAppelMcp`), skills (menu `/`), `/api/exec`, `/api/write`, fichiers (`/api/files`, `uploaderFichier`, `#file-preview`).
- Runs : `/api/runs`, cancel, SSE events ; bouton ■, « Continuer »/« Régénérer », verrou de chaîne.
- Debug : traces (payload, modèle servi, finish_reason, usage, latence ; ring 200), journal (chain), latence (median/p95), HUD `#hud-journal`.
- Thème : `<html data-theme="dark">`, script inline lit `localStorage['chat-preferences']`, `appliquerPreferences`, `creerChoixTheme` (classe `theme-choix`), CSS `:root` vars + `html[data-theme="light"]` overrides.
- Responsive : breakpoints 940/720/600/480, `prefers-reduced-motion`, handles `role=separator aria-orientation=vertical`.

## Contrat d’identifiants à conserver

**IDs à conserver** : `app, sidebar, nouvelle-discussion, nav-projets, nav-personnaliser, filtre-discussions, recherche-conversations, plier-conversations, liste-conversations, aucun-resultat, telecharger-conversations, rechercher-conversations, ouvrir-compte, menu-compte(+items), bascule-sidebar, titre-conversation, liste-fichiers, panneau-fichiers, btn-navigateur, partager, hud-plan, plan-tete, plan-corps, plan-suivi, plan-actif, plan-liste, msgs, file-preview, form, attacher, saisie, compteur-saisie, btn, btn-reglages, modele-actif-nom, effort-actif-nom, temp-actif-nom, btn-contexte, contexte-actif-nom, hud-reglages, hud-modeles, hud-efforts, hud-temp, hud-contexte, hud-journal, hud-navigateur, navigateur-bord/tete/nom/actions/(précédent,suivant,recharger,session,fermer)/url/info/corps, interpreneur ids, hud-fichier.

**Classes à conserver** : `side-*`, `chat-shell/chat-tete/chat-marque`, `composeur`, `composeur-carte`, `composeur-pied`, `composeur-modele`, `btn-modele/btn-effort/btn-reglages/btn-contexte/btn-attacher/btn-envoyer/btn-nouvelle/btn-fichiers/btn-partager/btn-nav/btn-interpreteur/btn-navigateur-fermer`, `row.user/.row.bot`, `bubble`, `action`, `exec-bloc/nav-bloc/read-bloc/file-bloc/thinking/diffusion/suite`, `plan-*`, `raisonnement/coupe-badge`, `toast-*`, `modale*`, `setting-*`, `ex-*`, `panneau-mcp*`, `chip-skill*`, `menu-skill*`, `code-exec/exec-bloc`.

**À retirer / remplacer** : ids morts `#ouvrir-journal` (déjà retiré), `#btn-theme` (retiré), `#statut/#dot` (code no-op), doublons `docs/index.html` vs `public/_index.html`. Ajouter de nouveaux ids sémantiques (runs, debug, DAG) sans réutiliser les ids legacy.

## Impact des tests existants

- `test:coloration` (`coloration-code.test.cjs`) : exige vendor hljs **avant** chat-demo.js dans index.html ; extrait `colorerCodeBloc`/`reglesColoration` depuis chat-demo.js (regex) ; analyse CSS classe par classe (.hljs-*). → Conserver ces fonctions/noms dans chat-demo.js ou adapter le test d’extraction.
- `test:cache` (`cache-eol.test.cjs`) : versions dans `docs/cache-manifest.json`. → Bump version de chaque fichier modifié/renommé (règle `?v=` epoch).
- `test:shim` (`shim-pauses.test.cjs`) : charge index.html + eval api-shim.js dans jsdom ; interception fetch des routes /api/*. → Conserver IIFE api-shim.js et la liste des routes interceptées.
- `test:boucle` (`boucle-outils.test.cjs`) : exige `#hud-plan`, `.hud-plan`, `.plan-tete`, `li.fait`, `pre.plan-bloc`, `.plan-liste`, `.plan-corps` dans index.html + CSS ; jsdom eval index.html+chat-demo.js ; synchro miroir design/docs/design. → Conserver ces selectors/classes.
- `test:streaming` (`streaming-rendu.test.cjs`) : régression « curseur » (streaming deltas dans chat-demo.js). → Conserver la logique curseur/lecteur/flush.
- `test:xss`, `test:gras` : extraient fonctions markdown/escape HTML depuis chat-demo.js (regex). → Ne pas renommer/déplacer ces définitions textuellement.
- `test:verrou-apres-arret` : `majBouton` désactive envoyer quand composeur vide. → Conserver ce comportement.
- `test:agent-fixes`, `test:borne` : grep structure (ex. `hud-plan` présent dans design, chemin `athena-demo.css`). → Conserver ces fichiers/classes.
- `test:bench` (`bench-jsdom.cjs`) : chat-demo.js chargé dans jsdom, mesure parse. → chat-demo.js doit rester un script global (pas d’import ESM natif) tant que ce test existe.
- `crash-ui.cjs` (hors scripts npm) : bascule `data-theme` + `localStorage`. → Conserver `chat-preferences` et `data-theme`.

### Stratégie commune d’adaptation

Conserver le contrat d’ids/classes pendant la refonte (liste ci-dessus), introduire les nouveaux éléments sous de nouveaux ids, mettre à jour les tests seulement si un selector est volontairement changé (avec alias de compatibilité pendant la transition), et bumpper les versions de cache à chaque modification des fichiers du front.
