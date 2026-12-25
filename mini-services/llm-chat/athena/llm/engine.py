"""Moteur LLM — provider abstrait, pont par défaut vers llm-bridge (:3015).

Le moteur n'est PAS l'autorité : il explique et synthétise à partir des
observations vérifiées. S'il est indisponible, les branches déterministes
continuent de fonctionner (réponses templates).

v10.9.2 (incident P0 « LLM indisponible : HTTP Error 502 ») — RÉSILIENCE :
- Toute erreur du pont est CODIFIÉE : `complete()` retourne
  {"erreur": "<libellé interne stable>", "code": "<CODE>", "detail_interne": …}.
  La chaîne brute (HTTPError urllib « HTTP Error 502: Bad Gateway », corps
  upstream, URL) ne quitte JAMAIS ce module — elle vit uniquement dans
  `detail_interne` (télémétrie/trace serveur, jamais rendue à l'utilisateur).
- `disponible()` lit le drapeau `llm_disponible` du pont v2 (circuit-breaker) :
  un circuit OUVERT court-circuite l'appel LLM immédiatement (latence ~0,
  les crans (c)/(d) prennent le relais sans attendre un timeout).
- Retry interne léger (1 reprise) sur erreur réseau pure (URLError) — le pont
  gère déjà 429/5xx avec backoff, doubler ici ne servirait qu'aux pannes réseau.
- `statut_providers()` : état du pont (/statut, cache 5 s) pour GET /telemetrie.
"""
from __future__ import annotations

import json
import os
import threading
import time
import urllib.error
import urllib.request
from contextvars import ContextVar
from typing import Any

try:
    import httpx as _httpx
except Exception:
    _httpx = None

_URLOPEN_NATIF = urllib.request.urlopen
_HTTPX_LOCK = threading.Lock()
_HTTPX_CLIENT: Any = None


def _client_keepalive() -> Any:
    """Client HTTP keep-alive persistant (httpx) — court-circuité si un test
    monkeypatche urllib.request.urlopen pour conserver 100 % de compatibilité."""
    global _HTTPX_CLIENT
    if _httpx is None or urllib.request.urlopen is not _URLOPEN_NATIF:
        return None
    if _HTTPX_CLIENT is None:
        with _HTTPX_LOCK:
            if _HTTPX_CLIENT is None:
                _HTTPX_CLIENT = _httpx.Client(
                    limits=_httpx.Limits(max_connections=20, max_keepalive_connections=10),
                    timeout=_httpx.Timeout(60.0, connect=5.0),
                )
    return _HTTPX_CLIENT

# v1.3 — mode "sec" déterministe : quand ce ContextVar est True (positionné par
# l'executor pendant l'exécution d'un outil en mode sec), AUCUN chemin ne doit
# appeler le LLM (ex. sélection d'outil MCP par LLM).
MODE_SEC: ContextVar[bool] = ContextVar("athena_mode_sec", default=False)

BRIDGE = os.environ.get("ATHENA_LLM_BRIDGE", "http://127.0.0.1:3015")
TIMEOUT = 60
# v20261005 (effort) : en effort high/xhigh/max la génération amont dépasse
# 60 s (TTFB raisonné mesuré 40-46 s, borne shim 150 s en max) — l'appel pont
# garde alors la même patience que la voie shim. Effort bas : 60 s inchangé.
TIMEOUT_EFFORT = 150
EFFORTS_LONGS = ("high", "xhigh", "max")

# Codes stables retournés par le pont v2 (miroir de index.ts) — utilisables
# pour la télémétrie et les décisions de repli, JAMAIS affichés tels quels.
CODES_CONUS = ("RATE_LIMITED", "TIMEOUT", "UPSTREAM_ERREUR", "CIRCUIT_OUVERT",
               "QUEUE_SATUREE", "REQUETE_INVALIDE", "CACHE_SERVI")

# Libellé interne UNIQUE (jamais un détail HTTP) — il reste dans la trace
# serveur ; l'utilisateur ne voit que la politique de dégradation (N4).
LIBELLE_INDISPONIBLE = "MODELE_INDISPONIBLE"


