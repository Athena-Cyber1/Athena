# Athéna — Architecture complète du système

> Dernière mise à jour : 2026-12-24 · moteur v10.9.4 · sécurité v1.3 · version Pages : voir `docs/cache-manifest.json`

---

## 1. Vue d'ensemble

```
┌─────────────────────────────────────────────────────────────────────────┐
│  UTILISATEUR                                                            │
│  Navigateur (Pages GitHub  OU  Next.js :3000 local)                     │
│    ├─ index.html / page.tsx   (coquille DOM monochrome)                 │
│    ├─ chat-demo.js   (UI chat, streaming NDJSON, HUD modèles + effort)  │
│    ├─ keys.js                 (clés API — PUBLIC, choix utilisateur)    │
│    └─ api-shim.js             (Pages seulement) intercepte /api/*       │
└───────────────┬─────────────────────────────────────┬───────────────────┘
                │ GitHub Pages (statique)             │ Local dev
                ▼                                     ▼
┌───────────────────────────────┐   ┌─────────────────────────────────────┐
│  PROVIDERS CLOUD (navigateur) │   │  STACK COMPLET (localhost)          │
│  • Pollinations  (gratuit)    │   │                                     │
│  • OpenRouter    (:free)      │   │  Next.js :3000                      │
│  • Groq / OpenAI / … (clé)    │   │    └─ /api/chat → sidecar :3010     │
│  • Tokenrouter via Worker CF  │   │         (llm-chat / FastAPI)        │
│                               │   │              │                      │
│  Cascade + retry + rotation   │   │              ▼                      │
│  models[] max 3 OpenRouter    │   │         bridge :3015 (Bun)          │
│                               │   │         cascade + circuit-breaker   │
└───────────────────────────────┘   │              │                      │
                                    │              ▼                      │
                                    │         providers cloud/locaux      │
                                    │                                     │
                                    │  local-agent :3020 (Node)           │
                                    │  ★ exécution de commandes PC ★      │
                                    └─────────────────────────────────────┘
```

**Deux modes de fonctionnement :**

| Mode | Entrée | LLM | Pipeline | Commandes PC |
|------|--------|-----|----------|--------------|
| **Pages** (prod) | `athena-cyber1.github.io/Athena` | navigateur → providers | shim-only (pas de crans) | via local-agent si démarré |
| **Stack local** | `localhost:3000` | bridge :3015 | agent complet :3010 | local-agent :3020 + outil agent |

---

## 2. Arborescence du dépôt

