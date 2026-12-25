"""Executor — exécute une action via le registre d'outils, en mesurant le réel."""
from __future__ import annotations

import json
import threading
import time
from typing import Any

from ..llm.engine import MODE_SEC
from ..tools import mcp as tmcp
from ..tools import registry as reg
from ..tools import enregistres  # noqa: F401 — enregistre les outils au registre
from .state import Action, Observation

# Outils de lecture pure mémorisables au sein d'un même run (évite les
# ré-exécutions identiques lors d'une replanification).
_OUTILS_MEMOISABLES = frozenset({"recherche_fichiers", "recherche_web", "mcp_inventaire"})
_FALLBACK_LOCK = threading.Lock()


def _verrou_etat(state) -> threading.Lock:
    lk = getattr(state, "_lock", None)
    if lk is not None:
        return lk
    with _FALLBACK_LOCK:
        lk = getattr(state, "_lock", None)
        if lk is None:
            lk = threading.Lock()
            try:
                setattr(state, "_lock", lk)
            except Exception:
                return _FALLBACK_LOCK
        return lk


def executer(action: Action, state) -> Observation:
    """outil → résultat réel (jamais une simulation narrative)."""
    if action.type == "outil":
        nom = action.outil
        verrou = _verrou_etat(state)
        if nom not in reg.REGISTRE:
            obs = Observation(action=action, outil=nom, succes=False,
                              erreurs=[f"outil inconnu : {nom}"], id=f"O-{state.etape_courante:02d}")
            with verrou:
                state.erreurs.append({"type": "outil_indisponible", "outil": nom})
            return obs
        # Garde HITL : si l'outil MCP est classé mutant/écriture et qu'un canal
        # d'approbation humaine est branché sur le run, exiger validation avant
        # exécution.
        args_exec = dict(action.arguments)
        demander_hitl = getattr(state, "demander_approbation", None)
        if callable(demander_hitl) and nom.startswith("mcp:"):
            parts = nom.split(":", 2)
            if len(parts) == 3 and tmcp.outil_est_mutant(parts[1], parts[2]):
                decision = demander_hitl(nom, args_exec, None)
                if not isinstance(decision, dict) or decision.get("decision") not in ("allow", "edit"):
                    raison = (decision or {}).get("raison", "refus") if isinstance(decision, dict) else "refus"
                    return Observation(
                        action=action, outil=nom, succes=False,
                        resultat={"statut": "REFUSE_HITL", "raison": f"Approbation humaine refusée ({raison})"},
                        erreurs=[f"approbation refusée ({raison})"],
                        duree_ms=0, id=f"O-{state.etape_courante:02d}",
                    )
                if decision.get("decision") == "edit" and isinstance(decision.get("payload"), dict):
                    args_exec.update(decision["payload"])
        cle_cache = None
        if nom in _OUTILS_MEMOISABLES:
            try:
                cle_cache = nom + ":" + json.dumps(args_exec, sort_keys=True, ensure_ascii=False, default=str)
                with verrou:
                    cache_run = getattr(state, "_cache_outils", None)
                    entree = cache_run.get(cle_cache) if isinstance(cache_run, dict) else None
                if entree is not None:
                    return Observation(action=action, outil=nom, succes=entree["succes"],
                                       resultat=entree["resultat"], erreurs=list(entree["erreurs"]),
                                       duree_ms=0, id=f"O-{state.etape_courante:02d}")
            except Exception:
                cle_cache = None
        debut = time.time()
        jeton = MODE_SEC.set(getattr(state, "mode", "auto") == "sec")
        try:
            resultat = reg.executer(nom, args_exec)
            succes = resultat.get("statut") not in ("ERREUR",)
        except Exception as e:
            resultat, succes = {"statut": "ERREUR", "raison": f"{type(e).__name__}: {e}"}, False
        finally:
            MODE_SEC.reset(jeton)
        erreurs = [] if succes else [resultat.get("raison", "échec outil")]
        if cle_cache is not None and succes:
            with verrou:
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