class MoteurLLM:
    def __init__(self, base: str = BRIDGE):
        self.base = base.rstrip("/")
        self._sante_ts = 0.0
        self._sante = False
        self._llm_dispo = False
        self._statut_ts = 0.0
        self._statut: dict[str, Any] | None = None
        self._modeles: dict[str, Any] | None = None
        self._modeles_ts = 0.0

    @staticmethod
    def _entetes(extra: dict[str, str] | None = None) -> dict[str, str]:
        """En-têtes du pont ; ajoute le jeton partagé s'il est configuré
        (ATHENA_BRIDGE_TOKEN, repli ATHENA_AGENT_TOKEN) — le bridge l'exige
        alors sur TOUTES ses routes, /sante comprise."""
        h = {"Content-Type": "application/json"}
        if extra:
            h.update(extra)
        jeton = os.environ.get("ATHENA_BRIDGE_TOKEN") or os.environ.get("ATHENA_AGENT_TOKEN") or ""
        if jeton:
            h["x-athena-token"] = jeton
        return h

    # ----------------------------------------------------------------- santé
    def disponible(self, cache_s: float = 15.0) -> bool:
        """v10.9.2 : santé = le pont répond ET son circuit n'est pas OUVERT.
        Un circuit ouvert signifie « l'upstream est saturé » : les appels
        seraient condamnés, autant passer immédiatement au mode déterministe."""
        if time.time() - self._sante_ts < cache_s:
            return self._llm_dispo
        ok = False
        llm_dispo = False
        try:
            client = _client_keepalive()
            if client is not None:
                r_hx = client.get(f"{self.base}/sante", headers=self._entetes(), timeout=3.0)
                data = r_hx.json() if r_hx.status_code == 200 else {}
                ok = (r_hx.status_code == 200)
                llm_dispo = bool(data.get("llm_disponible", False))
            else:
                req_sante = urllib.request.Request(f"{self.base}/sante", headers=self._entetes())
                with urllib.request.urlopen(req_sante, timeout=3) as r:
                    data = json.loads(r.read().decode())
                    ok = (r.status == 200)
                    # v20260926d (kimi) : champ absent = on ne sait pas — défaut
                    # False (avant : True via `ok`, un /sante 200 menteur).
                    llm_dispo = bool(data.get("llm_disponible", False))
        except Exception:
            ok = False
        self._sante = ok
        self._llm_dispo = ok and llm_dispo
        self._sante_ts = time.time()
        return self._llm_dispo

    # ------------------------------------------------------------- complétion
    def complete(self, messages: list[dict[str, str]], temperature: float = 0.6,
                 max_tokens: int = 1200, model_id: str | None = None,
                 effort: str | None = None,
                 on_token: Any = None,
                 cancel_event: Any = None,
                 timeout: float | None = None,
                 route: str | None = None,
                 tools: list[dict[str, Any]] | None = None,
                 tool_choice: Any = None) -> dict[str, Any] | None:
        """Complétion via le pont. En cas d'échec, retourne un dict codifié :
        {"erreur": LIBELLE_INDISPONIBLE, "code": <code pont>, "detail_interne": <brut>}.
        Le champ `detail_interne` ne doit JAMAIS être rendu à l'utilisateur.
        v10.9.4 (HUD) : `model_id` (id choisi dans le HUD) est transmis au pont
        qui route DIRECTEMENT vers ce modèle ; en cas d'échec le pont retombe
        sur la cascade et met "repli": true — drapeau NEUTRE qui remonte tel
        quel (jamais de nom de provider ni d'erreur HTTP dans ce champ).
        v1.2 (anti-bâclage) : le dict du pont traverse tel quel — `fin`
        (finish_reason), `provider`, `model`, `repli` inclus quand présents ;
        `temperature` vient de l'appelant (préférence UI via run_agent).
        P0 (audit fainéant) : `effort` (low/medium/high/max) du HUD → pont →
        `reasoning_effort` amont ; valeur absente/invalide = jamais envoyée.
        v20261224 : budget de tokens appliqué avant envoi, streaming temps réel
        via /complete/stream quand `on_token` est fourni, annulation coopérative
        via `cancel_event`."""
        if not messages:
            return None
        from .budget import appliquer_budget, budget_depuis_env
        max_ctx = budget_depuis_env()
        messages_compacts, _info_budget = appliquer_budget(
            messages, max_tokens=max_ctx, reserve_sortie=max_tokens)
        corps_envoye: dict[str, Any] = {"messages": messages_compacts,
                                        "temperature": temperature,
                                        "max_tokens": max_tokens}
        if model_id and model_id.strip() and model_id.strip().lower() != "auto":
            # v20260926d (kimi) : format validé — un id arbitraire ne part
            # pas tel quel au pont.
            mid = model_id.strip()[:120]
            if mid and all(c.isalnum() or c in ":./-_" for c in mid):
                corps_envoye["model"] = mid
        if effort in ("low", "medium", "high", "xhigh", "max"):
            corps_envoye["effort"] = effort
        if route in ("fast", "reasoning", "code", "vision"):
            corps_envoye["route"] = route
        if tools:
            corps_envoye["tools"] = tools[:32]
            if tool_choice is not None:
                corps_envoye["tool_choice"] = tool_choice
        corps = json.dumps(corps_envoye).encode()
        debut = time.time()
        dernier: dict[str, Any] | None = None
        timeout_effort = float(timeout) if timeout else float(
            TIMEOUT_EFFORT if effort in EFFORTS_LONGS else TIMEOUT)

        # --- streaming temps réel : le pont émet des lignes NDJSON ---------
        if on_token is not None:
            resultat_stream = self._complete_stream(corps, timeout_effort, debut, on_token, cancel_event)
            if resultat_stream is not None:
                return resultat_stream
            # pont sans /complete/stream (ancienne version) → repli ci-dessous

        for essai in range(2):  # 1 reprise : uniquement pannes réseau pures
            if cancel_event is not None and cancel_event.is_set():
                return {"erreur": LIBELLE_INDISPONIBLE, "code": "ANNULE",
                        "detail_interne": "annulé par l'utilisateur",
                        "duree_ms": int((time.time() - debut) * 1000)}
            req = urllib.request.Request(f"{self.base}/complete", data=corps,
                                         headers=self._entetes(), method="POST")
            try:
                client = _client_keepalive()
                if client is not None:
                    r_hx = client.post(f"{self.base}/complete", content=corps,
                                       headers=self._entetes(), timeout=timeout_effort)
                    if r_hx.status_code >= 400:
                        try:
                            corps_erreur = r_hx.json()
                        except Exception:
                            corps_erreur = {}
                        code = str(corps_erreur.get("code") or "UPSTREAM_ERREUR")
                        brut = f"HTTP {r_hx.status_code} depuis le pont ({code})"
                        dernier = {"erreur": LIBELLE_INDISPONIBLE, "code": code,
                                   "detail_interne": brut,
                                   "duree_ms": int((time.time() - debut) * 1000)}
                        if code in ("RATE_LIMITED", "CIRCUIT_OUVERT", "QUEUE_SATUREE", "JETON_REQUIS", "ORIGINE_REFUSEE"):
                            break
                        if 400 <= r_hx.status_code < 500 and r_hx.status_code not in (408, 429):
                            break
                        continue
                    data = r_hx.json()
                else:
                    with urllib.request.urlopen(req, timeout=timeout_effort) as r:
                        data = json.loads(r.read().decode())
                data["duree_ms"] = data.get("duree_ms") or int((time.time() - debut) * 1000)
                if on_token is not None and data.get("texte"):
                    try:
                        on_token(data.get("texte"))
                    except Exception:
                        pass
                return data
            except urllib.error.HTTPError as e:
                # v10.9.2 : le corps du pont est JSON structuré {erreur, code}.
                # La chaîne str(e) (« HTTP Error 502: Bad Gateway ») est le
                # vecteur de fuite historique — elle reste ENCAPSULÉE ici.
                try:
                    corps_erreur = json.loads(e.read().decode())
                except Exception:
                    corps_erreur = {}
                code = str(corps_erreur.get("code") or "UPSTREAM_ERREUR")
                brut = f"HTTP {e.code} depuis le pont ({code})"
                dernier = {"erreur": LIBELLE_INDISPONIBLE, "code": code,
                           "detail_interne": brut,
                           "duree_ms": int((time.time() - debut) * 1000)}
                if code in ("RATE_LIMITED", "CIRCUIT_OUVERT", "QUEUE_SATUREE", "JETON_REQUIS", "ORIGINE_REFUSEE"):
                    break  # quota/circuit/auth : une reprise immédiate ne sert à rien
                if 400 <= e.code < 500 and e.code not in (408, 429):
                    break  # 4xx (validation, type, non autorisé) : ne pas rejouer
            except (urllib.error.URLError, TimeoutError, ConnectionError, OSError) as e:
                # v20260926d (kimi) : réseau pur UNIQUEMENT — une reprise peut
                # suffire (HTTPError est déjà traité ci-dessus, pas ici).
                # OSError générique inclus (ex. connection refused des tests),
                # mais PAS les erreurs de contenu (JSON invalide → ci-dessous).
                dernier = {"erreur": LIBELLE_INDISPONIBLE, "code": "PONT_INJOIGNABLE",
                           "detail_interne": f"{type(e).__name__}",
                           "duree_ms": int((time.time() - debut) * 1000)}
            except Exception as e:
                # v20260926d : réponse illisible (JSON corrompu…) — rejouer la
                # requête n'y changerait rien : pas de reprise.
                dernier = {"erreur": LIBELLE_INDISPONIBLE, "code": "REPONSE_ILLISIBLE",
                           "detail_interne": f"{type(e).__name__}",
                           "duree_ms": int((time.time() - debut) * 1000)}
                break
        return dernier

    def _complete_stream(self, corps: bytes, timeout_s: float, debut: float,
                         on_token: Any, cancel_event: Any) -> dict[str, Any] | None:
        """POST /complete/stream (NDJSON {type:'token'|'final'|'erreur'}).

        Retourne le dict final, ou None si le pont ne connaît pas la route
        (404) pour laisser l'appelant retomber sur /complete."""
        req = urllib.request.Request(f"{self.base}/complete/stream", data=corps,
                                     headers=self._entetes(), method="POST")
        final: dict[str, Any] | None = None
        texte_acc = ""
        try:
            with urllib.request.urlopen(req, timeout=timeout_s) as r:
                for ligne_brute in r:
                    if cancel_event is not None and cancel_event.is_set():
                        try:
                            r.close()
                        except Exception:
                            pass
                        return {"erreur": LIBELLE_INDISPONIBLE, "code": "ANNULE",
                                "detail_interne": "annulé par l'utilisateur",
                                "texte": texte_acc,
                                "duree_ms": int((time.time() - debut) * 1000)}
                    ligne = ligne_brute.decode("utf-8", "replace").strip()
                    if not ligne:
                        continue
                    try:
                        ev = json.loads(ligne)
                    except Exception:
                        continue
                    typ = ev.get("type")
                    if typ == "token":
                        t = str(ev.get("texte") or "")
                        if t:
                            texte_acc += t
                            try:
                                on_token(t)
                            except Exception:
                                pass
                    elif typ == "final":
                        final = dict(ev)
                        final.pop("type", None)
                    elif typ == "erreur":
                        return {"erreur": LIBELLE_INDISPONIBLE,
                                "code": str(ev.get("code") or "UPSTREAM_ERREUR"),
                                "detail_interne": str(ev.get("detail") or ev.get("erreur") or ""),
                                "duree_ms": int((time.time() - debut) * 1000)}
        except urllib.error.HTTPError as e:
            if e.code == 404:
                return None
            try:
                err = json.loads(e.read().decode())
            except Exception:
                err = {}
            return {"erreur": LIBELLE_INDISPONIBLE,
                    "code": str(err.get("code") or "UPSTREAM_ERREUR"),
                    "detail_interne": f"HTTP {e.code} depuis le pont",
                    "duree_ms": int((time.time() - debut) * 1000)}
        except (urllib.error.URLError, TimeoutError, ConnectionError, OSError) as e:
            if texte_acc:
                return {"texte": texte_acc, "fin": None, "duree_ms": int((time.time() - debut) * 1000)}
            return {"erreur": LIBELLE_INDISPONIBLE, "code": "PONT_INJOIGNABLE",
                    "detail_interne": f"{type(e).__name__}",
                    "duree_ms": int((time.time() - debut) * 1000)}
        except Exception as e:
            if texte_acc:
                return {"texte": texte_acc, "fin": None, "duree_ms": int((time.time() - debut) * 1000)}
            return {"erreur": LIBELLE_INDISPONIBLE, "code": "REPONSE_ILLISIBLE",
                    "detail_interne": f"{type(e).__name__}",
                    "duree_ms": int((time.time() - debut) * 1000)}
        if final is None:
            if texte_acc:
                final = {"texte": texte_acc, "fin": None}
            else:
                return {"erreur": LIBELLE_INDISPONIBLE, "code": "UPSTREAM_ERREUR",
                        "detail_interne": "flux sans texte", "duree_ms": int((time.time() - debut) * 1000)}
        final["duree_ms"] = final.get("duree_ms") or int((time.time() - debut) * 1000)
        if not final.get("texte"):
            final["texte"] = texte_acc
        return final

    # ------------------------------------------------------------- recherche
    def search(self, query: str, num: int = 6) -> dict[str, Any] | None:
        corps = json.dumps({"query": query, "num": num}).encode()
        req = urllib.request.Request(f"{self.base}/search", data=corps,
                                     headers=self._entetes(), method="POST")
        try:
            with urllib.request.urlopen(req, timeout=30) as r:
                return json.loads(r.read().decode())
        except Exception:
            # v10.9.2 : code stable, pas de chaîne brute (le pont logue le détail).
            return {"erreur": "RECHERCHE_INDISPONIBLE"}

    # ------------------------------------------------------------- télémétrie
    def statut_providers(self, cache_s: float = 5.0) -> dict[str, Any]:
        """État du pont v2 (circuit, compteurs, providers) — télémétrie seule."""
        if self._statut is not None and time.time() - self._statut_ts < cache_s:
            return self._statut
        try:
            req_statut = urllib.request.Request(f"{self.base}/statut", headers=self._entetes())
            with urllib.request.urlopen(req_statut, timeout=2) as r:
                self._statut = json.loads(r.read().decode())
        except Exception:
            self._statut = {"dispo": False, "erreur": "PONT_INJOIGNABLE"}
        self._statut_ts = time.time()
        return self._statut

    # --------------------------------------------------------- modèles (HUD)
    def liste_modeles(self, rafraichir: bool = False) -> dict[str, Any]:
        """v10.9.4 (HUD) : liste des modèles exposés par le pont — cloud
        (catalogue pollinations + zai) et locaux détectés (best-effort).
        GET /modeles (cache court) ou POST /modeles (rafraîchissement forcé :
        re-catalogue + re-scan locaux). Jamais bloquant : en cas de pont
        injoignable → {modeles: [], dispo: False} — le HUD affichera juste
        la sélection « auto » et la cascade par défaut continue de servir."""
        cache = self._modeles
        if not rafraichir and cache is not None and time.time() - self._modeles_ts < 5.0:
            return cache
        methode = "POST" if rafraichir else "GET"
        req = urllib.request.Request(f"{self.base}/modeles", headers=self._entetes(), method=methode)
        try:
            with urllib.request.urlopen(req, timeout=14 if rafraichir else 6) as r:
                data = json.loads(r.read().decode())
            self._modeles = {"dispo": True,
                             "modeles": [m for m in data.get("models", [])
                                         if isinstance(m, dict) and m.get("id")]}
            self._modeles_ts = time.time()
            return self._modeles
        except Exception:
            pass
        # v20260926d (kimi) : un échec transitoire ne doit pas effacer une
        # liste valide déjà en cache — on la ressert telle quelle.
        if self._modeles is None:
            self._modeles = {"dispo": False, "modeles": []}
            self._modeles_ts = time.time()
        return self._modeles


MOTEUR = MoteurLLM()