```
Athena/                          ← racine git (repo Athena-Cyber1/Athena)
├── ARCHITECTURE.md              ← CE DOCUMENT
├── README.md                    ← lancement rapide du stack
├── .gitignore                   ← secrets / data / build exclus
│
├── design/                      ★ SOURCE DE TOUS LES FICHIERS DESIGN
│   ├── athena-demo.css          design monochrome (tokens + composants)
│   └── logo.svg                 favicon / marque
│
├── docs/                        ★ SOURCE DE LA GITHUB PAGES
│   ├── index.html               coquille DOM (sidebar + chat), CSP en <meta>
│   ├── api-shim.js              intercepteur fetch → providers réels
│   ├── chat-demo.js             logique chat (stream, HUD, markdown)
│   ├── keys.js                  vide (PUBLIC — ne jamais y mettre de clé)
│   ├── cache-manifest.json      empreintes + epoch ?v= (généré par cache-version.js bump)
│   ├── fonts/                   Inter auto-hébergée (woff2)
│   ├── vendor/                  highlight.js auto-hébergé
│   ├── .nojekyll                désactive Jekyll Pages
│   └── design/                  GÉNÉRÉ depuis design/ (gitignoré, préparé par prepare-assets)
│
├── src/                         ★ APPLICATION NEXT.JS (dev local)
│   ├── app/
│   │   ├── layout.tsx           404, thème, polices
│   │   ├── not-found.tsx
│   │   └── api/
│   │       ├── chat/route.ts    passerelle → sidecar :3010
│   │       ├── exec|write|browser/  relais agents (jeton + nonce)
│   │       ├── read/list/grep via files/  outils lecture (sidecar / agent)
│   │       ├── modeles/         catalogue modèles
│   │       ├── files/           upload / fichiers / ingestion
│   │       ├── entrainer/       entraînement
│   │       ├── design/          thèmes (upload/theme-importe.json)
│   │       ├── mcp/             serveurs MCP (connecter exige confirme)
│   │       ├── relais/          relais LLM serveur
│   │       ├── skills/          registre des skills
│   │       └── route.ts         racine API
│   ├── lib/                     secu.ts (garde origine same-origin)
│   └── middleware.ts            en-têtes sécurité + CSP, sert docs/index.html sur /
│
├── public/                      assets Next GÉNÉRÉS (gitignorés)
│
├── mini-services/               ★ SERVICES LOCAUX INDÉPENDANTS
│   ├── llm-bridge/              :3015  Bun — cascade multi-provider
│   │   ├── index.ts             cascade, circuit-breaker, cache LRU, limiteur
│   │   ├── package.json / bun.lock / daemon.sh
│   ├── llm-chat/                :3010  Python — moteur Athéna (agent)
│   │   ├── serveur.py           FastAPI → run_agent()
│   │   ├── requirements.txt     dépendances épinglées
│   │   ├── mcp.example.json     modèle de config MCP (mcp.json gitignoré)
│   │   ├── athena/              agent/, llm/, tools/, memory/, verification/, evals/
│   │   ├── tests/ qa/           suites golden + tests HTTP/concurrence
│   │   └── daemon.sh
│   └── local-agent/             :3020  Node — ★ commandes PC ★
│       ├── index.js             HTTP 127.0.0.1, jeton, nonce, déni motifs
│       └── package.json
│
├── worker/                      proxy CORS Cloudflare (tokenrouter, nvidia)
│   ├── index.js
│   └── wrangler.toml
│
└── tools/                       scripts utilitaires (non prod)
    ├── prepare-assets.js        sync-design + gen-pages-index + copies public
    ├── cache-version.js         bump/vérifie les ?v= et le manifeste
    ├── check.js                 contrôle statique (HTML/JS/CSS/cache)
    └── sync-design.js, gen-pages-index.js, console-version.js
```

---

## 3. Flux détaillés

### 3.1 Chat sur GitHub Pages (mode dégradé)

```
chat-demo.js
  POST /api/chat {messages, stream:true, model_id?, outils?}
       │
       ▼
api-shim.js  (intercepte window.fetch)
  1. catalogue()  → liste modèles (static + tokenrouter dyn)
  2. construireChaine(model_id)
       • modèle choisi en tête
       • UN seul slot openrouter-free (models[] couvre le trio)
       • pollinations et autres en secours
  3. callModel(entry)
       • OpenRouter free : body.models = [choisi, autre1, autre2] (max 3)
       • retry 429/502/503 : rotation + backoff 700/1800 ms
       • quota free/min : attend X-RateLimit-Reset (max 64 s)
       • content vide → fallback reasoning
  4. progress NDJSON : « Réponse générée via <modèle réel> »
  5. final {reponse, modele_repli?}
```

### 3.2 Chat stack local (pipeline complet)

```
chat-demo.js
  POST /api/chat
       │
       ▼
Next route.ts  (sanitization + garde origine)
  traduit messages → {question, historique, fil_id, model_id, attachments}
       │
       ▼
sidecar llm-chat :3010  serveur.py → run_agent()
  COMPRENDRE → PLANNER → [outil → observe → verify → critic → replan?] → FINAL
  outils autorité : solveur_math, simulateur_code, grammaire, devinette
  outils data    : recherche_web, recherche_fichiers, python_sandbox
       │
       ▼ (quand le LLM est needed)
bridge llm-bridge :3015
  cascade : pollinations(openai-fast) → zai-principal → zai-alternatif
  circuit-breaker / 8 échecs → pause 20 s
  cache LRU 60×15 min, limiteur 2 en vol
       │
       ▼
providers distants ou locaux (Ollama/LM Studio/llama.cpp)
```

