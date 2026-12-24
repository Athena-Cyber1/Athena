# Contribuer à Athéna

## Prérequis

- Node.js ≥ 18.18 (CI : Node 22) et npm
- Bun ≥ 1.1 (bridge LLM, optionnel pour le front)
- Python ≥ 3.12 (moteur `llm-chat`)
- Git

## Installation

```bash
# 1) Front / Next
npm ci
node tools/prepare-assets.js     # génère docs/design, public/*, src/lib/pages-index-html.ts

# 2) Moteur Python
cd mini-services/llm-chat
python -m pip install -r requirements.txt
cp mcp.example.json mcp.json     # config MCP personnelle (non versionnée)

# 3) Bridge Bun
cd ../llm-bridge
bun install
```

## Lancer

```bash
node mini-services/local-agent/index.js        # :3020 — affiche le jeton d'accès au démarrage
node tools/prepare-assets.js && npx next dev -p 3000
cd mini-services/llm-bridge && bun --hot index.ts
cd mini-services/llm-chat && python serveur.py   # ou bash daemon.sh (Linux)
```

Sur Pages, `local-agent` exige un jeton : renseigne-le dans
`localStorage.athena_api_keys` sous la clé `agent` (ou `window.ATHENA_AGENT_TOKEN`).
Ne le mets jamais dans `docs/keys.js`.

## Tests

```bash
npm run check            # génération + contrôle statique + manifeste de cache
npm run test:node        # suite Node complète (jsdom, agent, shim, XSS…)
npm run test:python      # pytest moteur (tests + qa)
npm run typecheck        # tsc --noEmit (prépare d'abord les assets)
npm run build            # build Next de vérification
```

Tests Playwright optionnels (`tests/crash-ui.cjs`, `tests/verrou-apres-arret.test.cjs`)
nécessitent `PW=/chemin/vers/node_modules/playwright` et un serveur sur `:3000`.

## Règles

- **Jamais de secret** dans un fichier versionné, y compris `docs/keys.js` (public).
- Toute modification de `docs/chat-demo.js`, `docs/api-shim.js`, `docs/index.html`
  ou du CSS servi impose : `node tools/cache-version.js bump` avant de committer
  (sinon `npm run check` échoue).
- `docs/design/` et `public/*` sont **générés** (gitignorés) : ne les édite pas à
  la main, modifie `design/` ou `docs/` puis lance `node tools/prepare-assets.js`.
- Ajoute un test pour toute correction de bug (voir `tests/*.test.cjs` et
  `mini-services/llm-chat/tests/`).
- Style : commentaires en français, expliquant le *pourquoi* (pas le *quoi*).
  Garde les fichiers existants dans leur format (le dépôt est en CRLF côté Windows).
- Ne modifie pas `Athena-Cyber1/opencode` : ce fork n'a aucun lien avec Athéna.

## Pull requests

- Un sujet par PR, description courte (symptôme → cause → correctif → preuve/test).
- CI verte (`pages.yml` : static checks, tests Node, build Next, pytest, bridge).
- Mentionne les changements de contrat (routes, protocole agent, variables d'env)
  dans `README.md` / `ARCHITECTURE.md` / `CHANGELOG.md`.
