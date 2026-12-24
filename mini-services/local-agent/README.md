# local-agent (:3020)

Agent de confiance qui exécute des commandes shell **sur votre PC**
à la demande de l'UI Athéna (Pages ou stack local).

## Démarrage

```bash
node index.js                 # confirmation requise à chaque commande
node index.js --auto          # dev : pas de confirmation (nonce non exigé)
node index.js --allow "C:\Users\moi\Documents"   # restreint la zone de travail
```

Écoute uniquement sur `http://127.0.0.1:3020`.

### Jeton d'accès (obligatoire)

**Toutes les routes** (y compris `/sante`, `/journal`, `/kill`, `/read`, `/list`,
`/grep`, `/flux`) exigent un jeton :

- `ATHENA_AGENT_TOKEN` défini dans l'environnement → ce jeton est utilisé ;
- sinon un jeton aléatoire (48 caractères hex) est **généré au démarrage**,
  écrit dans `<dossier temporaire>/athena-local-agent-token.txt` (mode 0600,
  ACL restreinte sous Windows si possible) et affiché clairement dans la console.

En-têtes acceptés (comparaison en temps constant) :

```
x-athena-token: <jeton>
Authorization: Bearer <jeton>
```

Le shim navigateur envoie déjà `x-athena-token` (via `keyFor('agent')`).
Les proxys Next `/api/exec`, `/api/write`, `/api/browser` transmettent
l'en-tête du client, ou `ATHENA_AGENT_TOKEN` s'il est configuré côté serveur.
Sans jeton valide → HTTP **401**.

## API

| Route | Méthode | Description |
|-------|---------|-------------|
| `/sante` | GET | santé + version (jeton requis) |
| `/journal` | GET | 50 dernières exécutions (jeton requis ; secrets masqués) |
| `/exec` | POST | `{commande, confirme?, nonce?, cwd?, timeout_ms?, flux?}` — `flux:true` = NDJSON en direct (`sortie`* puis `fin`) |
| `/write` | POST | `{chemin, contenu, confirme?, nonce?, ecraser?, dossier?}` — écrit un fichier (2 Mo max) |
| `/read` | GET | `?chemin=&debut=&fin=&max=` — lecture texte bornée |
| `/list` | GET | `?chemin=` — listage borné (entrées sensibles masquées) |
| `/grep` | POST | `{motif, chemin?, sous?, max_fichiers?, max_occurrences?}` — asynchrone, borné (300 fichiers / 5 s par défaut) |
| `/browser` | POST | `{action, arg?, confirme?, nonce?, taille?}` — navigateur Firefox piloté |
| `/flux` | GET | flux d'images binaire (jeton requis, max 16 abonnés) |
| `/kill` | POST | tue toutes les commandes en cours (jeton requis) |

## Protocole de confirmation (nonce serveur)

`confirme:true` seul ne suffit plus (auto-attestation client). La confirmation
est liée à un **nonce serveur** à usage unique, valable **120 s** :

1. Le client envoie la requête **sans** `confirme` (ou avec `confirme:false`).
2. L'agent répond **HTTP 428** :

   ```json
   { "erreur": "confirmation requise", "besoin_confirmation": true,
     "nonce": "<32 hex>", "commande": "…", "pret": true }
   ```

   Le nonce est lié à l'empreinte SHA-256 de l'action :
   - `/exec` : `commande` + `cwd` effectif ;
   - `/write` : chemin absolu résolu + SHA-256 du contenu ;
   - `/browser` : `action` + `arg` (+ origine pour `ouvrir`).
3. Après validation utilisateur, le client renvoie **la même requête** avec
   `confirme:true` **et** `nonce:<nonce>`. Le nonce est alors consommé.

- Nonce absent, erroné, expiré, déjà utilisé ou lié à une autre action →
  **HTTP 428** avec un nouveau `nonce` (le client peut representer la modale ou
  renvoyer le nouveau nonce).
- Le chemin `/write` exige aussi `ecraser:true` pour remplacer un fichier
  existant (409 sinon).
- En mode `--auto` (dev), l'ancien comportement est conservé : `confirme:true`
  suffit, sans nonce.

## Sécurité