### 3.3 Exécution de commandes sur le PC

```
┌─ Modèle (LLM) ─────────────────────────────────────────┐
│  produit un bloc ```athena-exec …```                    │
└──────────────────────┬──────────────────────────────────┘
                       │ chat-demo détecte le bloc (réponse fraîche)
                       ▼
        MANUEL (défaut, executionAuto=false) :
        sonde POST /api/exec {commande, confirme:false}
        → 428 {besoin_confirmation:true, nonce}
        → modale affichant la commande ENTIÈRE
        → POST /api/exec {commande, confirme:true, nonce}
        AUTO (executionAuto ON, opt-in) : sonde silencieuse pour le nonce
        puis même POST confirmé, sans modale
                       │
                       ▼
        Pages : api-shim (ajoute x-athena-token)
        Stack : Next /api (relaie x-athena-token / nonce)
                       │
                       ▼
        http://127.0.0.1:3020/exec
        mini-services/local-agent (écoute 127.0.0.1)
          • jeton OBLIGATOIRE (Authorization: Bearer ou x-athena-token)
          • CORS : Pages + http://localhost:3000 + http://127.0.0.1:3000
          • nonce serveur lié à commande+cwd (TTL 120 s, usage unique)
          • liste de refus (rm -rf, format, pipe sh…), plafond concurrence
          • timeout 60 s, sortie 64 Ko, journal (secrets masqués)
          • --auto : confirmation ignorée (dev déconseillé)
                     │
                     ▼
              spawn powershell / sh
                     │
                     ▼
              stdout / stderr / code → UI
```

> ⚠️ La blocklist de refus n'est **pas un bac à sable**. Pour exécuter des
> commandes issues d'un modèle non fiable, utiliser un compte dédié, une VM ou
> un conteneur. Voir `SECURITY.md`.

**Démarrage de l'agent :**

```bash
node mini-services/local-agent/index.js
# ou dev sans confirmation :
node mini-services/local-agent/index.js --auto
# restreindre un dossier :
node mini-services/local-agent/index.js --allow "C:\Users\me\Documents"
```

**Contrat HTTP local-agent (toutes les routes exigent le jeton) :**

| Route | Méthode | Corps | Réponse |
|-------|---------|-------|---------|
| `/sante` | GET | — | `{ok, version, auto, allow_dir, platform, user, host, nav_*}` |
| `/journal` | GET | — | `{entrees: [...]}` (secrets masqués) |
| `/exec` | POST | `{commande, confirme?, nonce?, cwd?, timeout_ms?, flux?}` | `{ok, code, stdout, stderr, duree_ms}` ou `428 {besoin_confirmation, nonce}` |
| `/write` | POST | `{chemin, contenu, confirme?, nonce?, ecraser?, dossier?}` | `{ok, chemin, octets, ecrase}` ou `428`/`409` |
| `/browser` | POST | `{action, arg?, confirme?, nonce?, taille?}` | résultat navigateur ou `428` |
| `/read`, `/list`, `/grep` | GET/POST | — | résultats bornés (chaque fichier filtré) |
| `/kill`, `/flux` | POST/GET | — | arrêt des processus / flux NDJSON |

---

## 4. Catalogue des MODÈLES GRATUITS

### 4.1 OpenRouter — `:free` (compte gratuit, 0 crédit, 20 req/min)

Inventaire API `openrouter.ai/api/v1/models` (2026-09-24) :

