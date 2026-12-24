# Athéna — assistant conversationnel cyber à pipeline déterministe

Dépôt de code source du projet **Athéna** (moteur v10.9.4, sécurité v1.3 du 2026-12-24).

> ⚠️ Ce dépôt ne contient **que le code**. Aucune donnée utilisateur, aucun `.env`,
> aucune clé API (voir `.gitignore` et [SECURITY.md](./SECURITY.md)).

## Documentation

- **[ARCHITECTURE.md](./ARCHITECTURE.md)** — architecture, flux, contrats d'API, variables d'env.
- **[SECURITY.md](./SECURITY.md)** — modèle de menace, signalement de vulnérabilités, hygiène des secrets.
- **[CONTRIBUTING.md](./CONTRIBUTING.md)** — installation dev, tests, règles de contribution.
- **[CHANGELOG.md](./CHANGELOG.md)** — historique des versions.
- **[ANALYSE-TRAJET-REQUETE.md](./ANALYSE-TRAJET-REQUETE.md)** — trajet détaillé d'une requête.

## Structure

| Dossier | Rôle |
|---------|------|
| `docs/` | **GitHub Pages** — site statique (source + miroirs générés) |
| `design/` | **Source canonique** des CSS et du logo (copiée vers `docs/design` et `public/design`) |
| `src/` | App **Next.js** (dev local, passerelle `/api/*` → services locaux) |
| `public/` | Assets statiques Next **générés** par `tools/prepare-assets.js` (gitignorés) |
| `mini-services/llm-bridge/` | Pont LLM **:3015** (Bun) — cascade + circuit-breaker, écoute `127.0.0.1` |
| `mini-services/llm-chat/` | Moteur Athéna **:3010** (Python/FastAPI) — agent déterministe |
| `mini-services/local-agent/` | Agent **:3020** — exécution de commandes sur le PC (jeton obligatoire) |
| `worker/` | Proxy CORS Cloudflare (tokenrouter, nvidia) — origines/allowlist/limites |
| `tools/` | Scripts de build et de contrôle (`prepare-assets`, `check`, `cache-version`) |
| `tests/` | Suites Node/jsdom (sécurité agent, shim, XSS, coloration, streaming…) |

## Lancer le stack en local

Prérequis : **Node ≥ 18.18** (CI : 22), **npm**, **Python ≥ 3.12**, **Bun ≥ 1.1**.

```bash
# 0) Dépendances
npm ci
cd mini-services/llm-chat && python -m pip install -r requirements.txt && cd ../..
cd mini-services/llm-bridge && bun install && cd ../..

# 1) Générer les sorties Next/Pages depuis les sources canoniques
node tools/prepare-assets.js          # ou : npm run sync:assets

# 2) Agent commandes PC  (affiche le jeton au démarrage)
node mini-services/local-agent/index.js

# 3) Application Next.js — http://localhost:3000
npm run dev

# 4) Bridge LLM
cd mini-services/llm-bridge && bun --hot index.ts          # :3015

# 5) Moteur Athéna
cd mini-services/llm-chat && python -m uvicorn serveur:app --host 127.0.0.1 --port 3010
#    ou sur Linux/macOS : bash daemon.sh
```

### Jeton de l'agent local

L'agent `:3020` exige un jeton sur **toutes** ses routes. Au démarrage :

- il utilise `ATHENA_AGENT_TOKEN` s'il est défini ;
- sinon il génère un jeton aléatoire, l'affiche dans la console et l'écrit dans
  `%TEMP%/athena-local-agent-token.txt` (Linux : `/tmp/athena-local-agent-token.txt`).

Côté navigateur, renseigne-le dans `localStorage` :

```js
localStorage.setItem('athena_api_keys', JSON.stringify({ agent: 'LE_JETON' }))
```

**Ne mets jamais ce jeton dans `docs/keys.js`** : ce fichier est public.

Les confirmations `/exec`, `/write` et `/browser` utilisent un **nonce serveur**
(HTTP 428 → re-POST avec `confirme:true` + `nonce`, TTL 120 s, usage unique ;
sauf mode `--auto`). Le HUD navigateur respecte ce protocole automatiquement.

## Vitrine GitHub Pages

