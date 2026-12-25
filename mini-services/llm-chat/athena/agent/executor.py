"""Executor — exécute une action via le registre d'outils, en mesurant le réel."""
from __future__ import annotations

import json
import time
from typing import Any

from ..llm.engine import MODE_SEC
from ..tools import registry as reg
from ..tools import enregistres  # noqa: F401 — enregistre les outils au registre
from .state import Action, Observation

# Outils de lecture pure mémorisables au sein d'un même run (évite les
# ré-exécutions identiques lors d'une replanification).
_OUTILS_MEMOISABLES = frozenset({"recherche_fichiers", "recherche_web", "mcp_inventaire"})


def executer(action: Action, state) -> Observation:
    """outil → résultat réel (jamais une simulation narrative)."""
    if action.type == "outil":
        nom = action.outil
        if nom not in reg.REGISTRE:
            obs = Observation(action=action, outil=nom, succes=False,
                              erreurs=[f"outil inconnu : {nom}"], id=f"O-{state.etape_courante:02d}")
            state.erreurs.append({"type": "outil_indisponible", "outil": nom})
            return obs
        cle_cache = None
        if nom in _OUTILS_MEMOISABLES:
            try:
                cle_cache = nom + ":" + json.dumps(action.arguments, sort_keys=True, ensure_ascii=False, default=str)
                cache_run = getattr(state, "_cache_outils", None)
                if isinstance(cache_run, dict) and cle_cache in cache_run:
                    c = cache_run[cle_cache]
                    return Observation(action=action, outil=nom, succes=c["succes"],
                                       resultat=c["resultat"], erreurs=list(c["erreurs"]),
                                       duree_ms=0, id=f"O-{state.etape_courante:02d}")
            except Exception:
                cle_cache = None
        debut = time.time()
        jeton = MODE_SEC.set(getattr(state, "mode", "auto") == "sec")
        try:
            resultat = reg.executer(nom, dict(action.arguments))
            succes = resultat.get("statut") not in ("ERREUR",)
        except Exception as e:
            resultat, succes = {"statut": "ERREUR", "raison": f"{type(e).__name__}: {e}"}, False
        finally:
            MODE_SEC.reset(jeton)
        erreurs = [] if succes else [resultat.get("raison", "échec outil")]
        if cle_cache is not None and succes:
            cache_run = getattr(state, "_cache_outils", None)
            if not isinstance(cache_run, dict):
                cache_run = {}
                try:
                    setattr(state, "_cache_outils", cache_run)
                except Exception:
                    pass
            cache_run[cle_cache] = {"succes": succes, "resultat": resultat, "erreurs": erreurs}
        return Observation(action=action, outil=nom, succes=succes, resultat=resultat,
                           erreurs=erreurs,
                           duree_ms=int((time.time() - debut) * 1000), id=f"O-{state.etape_courante:02d}")
    # actions raisonner/verifier/final gérées dans agent.py
    return Observation(action=action, outil=action.outil or action.type, succes=False,
                       erreurs=["action non exécutable par l'executor"], id=f"O-{state.etape_courante:02d}")