| ID | Nom | Contexte |
|----|-----|----------|
| `z-ai/glm-5.2:free` | Z.ai GLM 5.2 | 32k |
| `google/gemma-4-31b-it:free` | Google Gemma 4 31B | 262k |
| `google/gemma-4-26b-a4b-it:free` | Google Gemma 4 26B | 262k |
| `qwen/qwen3.8-27b:free` | Qwen3.8 27B | 262k |
| `nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free` | Nemotron 3 Nano | 256k |
| `nvidia/nemotron-3-ultra-550b-a55b:free` | Nemotron 3 Ultra | 1M |
| `nvidia/nemotron-3-super-120b-a12b:free` | Nemotron 3 Super | 262k |
| `nvidia/nemotron-3.5-lightning:free` | Nemotron 3.5 Lightning | 1M |
| `nvidia/nemotron-3.5-content-safety:free` | Nemotron 3.5 Safety | 128k |
| `thinkingmachines/inkling:free` | Inkling | 1M |
| `thinkingmachines/inkling-small:free` | Inkling Small | 1M |
| `poolside/laguna-s-2.1:free` | Laguna S 2.1 | 262k |
| `poolside/laguna-xs-2.1:free` | Laguna XS 2.1 | 262k |
| `cohere/north-mini-code:free` | North Mini Code | 256k |
| `nex-agi/nex-n2.5-mini:free` | Nex N2.5 Mini | 262k |
| `nex-agi/nex-n2.5-pro:free` | Nex N2.5 Pro | 262k |
| `inclusionai/ling-3.0-flash-sante:free` | Ling 3.0 Flash Santé | 262k |
| `inclusionai/ling-3.0-flash-fin:free` | Ling 3.0 Flash Fin | 262k |
| `dots-studio/dots-3-note-preview:free` | Dots3 Note Preview | 512k |
| `liquid/lfm-2.5-2.6b:free` | LFM2.5 2.6B | 65k |
| `stealth/space-bunny-alpha` | Space Bunny Alpha | 1M |
| `openrouter/free` | Free Models Router (auto) | 200k |

**Actifs dans le HUD Athéna (ordre de cascade `models[]`, max 3 par requête) :**

1. Trio prioritaire : `glm-5.2` · `gemma-4-31b` · `qwen3.8-27b`
2. Extra : `nemotron-nano` · `nemotron-ultra`

**Contraintes OpenRouter free :**
- `models[]` : **3 items max** (400 au-delà)
- Quota **20 requêtes/min** (`free-models-per-min`)
- Chaque free = souvent **1 endpoint amont** → 429 `upstream_provider_shared_pool` fréquent
- Correctifs Athéna : rotation, attente `X-RateLimit-Reset`, fallback Pollinations

### 4.2 Pollinations (sans clé)

| ID | Notes |
|----|-------|
| `openai-fast` | primaire, répond souvent `model: gpt-oss-20b` |

Endpoint : `https://text.pollinations.ai/openai/chat/completions`

### 4.3 Autres cloud (clé dans `keys.js` ou `localStorage.athena_api_keys`)

| Provider | Modèles typiques | Clé |
|----------|------------------|-----|
| groq | llama-3.3-70b, llama-3.1-8b | `gsk_…` |
| openai | gpt-4o-mini | `sk-…` |
| deepseek | deepseek-chat | |
| mistral | mistral-small-latest | |
| together | Llama-3.3-70B-Instruct-Turbo | |
| gemini | gemini-2.0-flash | `AIza…` |
| zai | glm-4.5-air | |
| cerebras / nebius / xai | llama-3.3-70b / grok-3-mini | |
| tokenrouter | catalogue dyn (300+) via Worker CF | quota souvent 0 |
| nvidia | 16 modèles gratuits (kimi-k3, glm-5.3, nemotron 3, gemma-4, muse-glimmer…), vérifiés SSE + `reasoning_effort:max` via Worker CF `/nvidia/v1` | `nvapi-…` (free tier 40 RPM, 0 €) |

### 4.4 Locaux (détection best-effort par le bridge)

| Serveur | Endpoint | HUD |
|---------|----------|-----|
| Ollama | `127.0.0.1:11434` | `ollama:<tag>` |
| LM Studio | `127.0.0.1:1234` | `lmstudio:<id>` |
| llama.cpp | `127.0.0.1:8080` | `llamacpp:<id>` |

