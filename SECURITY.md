# Sécurité d'Athéna

## Signaler une vulnérabilité

N'ouvre **pas** d'issue publique pour une faille de sécurité. Contacte le mainteneur
(`Athena-Cyber1`) en privé via GitHub Security Advisories (« Report a vulnerability »)
ou par message direct. Indique : version/commit, scénario de reproduction, impact
estimé, correctif éventuel. Réponse sous 72 h ouvrées.

## Modèle de menace (résumé honnête)

Athéna est un **outil local mono-utilisateur**. Il n'y a ni comptes, ni isolation
multi-utilisateur, ni sandbox matérielle. Les composants et leurs limites :

| Surface | Protection réelle | Limite assumée |
|---------|-------------------|----------------|
| `docs/` (GitHub Pages) | statique, CSP en `<meta>`, polices auto-hébergées | les clés saisies vivent dans `localStorage` ; toute XSS les expose |
| `local-agent` `:3020` | bind `127.0.0.1`, jeton obligatoire (`ATHENA_AGENT_TOKEN` ou généré), origines explicites, nonce de confirmation, listes de refus, confinement `/write` | la blocklist de commandes **n'est pas un bac à sable** : n'exécute que des commandes que tu accepterais de taper toi-même. Pour un vrai isolement : compte dédié, VM ou conteneur. |
| `llm-bridge` `:3015` | bind `127.0.0.1`, contrôle d'origine, JSON obligatoire, plafonds d'entrée, jeton optionnel (`ATHENA_BRIDGE_TOKEN`) | ne jamais l'exposer sur Internet sans reverse-proxy authentifié |
| `llm-chat` `:3010` | bind `127.0.0.1`, canari anti-injection, `FILE_DATA` non fiable | l'exécution de code Python par `simulateur_code` est **désactivée par défaut** (`ATHENA_ALLOW_PYTHON_SANDBOX=1` pour l'activer, avec restrictions) |
| `worker/` Cloudflare | CORS/origines, allowlist de chemins, timeout, plafond de corps, rate-limit best-effort | l'`Origin` reste falsifiable par un client non navigateur ; ajoute `PROXY_KEY` (secret partagé) ou Cloudflare Access pour un vrai contrôle |

## Règles d'hygiène

- **Aucun secret dans le dépôt** : ni dans `docs/keys.js` (public), ni dans un
  fichier versionné, ni dans l'historique git. Les secrets vivent dans les
  variables d'environnement (voir `.env.example`) ou les secrets Cloudflare
  (`wrangler secret put`).
- **Clés exposées = clés compromises** : révoque-les puis régénère-les. Retirer
  une clé d'un fichier ne suffit pas, l'historique git la conserve.
- **Rotation** : au moindre doute, révoque et remplace. Active GitHub secret
  scanning + push protection.
- **Exécution locale** : `executionAuto` est désactivé par défaut ; confirme
  chaque commande après avoir lu la commande **entière**. Ne l'active que pour
  des modèles et des contenus de confiance.
- **Injection de prompt** : tout contenu venu d'un fichier, d'une page web ou
  d'un serveur MCP est non fiable. Il peut tenter de faire émettre au modèle un
  bloc `athena-exec` / `athena-file`. Ne confirme jamais une action non comprise.
- **Données** : la mémoire locale (`mini-services/llm-chat/data/`, `*.db`) et
  les journaux (`%TEMP%/athena-local-agent-*.jsonl`) restent sur la machine.
  Les prompts envoyés aux providers cloud quittent la machine : n'y mets pas de
  secrets inutiles.

## Historique

- **2026-12-24** : audit de sécurité complet (4 sous-agents) ; durcissement
  `local-agent`, `worker`, `llm-bridge`, routes Next, CSP Pages ; ce document créé.
  ⚠️ Les clés réelles encore présentes dans l'**historique git** (anciennes
  versions de `docs/keys.js`) doivent être **révoquées** puis l'historique purgé
  (`git filter-repo`/BFG + force-push) — ces opérations restent manuelles.