`https://athena-cyber1.github.io/Athena/` — servie depuis **`docs/`** après
génération des assets par GitHub Actions (`pages.yml`).
Fonctionne sans backend (modèles gratuits / clés personnelles via le navigateur),
avec CSP en `<meta>` et polices auto-hébergées (Inter, zéro CDN).
Le pipeline complet (crans, canari, mémoire) exige le stack local.

## Modèles gratuits

Voir [ARCHITECTURE.md §4](./ARCHITECTURE.md) : OpenRouter `:free`, Pollinations
`openai-fast`, NVIDIA via Worker, locaux Ollama / LM Studio / llama.cpp.

## Commandes PC

Les modèles peuvent proposer une commande dans un bloc ` ```athena-exec `.
Par défaut, l'UI affiche un bouton **Exécuter** → modale (commande **complète**) →
`POST /api/exec` (sonde 428 → `confirme:true` + `nonce`) → `local-agent`.

```bash
node mini-services/local-agent/index.js
# ou sans confirmation (dev, déconseillé) :
node mini-services/local-agent/index.js --auto
```

**Chrome / Pages GitHub :** autoriser le site (⋮ → **Local Network** → Allow),
sinon le navigateur bloque `127.0.0.1` depuis une page HTTPS publique.

## Orchestration et streaming (v20261224)

- **Une requête IA = un run** : plus de double pipeline côté front ni de relance
  cachée, sous-agent vérificateur conditionnel (`ATHENA_SOUS_AGENT=auto|1|0`,
  auto = tâches `hard` uniquement), compteurs `llm_appels` et `usage` exposés.
- **Streaming réel** : bridge `POST /complete/stream` (NDJSON), moteur
  `POST /chat/stream` (SSE), relais Next en NDJSON pour le front.
- **Runs asynchrones** : `POST /runs`, `GET /runs/{id}`,
  `GET /runs/{id}/events` (SSE reprenable), `POST /runs/{id}/cancel`,
  `GET /fils/{id}/messages` ; miroirs Next `/api/runs/*`.
- **Budget de contexte** : `ATHENA_CONTEXTE_MAX_TOKENS` (défaut 30 000).
- **Contrat partagé** : [`contracts/openapi.yaml`](./contracts/openapi.yaml).
- **Bridge** : façade OpenAI `POST /v1/chat/completions`, capacités par modèle
  et ETag sur `GET /modeles`, coalescence des requêtes identiques.

## Sécurité (résumé)

- **Aucune clé dans le dépôt** : `docs/keys.js` est public et vide ; les clés
  personnelles se saisissent dans `localStorage` ou côté serveur (env/secrets).
  Les clés historiquement exposées doivent être révoquées (voir SECURITY.md).
- `local-agent` : bind `127.0.0.1`, jeton obligatoire, origines explicites,
  nonces de confirmation, confinement `/write`, listes de refus, journal.
  **La blocklist de commandes n'est pas un bac à sable** : n'exécute que ce que
  tu accepterais de taper toi-même (ou utilise une VM/conteneur).
- `llm-bridge` : bind `127.0.0.1`, contrôle d'origine, validation stricte des
  entrées, clé NVIDIA uniquement via `ATHENA_NVIDIA_KEY`, jeton optionnel
  `ATHENA_BRIDGE_TOKEN` (exigé s'il est défini, à définir aussi côté Python).
- `llm-chat` : bind `127.0.0.1`, exécution Python `simulateur_code` **désactivée
  par défaut** (`ATHENA_ALLOW_PYTHON_SANDBOX=1` pour l'activer), MCP mutants
  soumis à confirmation.
- `worker` : origines autorisées, allowlist de chemins, timeout, plafond de
  corps, rate-limit ; `PROXY_KEY` optionnel pour les clients sans `Origin`.

Voir [SECURITY.md](./SECURITY.md) pour le modèle de menace complet.

## Tests et vérifications

```bash
npm run check            # génération + contrôle statique + garde de cache
npm run typecheck        # tsc --noEmit
npm run build            # build Next
npm run test:node        # suite Node complète (dont streaming, agent, shim, XSS)
npm run test:python      # pytest moteur (tests + qa)
```

Tests Playwright optionnels : `tests/crash-ui.cjs` et
`tests/verrou-apres-arret.test.cjs` (nécessitent `PW=<dossier playwright>` et un
serveur sur `:3000`).

## Licence

[MIT](./LICENSE).