> **Contexte Ollama (v1.2, anti-bâclage)** : sans réglage, Ollama tronque à
> son `num_ctx` stock (**4096**) sans aucun signal — prompt coupé, réponse
> bâclée. Définis `OLLAMA_CONTEXT_LENGTH=16384` dans l'environnement
> d'Ollama, ou `PARAMETER num_ctx 16384` dans un Modelfile, **puis**
> reporte la même valeur dans Paramètres → Discussion → « Contexte des
> modèles locaux » (la jauge et la compression auto s'alignent dessus).
> Appels lents (CPU) : `ATHENA_LOCAL_TIMEOUT_MS` (ms, défaut 55000) côté
> pont ; sur modèle très lent, préférer un `max_tokens` modeste (~1200).

---

## 5. Contrats d'API

### 5.1 `POST /api/chat` (Pages shim + Next)

**Entrée :**
```json
{
  "messages": [{"role": "user", "content": "…"}],
  "stream": true,
  "model_id": "openrouter:z-ai/glm-5.2:free",
  "outils": true,
  "conversation_id": "conv-abc",
  "skill": "math-exact",
   "attachments": [{"file_id": "f1", "name": "note.txt", "contenu": "… (texte lu côté navigateur — Pages uniquement)"}]
}
```

`skill` (optionnel) force un playbook du registre (`GET /api/skills` → sidecar
`GET /skills`). Absent → sélection auto par type de tâche / motifs
(`athena/agent/skills.py`). Le skill actif figure dans `state.skill`, la trace
(`plan_cree` / `plan_created`) et le paquet final.

Pièces jointes — Pages : le navigateur lit le contenu TEXTE à l'ajout du fichier
(≤ 200 Ko, sniffer binaire, mémoire de session non persistée) et l'envoie dans
`attachments[].contenu` ; le shim l'injecte dans le dernier message (budget total
60 000 caractères, marqué donnée NON FIABLE). Les binaires (PDF, images…)
arrivent sans contenu. Stack locale : le sidecar relit ses chunks indexés
(PDF/DOCX/XLSX inclus). Le client utilise toujours `/api/chat` — la route
historique `/chat-attache` n'existe plus côté Next (le shim la garde pour les
pages en cache).

**Sortie NDJSON :**
```
{"type":"progress","etape":"generation","message":"Réponse générée via glm-5.2 free · openrouter"}
{"type":"jeton","canal":"reponse","texte":"… (texte NOUVEAU — l'UI l'affiche au fil de l'eau)"}
{"type":"final","reponse":"…","outil":null,"verification":null,"rag":null,"tache":null,"conversation_id":"fil-…","raisonnement":null,"modele_repli":false}
```

`jeton` (canal `reponse`|`raisonnement`) : frappe et réflexion EN DIRECT —
émis au fil du SSE amont (Pages). Chemins tamponnés (stack locale) : aucun
jeton, l'UI révèle le texte final en machine à écrire plutôt que d'un bloc.

**Anti-lags (v20260926f) :** watchdog d'en-têtes 12 s (une réponse qui ne
démarre pas est abandonnée), TTFB 10 s + inactivité 40 s/chunk en SSE,
saut de provider après 2 timeouts, abandon de cascade après 3 providers
distincts en timeout, retries courts (500/1500 ms, reset ≤ 8 s), sleep de
reprise 3 s. L'UI scrolle en rAF uniquement si déjà en bas et n'ajoute que
les deltas DOM.

**Raisonnement agrégé (v20260926g, look Claude) :** les chunks ne sont
jamais des étapes — le shim n'émet que des transitions sémantiques
(`appel`, `Rédaction…`) + des `jeton` (texte exact) ; le panneau est un
composant unique (en-tête compact + texte continu atténué + statut),
persisté en `etape:'texte'`, exporté/importé en paragraphes.

**UI v20260926h :** Inter auto-hébergée (`docs/fonts`, copiée vers
`public/fonts` — plus proche libre de Styrene/Claude) ; `.file-apercu`
intégral + coloration maison (commentaires/chaînes/mots-clés/nombres) ;
panneau de réflexion scrollable ; bloc ```athena-exec masqué en affichage
(exécution + trace inchangées) ; machine à écrire et flush coalescés sur
rAF ; saisie à 16 px (zoom iOS).

**UI v20260926k :** aperçu fichier UNIQUEMENT au clic, dans un HUD latéral
droit uniforme (`#hud-fichier`, instance unique) — code coloré intégral +
Enregistrer/Télécharger, largeur réglable à la souris (persistée),
`Escape` pour fermer ; `header.chat-tete` transparent partout.

