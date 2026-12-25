"""Gestion du budget de tokens / compaction de contexte (v20261224).

Objectif : ne jamais envoyer un prompt qui dépasse la fenêtre du modèle, et
prioriser le contenu utile (system > question > derniers tours > résumé > RAG >
sorties d'outils) quand il faut compacter.

L'estimation est volontairement conservatrice (≈ 4 caractères / jeton, + 4
jetons de structure par message) : pas de dépendance externe. L'usage réel
remonté par le fournisseur (`usage.prompt_tokens`) reste la référence pour la
télémétrie.
"""
from __future__ import annotations

import re
from typing import Any

CHARS_PAR_JETON = 4
_RE_FICHIERS = re.compile(r"\b[\w./\\-]+\.(?:py|ts|tsx|js|cjs|mjs|css|html|json|yaml|yml|md|sql)\b")


def _construire_fiche_travail(retires: list[dict[str, Any]], max_chars: int = 1200) -> str:
    """Working Memory Card : résume de façon déterministe les tours évincés
    (objectif initial, fichiers/symboles mentionnés, erreurs croisées) sans
    toucher au préfixe système (KV-cache friendly)."""
    if not retires:
        return ""
    premier_user = next(
        (str(m.get("content") or "").strip() for m in retires if isinstance(m, dict) and m.get("role") == "user" and str(m.get("content") or "").strip()),
        "",
    )
    fichiers: list[str] = []
    erreurs: list[str] = []
    for m in retires:
        if not isinstance(m, dict):
            continue
        txt = str(m.get("content") or "")
        for f in _RE_FICHIERS.findall(txt):
            if f not in fichiers:
                fichiers.append(f)
        for ligne in txt.splitlines():
            if any(k in ligne.lower() for k in ("erreur", "error", "echec", "échec", "traceback", "403", "409", "428")):
                propre = ligne.strip()[:140]
                if propre and propre not in erreurs:
                    erreurs.append(propre)
    lignes = ["[MEMOIRE_TRAVAIL — résumé des tours compacts]"]
    if premier_user:
        lignes.append(f"- Objectif initial : {premier_user[:240]}")
    if fichiers:
        lignes.append(f"- Fichiers évoqués : {', '.join(fichiers[:12])}")
    if erreurs:
        lignes.append(f"- Incidents/contraintes rencontrés : {' | '.join(erreurs[:4])}")
    lignes.append(f"- Tours antérieurs compactés : {len(retires)}")
    return "\n".join(lignes)[:max_chars]


def estimer_tokens_texte(texte: str) -> int:
    if not texte:
        return 0
    return max(1, (len(texte) + CHARS_PAR_JETON - 1) // CHARS_PAR_JETON)


def estimer_tokens_messages(messages: list[dict[str, Any]]) -> int:
    total = 0
    for m in messages or []:
        if not isinstance(m, dict):
            continue
        total += 4
        total += estimer_tokens_texte(str(m.get("content") or ""))
    return total


def _tronquer_milieu(texte: str, max_chars: int) -> str:
    """Garde tête + queue (la conclusion et les codes de retour sont à la fin)."""
    if len(texte) <= max_chars:
        return texte
    if max_chars <= 80:
        return texte[-max_chars:]
    tete = max_chars // 4
    queue = max_chars - tete - 40
    return texte[:tete] + "\n[…contenu tronqué…]\n" + texte[-queue:]


def appliquer_budget(
    messages: list[dict[str, Any]],
    max_tokens: int = 30_000,
    reserve_sortie: int = 1_200,
    garder_systeme: bool = True,
) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    """Retourne (messages_compacts, info).

    `max_tokens` est la fenêtre totale (entrée + sortie réservée). Les messages
    système sont conservés en priorité (tronqués s'ils dépassent à eux seuls),
    puis les messages non-système sont gardés du plus récent au plus ancien
    jusqu'à épuisement du budget d'entrée.
    """
    messages = list(messages or [])
    avant = estimer_tokens_messages(messages)
    budget_entree = max(256, int(max_tokens) - max(0, int(reserve_sortie)))
    info: dict[str, Any] = {
        "compresse": False,
        "tokens_avant": avant,
        "tokens_apres": avant,
        "tokens_budget": budget_entree,
        "messages_retires": 0,
        "messages_tronques": 0,
    }
    if avant <= budget_entree:
        return messages, info

    systemes = [m for m in messages if isinstance(m, dict) and m.get("role") == "system"]
    autres = [m for m in messages if not (isinstance(m, dict) and m.get("role") == "system")]
    if not garder_systeme:
        systemes, autres = [], messages

    reste = budget_entree
    systeme_garde: list[dict[str, Any]] = []
    for m in systemes:
        if reste <= 8:
            break
        contenu = str(m.get("content") or "")
        max_chars = max(0, (reste - 4) * CHARS_PAR_JETON)
        if len(contenu) > max_chars:
            m = {**m, "content": _tronquer_milieu(contenu, max_chars)}
            info["messages_tronques"] += 1
        systeme_garde.append(m)
        reste -= 4 + estimer_tokens_texte(str(m.get("content") or ""))

    # Du plus récent au plus ancien : on garde la fin de la conversation.
    # On réserve une marge dédiée pour la Working Memory Card dès que la
    # compaction est nécessaire (plus de 2 messages non-système).
    reserve_fiche = min(140, reste // 4) if len(autres) > 2 and reste >= 240 else 0
    budget_tours = reste - reserve_fiche
    gardes: list[dict[str, Any]] = []
    retires: list[dict[str, Any]] = []
    for m in reversed(autres):
        if budget_tours <= 8:
            info["messages_retires"] += 1
            retires.append(m)
            continue
        contenu = str(m.get("content") or "") if isinstance(m, dict) else ""
        max_chars = max(0, (budget_tours - 4) * CHARS_PAR_JETON)
        if len(contenu) > max_chars:
            m2 = {**m, "content": _tronquer_milieu(contenu, max_chars)}
            info["messages_tronques"] += 1
        else:
            m2 = m
        gardes.append(m2)
        cout = 4 + estimer_tokens_texte(str(m2.get("content") or ""))
        budget_tours -= cout
        reste -= cout
    gardes.reverse()
    retires.reverse()

    fiche_msg: list[dict[str, Any]] = []
    if len(retires) >= 2 and reste >= 60:
        fiche = _construire_fiche_travail(retires, max_chars=min(1200, (reste - 8) * CHARS_PAR_JETON))
        if fiche:
            fiche_msg = [{"role": "user", "content": fiche}]
            info["fiche_travail"] = True

    resultat = systeme_garde + fiche_msg + gardes
    apres = estimer_tokens_messages(resultat)
    info.update({
        "compresse": True,
        "tokens_apres": apres,
        "messages_retires": info["messages_retires"],
    })
    return resultat, info


def budget_depuis_env(defaut: int = 30_000) -> int:
    import os
    try:
        n = int(os.environ.get("ATHENA_CONTEXTE_MAX_TOKENS", ""))
        return n if n >= 1024 else defaut
    except Exception:
        return defaut