- Bind `127.0.0.1` uniquement ; jeton obligatoire sur toutes les routes.
- **CORS** : liste explicite `https://athena-cyber1.github.io`,
  `http://localhost:3000`, `http://127.0.0.1:3000` (+ `Vary: Origin`).
  Toute autre origine (y compris `Origin: null`, `localhost:autre-port`) → 403.
  Un client sans `Origin` (curl, node) doit fournir le jeton.
- **Liste de refus** (normalisée backticks/accents circonflexes retirés) :
  `rm -rf /`, `format`, `del /s`, pipes `curl|sh`, `IEX`, abréviations
  PowerShell encodées (`-e`, `-en`, `-enc`, `-encodedcommand` + base64),
  alias destructeurs (`ri`, `rm`, `del`, `erase`, `rd`, `rmdir`, `Remove-Item`)
  sur home/profil/racine, `cmd /c rd /s /q` avec variables, téléchargements
  suivis d'exécution (`.exe`, `; .\`, `start`), concaténation `&('IE'+'X')`,
  `Register-ScheduledTask`, `Set-ItemProperty` sur clés de persistance,
  `Start-Process` de binaire téléchargé.
  ⚠️ C'est une défense en profondeur, **pas un bac à sable** : n'exposez pas
  l'agent et n'utilisez pas `--auto` avec un modèle non fiable.
- Timeout 20 s (arbre de process tué : `taskkill /T /F` sur Windows), sortie
  bornée à 64 Ko, max **4 commandes `/exec` simultanées** (429 au-delà).
- `cwd` inexistant → 400, corps surdimensionné → 413, erreur interne → 500
  générique (détail dans les logs uniquement), arguments sensibles masqués
  dans le journal (`password=…`, `token=…`, `Bearer …`).
- **`/write`** : base FIXE = `--allow <dir>` s'il est fourni, sinon le cwd de
  l'agent. `dossier` doit être un **sous-dossier relatif** de cette base
  (absolu, lecteur `C:…`, UNC `\\…`, `\\?\`, `..` refusés). Le chemin résolu
  (relatif ou absolu) doit rester dans la base ; `realpath` contrôlé avant et
  après création. `DENY_WRITE` : `Windows`, `System32`, `Program Files`,
  `ProgramData`, `.ssh`, `.gnupg`, `.aws`, `.config`, `AppData\Roaming`,
  `Startup`, `Run/RunOnce`, UNC. Aucun dossier n'est créé avant validation
  complète.
- **`/read`, `/list`, `/grep`** : `lectureBloquee` + `DENY_WRITE` appliqués au
  chemin logique ET au `realpath`, à chaque dossier et **à chaque fichier**
  pendant `/grep` ; liens symboliques non suivis ; dossiers sensibles
  (`.ssh`, `.aws`, `.gnupg`, `.config`, `AppData\Roaming`, profils navigateur,
  `.env`, clés privées…) refusés.
- **`/browser`** : `ignoreHTTPSErrors:false`, `acceptDownloads:false`,
  `file://` refusé sauf `ATHENA_BROWSER_ALLOW_FILE=1`, hôtes loopback/privés/
  link-local refusés pour `ouvrir` sauf `ATHENA_BROWSER_ALLOW_LOCAL=1`,
  action `js` refusée sauf `ATHENA_BROWSER_ALLOW_JS=1`, confirmation par nonce
  pour toute origine non encore validée.
- Journal local en mémoire + JSONL dans le dossier temporaire.

## Intégration UI

`chat-demo.js` détecte les blocs :

```athena-exec
hostname
```

et propose un bouton **Exécuter** qui appelle `POST /api/exec` → cet agent.
La sortie s'affiche **en direct** (`flux:true` → terminal live dans la bulle).
Sur 428, l'UI doit renvoyer le corps avec `confirme:true` **et** le `nonce`
reçu dans la réponse 428.

Le modèle peut aussi **créer des fichiers** :

```athena-file notes/idees.md
contenu du fichier…
```

→ carte fichier dans la conversation (aperçu + **Enregistrer sur ce PC**
via `POST /api/write` → cet agent, ou **Télécharger** sans agent).

**Chrome Local Network Access :** depuis une page HTTPS publique (GitHub Pages),
Chrome exige l’autorisation du site : ⋮ → Local Network → **Allow**
(sinon `LocalNetworkAccessPermissionDenied`). Le stack Next local
(`localhost:3000`) proxy `/api/exec` côté serveur et n’est pas concerné.
(intercepté par `api-shim.js` → `http://127.0.0.1:3020/exec`).