Erreur : `{"type":"erreur","erreur":"Échec des modèles : …"}`

**Orchestration v20261224 (contrat complet : [`contracts/openapi.yaml`](./contracts/openapi.yaml)) :**

| Route | Description |
|-------|-------------|
| `POST /chat` | Synchrone, idempotent par `message_id` ; expose `run_id`, `trace_id`, `usage`, `llm_appels`, `annule`. |
| `POST /chat/stream` | SSE typé (token réel, progression, vérification, `final`, `cancelled`, `error`). |
| `POST /runs` | Run asynchrone `202 {run_id, fil_id, events_url, trace_id}` ; idempotent par `message_id`. |
| `GET /runs/{run_id}` | État + résultat du run. |
| `GET /runs/{run_id}/events` | SSE reprenable (`Last-Event-ID` ou `?after=`) ; rejoue depuis SQLite si le run a été évincé/redémarré. |
| `POST /runs/{run_id}/cancel` | Annulation coopérative (arrêt entre étapes, pendant un stream LLM, ou branche DAG). |
| `GET /fils/{fil_id}/messages` | Messages canoniques du fil (source de vérité serveur ; `delta:true` reconstruit l'historique). |

La passerelle Next relaie `/chat/stream` en NDJSON (`jeton`, `progress`,
`final`, `erreur`) pour rester compatible avec `docs/chat-demo.js`, et expose
`/api/runs/*`, `/api/fils/[filId]/messages`. Toutes les réponses portent
`X-Trace-Id` ; les runs `X-Athena-Run-Id`. Erreurs HTTP : `application/problem+json`
avec `erreur`, `code` (`HTTP_422`, `ERREUR_MOTEUR`, …), `status`, `trace_id`.

**Une requête = un run** : le front n'enchaîne plus deux pipelines (plus de repli
`appelerApi` → `appelerApiClassique`, plus de relance automatique cachée) ; le
moteur n'appelle le sous-agent vérificateur qu'en mode `auto` sur tâche `hard`
(`ATHENA_SOUS_AGENT=auto|1|0`) ; les jetons proviennent d'un vrai flux LLM (pas
d'appels supplémentaires). Budget de contexte appliqué avant chaque appel
(`ATHENA_CONTEXTE_MAX_TOKENS`, défaut 30 000). Le bridge expose
`POST /complete/stream`, `POST /v1/chat/completions`, ETag sur `GET /modeles`
et coalesce les `/complete` identiques en vol.

### 5.2 `POST /api/exec` → local-agent

**Chemin Pages :** UI `lancerCommandeLocale` → shim `/api/exec` → `fetch http://127.0.0.1:3020/exec`
(`targetAddressSpace: 'loopback'` — opt-in Chrome Local Network Access).

**Exécution manuelle (défaut) / automatique (opt-in) :** la préférence `executionAuto`
(`chat-preferences`, **OFF par défaut** depuis v1.2, réglable dans Paramètres → Discussion)
impose par défaut le flux avec confirmation (sonde `428` → modale affichant la commande
entière → `confirme:true` + `nonce`). Si l'utilisateur l'active explicitement (opt-in), les
blocs ```athena-exec d'une réponse **fraîche** partent via sonde silencieuse pour obtenir le
nonce puis `confirme:true` sans modale. Le déclenchement n'a lieu qu'au rendu neuf d'une
réponse — rejeu, rechargement et réouverture de conversation ne ré-exécutent rien. Les
garde-fous local-agent (liste de refus, origine, bind 127.0.0.1, timeout, journal) sont
identiques dans les deux cas.

**Sortie en direct :** `POST /api/exec {…, flux:true}` renvoie du NDJSON
(`{type:'sortie',canal,texte}*` puis `{type:'fin', …résultat complet}`) pipé
sans tampon (agent → shim/Next → UI) ; le terminal s'écrit en live dans la
bulle. En cas de coupure, l'UI finalise le partiel — jamais de second POST
(pas de double exécution). Sans `flux` (vieil agent) : JSON unique réutilisé.

**`POST /api/write` → local-agent :** enregistre un fichier créé par le modèle
(blocs ```athena-file chemin="…" — spec dans le prompt système, Pages comme
sidecar) : `{chemin, contenu, confirme?, ecraser?}`. `confirme:false` → 428
(avec `existe`) ; existe sans `ecraser:true` → 409 ; dossiers système interdits,
2 Mo max, `mkdir -p`, journal. En auto (executionAuto), un seul POST ; sinon
probe → modale (écrasement annoncé). Sans agent : bouton Télécharger (le contenu
est persisté dans le texte du message).

