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

from typing import Any

CHARS_PAR_JETON = 4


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
    gardes: list[dict[str, Any]] = []
    for m in reversed(autres):
        if reste <= 8:
            info["messages_retires"] += 1
            continue
        contenu = str(m.get("content") or "") if isinstance(m, dict) else ""
        max_chars = max(0, (reste - 4) * CHARS_PAR_JETON)
        if len(contenu) > max_chars:
            m2 = {**m, "content": _tronquer_milieu(contenu, max_chars)}
            info["messages_tronques"] += 1
        else:
            m2 = m
        gardes.append(m2)
        reste -= 4 + estimer_tokens_texte(str(m2.get("content") or ""))
    gardes.reverse()
    resultat = systeme_garde + gardes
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
