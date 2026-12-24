# mini-services/llm-chat — moteur Athéna (Python)

Sidecar FastAPI du moteur Athéna (port `127.0.0.1:3010`).

## Démarrage

```bash
python -m pip install -r requirements.txt
python -m uvicorn serveur:app --host 127.0.0.1 --port 3010
```

- `daemon.sh` : lancement en daemon POSIX uniquement (double-fork, `python3`).
  Sur Windows, utiliser `python -m uvicorn ...` ou `npm run dev` (package.json).
- `package.json` : scripts `dev` et `evals` (utilisent `python3`).

## Tests

```bash
python -m pytest tests qa
```

La suite isole automatiquement la base (`ATHENA_DB`, `ATHENA_CORPUS`,
`ATHENA_DATA_DIR` → répertoire temporaire via `conftest.py`), réinitialise la
fenêtre de dédup `voix` avant chaque test et désactive la sandbox Python
subprocess (`ATHENA_ALLOW_PYTHON_SANDBOX=0`).

Variables d'environnement utiles :

| Variable | Effet |
|---|---|
| `ATHENA_DB` | chemin de la base SQLite (défaut `data/memoire.db`) |
| `ATHENA_CORPUS` | chemin du corpus RAG (défaut `data/corpus.ndjson`) |
| `ATHENA_DATA_DIR` | répertoire de données par défaut |
| `ATHENA_ALLOW_PYTHON_SANDBOX=1` | active l'exécution Python sandboxée (opt-in explicite, désactivée par défaut : le solveur AST répond seul) |
| `ATHENA_MCP_CONFIG` | chemin de la configuration MCP (défaut `mcp.json`) |

## MCP

`mcp.json` n'est **plus versionné** (chemins personnels / secrets). Copier
`mcp.example.json` en `mcp.json` et adapter :

- commandes relatives/portables (`uvx`, `npx`, …) ;
- variables d'environnement `${VAR}` résolues depuis le processus au chargement ;
- serveurs désactivés par défaut (`"enabled": false`).

Les outils MCP mutants (écriture/action : create/update/delete/write/exec/send…)
exigent `{"confirme": true}` sur `POST /mcp/appel` (sinon HTTP 428
`confirmation_requise`). Les outils de lecture (get/list/read/search/fetch…)
passent sans confirmation ; un nom inconnu est classé mutant par prudence.

## Contrat d'API (changements v1.3)

- `POST /chat` : champ optionnel `fil_id` (≤ 120 caractères) pour regrouper
  l'historique de voix par conversation.
- `POST /mcp/appel` : champ `confirme` (bool, défaut `false`) ; réponse HTTP 428
  avec `{statut:"UNKNOWN", confirmation_requise:true, raison, serveur, outil}`
  pour un outil mutant non confirmé.
- `POST /files/ingest` : réponse enrichie `tronque: bool` ; en cas d'échec
  renvoie HTTP 422 `{statut:"ERREUR", file_id, status:"failed", raison}` et
  enregistre l'échec en mémoire.
- `GET /files/{file_id}/contenu` : `Content-Disposition` RFC 5987
  (`filename` ASCII de repli + `filename*=UTF-8''…`), sûr pour noms emoji/Unicode.