**Chemin stack local :** même UI → route Next `src/app/api/exec/route.ts` (proxy serveur,
pas de restriction navigateur / LNA).

**Chrome Local Network Access (2026) :** une page **HTTPS publique** (Pages GitHub) qui
appelle `127.0.0.1` est bloquée tant que l’utilisateur n’a **pas autorisé le site** :
- ⋮ → Informations sur le site → **Local Network** → **Allow**, ou
- `chrome://settings/content/localNetwork` → autoriser `athena-cyber1.github.io`.

Sans permission : erreur **503** explicite (agent injoignable **ou** Local Network bloqué).
Sur `localhost:3000` (stack Next), le proxy serveur contourne la restriction.

Sans agent démarré : `{"erreur":"agent local injoignable…"}`.

### 5.3 Autres routes Pages shim

| Route | Pages |
|-------|-------|
| `GET /api/modeles` | catalogue |
| `GET /api/skills` | registre skills (sidecar) ou `{skills:[],dispo:false}` |
| `POST /api/files` | file_id synthétique |
| `POST /chat-attache` | compatibilité (pages en cache) → même handler que `/api/chat` |
| `POST /api/write` | écriture fichier (agent local) ou 503 honnête |
| `GET/DELETE /api/entrainer` | désactivé (message honnête) |
| `GET/POST/DELETE /api/design` | tokens null / import refusé |

---

## 6. Sécurité

| Surface | Mesure |
|---------|--------|
| Clés API | **aucune dans le HEAD** : `docs/keys.js` public et vide ; clés perso en `localStorage` ou env/secrets serveur ; ⚠️ anciennes clés dans l'historique git → à révoquer puis purger l'historique |
| Pages shim | CSP en `<meta>`, polices auto-hébergées, appels navigateur directs, pas de proxy serveur Athéna |
| Next API | `garderOrigine()` same-origin strict, plafonds de corps réels, `Content-Disposition` assaini, CSP en en-têtes |
| local-agent | **127.0.0.1**, jeton obligatoire, CORS restreint, nonce de confirmation, listes de refus, confinement `/write`, timeout 60 s, concurrence plafonnée, journal masqué |
| sidecar | bind 127.0.0.1, canari anti-injection, FILE_DATA non fiable, sandbox Python **opt-in** (`ATHENA_ALLOW_PYTHON_SANDBOX=1`), MCP mutants avec confirmation, SQLite WAL verrouillé |
| bridge | bind **127.0.0.1**, contrôle d'origine, JSON obligatoire, validation stricte, clé NVIDIA env uniquement, jeton partagé optionnel `ATHENA_BRIDGE_TOKEN` |
| Worker | origines autorisées, allowlist chemins/méthodes, timeout, plafond corps, rate-limit, `PROXY_KEY` optionnel |

**Ce que le navigateur ne peut PAS faire seul :** exécuter une commande locale — d'où l'obligation du process `local-agent`.

---

## 7. Lancer le système

```bash
# A. Pages seule (déjà en prod)
#    → https://athena-cyber1.github.io/Athena/

# B. Agent commandes PC (jeton affiché au démarrage)
node mini-services/local-agent/index.js

# C. Stack complet local
npm ci && node tools/prepare-assets.js && npm run dev   # Next :3000
cd mini-services/llm-bridge && bun install && bun --hot index.ts   # :3015
cd mini-services/llm-chat && python -m pip install -r requirements.txt \
  && python -m uvicorn serveur:app --host 127.0.0.1 --port 3010     # :3010
```

Variables d'environnement : voir `.env.example` et `SECURITY.md`.

---

## 8. Historique des couches (résumé)

| Couche | Fichiers | Rôle |
|--------|----------|------|
| UI | `chat-demo.js`, `index.html`, `design/athena-demo.css` | chat, HUD (effort `reasoning_effort`), exécution auto des commandes, design |
| Bridge navigateur | `api-shim.js` | catalogue, cascade LLM, exec |
| Passerelle Next | `src/app/api/chat` | validation, sidecar, sanitize |
| Agent déterministe | `mini-services/llm-chat` | planifier→agir→vérifier |
| Pont LLM | `mini-services/llm-bridge` | multi-provider résilient |
| Commandes PC | `mini-services/local-agent` | shell local sécurisé |
| Proxy réseaux | `worker/` | CORS tokenrouter + nvidia |

---

## 9. Design system CSS (`design/athena-demo.css`, ~7000 lignes dont commentaires)

Ordre des couches (la source l’emporte à spécificité égale) :
base `:root` clair → `@media prefers-color-scheme: dark` → composants →
`@media (max-width)` → patch sombre → `@media (min-width: 721px)` (cadrage) →
surcharges `html[data-theme="light"]`. Règle d’or : ne jamais ajouter de
`max-width` après le bloc cadrage, il gagne toujours sur desktop.

| Token | Clair | Sombre | Usage |
|-------|-------|--------|-------|
| `--fond` | `#ffffff` | `#0f0f0f` | fond page |
| `--carte` / `--carte-doux` | `#ffffff` / `#f4f4f4` | `#181818` / `#242424` | cartes, bulles |
| `--sidebar` | `#ffffff` | `#292929` | barre latérale |
| `--texte` / `--texte-doux` | `#171717` / `#616161` | `#f1f1f1` / `#b0b0b0` | texte (contrastes 12–20:1 / 6–8:1, AA) |
| `--bord` / `--bord-fort` | `#e4e4e4` / `#c8c8c8` | `#3d3d3d` / `#505050` | **toutes** les bordures neutres (relief hover/focus = `--bord-fort`) |
| `--primaire` / `--sur-primaire` | `#171717` / `#ffffff` | `#f1f1f1` / `#202020` | boutons d’action, focus `outline` |
| `--lien` | `#c81e1e` | `#ff756a` | liens seuls (5.7–8:1) |
| `--danger-*` / `--ambre-*` / `--ok` / `--marque` | teintes dédiées | teintes dédiées | statuts ; contraste ≥ 5.3:1 vérifié |
| `--rayon-s` / `--rayon` / `--rayon-l` | `8px` / `12px` / `16px` | idem | petits contrôles / cartes / compositeur (`999px` = pilules, `50%` = pastilles) |
| `--ombre` | douce claire | profonde sombre | ombre unique des surfaces |

Échelle z-index (ne pas intercaler de valeur sans raison) :
`0/1` miroir/saisie → `5` en-tête sticky → `6` pastille → `8/20` toasts →
`20` menus → `30` sidebar mobile → `40` HUD fichier → `60` HUD modèles et
voile modale (le voile, plus bas dans le DOM, gagne en cas de conflit).

Accessibilité contractuelle : `:focus-visible` global (anneau 2px
`--primaire` + décalage 2px, sans toucher au rayon), nom accessible sur les
76 contrôles (audit Playwright : 0 sans nom), cibles ≥ 24×24 px
(`file-chip-remove` passé de 22 à 24px), animations limitées à
`opacity`/`transform`.

Perf mesurée (Playwright, localhost) : DOMContentLoaded ~186 ms,
~155 Ko (JS+CSS+fonts), 184 nœuds, 61 ips au scroll, 0 long task.
Goulots connus : aucun — `twemoji` (4 Ko) et les keyframes sont négligeables.
