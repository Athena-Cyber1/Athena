"""Athéna v10.6 — serveur HTTP MINCE (spécification point 29 : HTTP → Agent).

Toute l'intelligence vit dans athena/ ; ce fichier ne fait que :
POST /chat               → run_agent() (attachments[] → FILE_DATA, ids validés)
                           + option skill (id court) pour forcer un playbook
GET  /skills             → registre de skills du planner (lecture seule)
POST /entrainer          → corpus (paire Q/R dédoublonnée par (question, source))
GET  /entrainer          → état (conversations = fils distincts)
DELETE /entrainer        → purge conversations (exige {confirm:true}, F1)
GET  /files              → liste harmonisée (status/kind/sha256/taille, F7)
GET  /files/{id}         → fiche d'un fichier ; /files/{id}/contenu → texte brut (F9)
DELETE /files/{id}       → purge réelle d'un fichier (F4)
POST /files/ingest       → ingestion multipart (exécutables refusés, F14)
GET  /sante              → santé
"""
from __future__ import annotations

import asyncio
from contextlib import asynccontextmanager
import json
import re
import sys
import threading
import time
import traceback
from pathlib import Path
from urllib.parse import quote

sys.path.insert(0, str(Path(__file__).resolve().parent))

from fastapi import FastAPI, File, HTTPException, Request, UploadFile  # noqa: E402
from fastapi.exceptions import RequestValidationError  # noqa: E402
from fastapi.responses import JSONResponse, Response, StreamingResponse  # noqa: E402
from pydantic import BaseModel, Field  # noqa: E402

import uuid  # noqa: E402

# v20260926d (kimi) : plafond d'ingestion (protection RAM du sidecar).
MAX_OCTETS_INGEST = 50 * 1024 * 1024

from athena import __version__  # noqa: E402
from athena.agent import skills as skill_reg  # noqa: E402 — enregistre les skills
from athena.agent.agent import run_agent  # noqa: E402
from athena.llm.engine import MOTEUR  # noqa: E402
from athena.memory import store as memoire  # noqa: E402
from athena.tools import files as tfiles  # noqa: E402
from athena.tools import mcp as tmcp  # noqa: E402 — pont MCP (serveurs externes)

@asynccontextmanager
async def _lifespan(_app: FastAPI):
    try:
        yield
    finally:
        try:
            tmcp.fermer_tout()
        except Exception:
            pass
        try:
            memoire.fermer_connexions()
        except Exception:
            pass


app = FastAPI(title="Athéna", version=__version__, docs_url=None, redoc_url=None, lifespan=_lifespan)


# ============================================================================
# v20261224 — orchestration : runs asynchrones, SSE, annulation, trace_id,
# idempotence par message_id. La mémoire SQLite reste la source de vérité des
# fils ; les runs vivants sont en mémoire et journalisés dans SQLite.
# ============================================================================

_RUNS: dict[str, dict] = {}
_RUNS_LOCK = threading.RLock()
_RUNS_MAX = 200
_RUN_EVENTS_MAX = 600  # borne mémoire RAM par run (évite la fuite sur les longs streams)


@app.middleware("http")
async def _middleware_trace(request: Request, call_next):
    trace_id = (request.headers.get("x-trace-id") or uuid.uuid4().hex[:12]).strip()[:64]
    request.state.trace_id = trace_id
    reponse = await call_next(request)
    reponse.headers.setdefault("x-trace-id", trace_id)
    reponse.headers.setdefault("x-request-id", trace_id)
    return reponse


@app.exception_handler(RequestValidationError)
async def _validation_exception(request: Request, exc: RequestValidationError):
    trace_id = getattr(request.state, "trace_id", uuid.uuid4().hex[:12])
    erreurs = []
    for err in exc.errors()[:10]:
        loc = [str(x) for x in (err.get("loc") or [])]
        erreurs.append({"loc": loc, "msg": str(err.get("msg") or "invalide"),
                        "type": str(err.get("type") or "validation")})
    if erreurs:
        detail = "requête invalide : " + ".".join(erreurs[0]["loc"]) + " — " + erreurs[0]["msg"]
    else:
        detail = "requête invalide"
    return JSONResponse(
        status_code=422,
        content={
            "erreur": detail,
            "detail": detail,
            "code": "HTTP_422",
            "status": 422,
            "title": detail,
            "trace_id": trace_id,
            "erreurs": erreurs,
        },
        headers={"x-trace-id": trace_id},
    )


@app.exception_handler(HTTPException)
async def _http_exception(request: Request, exc: HTTPException):
    trace_id = getattr(request.state, "trace_id", uuid.uuid4().hex[:12])
    detail = exc.detail if isinstance(exc.detail, str) else "requête invalide"
    return JSONResponse(
        status_code=exc.status_code,
        content={
            "erreur": detail,
            "detail": detail,
            "code": f"HTTP_{exc.status_code}",
            "status": exc.status_code,
            "title": detail,
            "trace_id": trace_id,
        },
        headers={"x-trace-id": trace_id},
    )


def _run_creer(run_id: str, fil_id: str | None, message_id: str | None,
               payload: dict | None = None, statut: str = "queued") -> dict:
    maintenant = time.time()
    rec = {
        "run_id": run_id,
        "fil_id": fil_id or "",
        "message_id": message_id or "",
        "statut": statut,
        "events": [],
        "seq": 0,
        "cond": threading.Condition(),
        "annuler": threading.Event(),
        "approvals": {},
        "resultat": None,
        "erreur": None,
        "cree": maintenant,
        "maj": maintenant,
    }
    with _RUNS_LOCK:
        # Éviction des plus anciens runs terminés si le plafond est atteint.
        if len(_RUNS) >= _RUNS_MAX:
            termines = sorted(
                (r for r in _RUNS.values() if r["statut"] in ("done", "error", "cancelled")),
                key=lambda r: r["maj"])
            for r in termines[: max(1, len(_RUNS) - _RUNS_MAX + 1)]:
                _RUNS.pop(r["run_id"], None)
        _RUNS[run_id] = rec
    try:
        memoire.run_creer(run_id, fil_id, message_id, payload, statut)
    except Exception as e:
        print(f"[serveur] run_creer SQLite : {type(e).__name__}: {e}", flush=True)
    return rec


def _run_emit(run_id: str, evenement: dict) -> None:
    rec = None
    with _RUNS_LOCK:
        rec = _RUNS.get(run_id)
    if rec is None:
        return
    ev = dict(evenement)
    ev.setdefault("run_id", run_id)
    with rec["cond"]:
        rec["seq"] += 1
        ev["_seq"] = rec["seq"]
        rec["events"].append(ev)
        if len(rec["events"]) > _RUN_EVENTS_MAX:
            # Purge les plus anciens jetons unitaires tout en gardant les événements structurels.
            non_tokens = [e for e in rec["events"] if e.get("type") != "token"]
            tokens = [e for e in rec["events"] if e.get("type") == "token"]
            reste_tok = max(50, _RUN_EVENTS_MAX - len(non_tokens))
            rec["events"] = sorted(non_tokens + tokens[-reste_tok:], key=lambda e: int(e.get("_seq", 0)))
        rec["maj"] = time.time()
        rec["cond"].notify_all()
    # Journalisation SQLite : les jetons unitaires ne sont pas persistés un à
    # un (volume) ; le résultat final et les étapes le sont pour la reprise.
    if ev.get("type") != "token":
        try:
            memoire.run_evenement(run_id, rec["seq"], {k: v for k, v in ev.items() if k != "_seq"})
        except Exception:
            pass


def _run_terminer(run_id: str, statut: str, resultat: dict | None = None,
                  erreur: str | None = None) -> None:
    with _RUNS_LOCK:
        rec = _RUNS.get(run_id)
    if rec is None:
        return
    with rec["cond"]:
        rec["statut"] = statut
        rec["resultat"] = resultat
        rec["erreur"] = erreur
        rec["maj"] = time.time()
        rec["cond"].notify_all()
    try:
        memoire.run_maj(run_id, statut=statut, resultat=resultat, erreur=erreur)
    except Exception:
        pass


def _run_get(run_id: str) -> dict | None:
    with _RUNS_LOCK:
        rec = _RUNS.get(run_id)
    if rec is not None:
        return rec
    # Après redémarrage : reconstruire une vue minimale depuis SQLite.
    try:
        lu = memoire.run_lire(run_id)
    except Exception:
        lu = None
    if lu is None:
        return None
    return {
        "run_id": run_id,
        "fil_id": lu.get("fil_id", ""),
        "statut": lu.get("statut", "done"),
        "events": [],
        "seq": 0,
        "cond": threading.Condition(),
        "annuler": threading.Event(),
        "resultat": lu.get("resultat"),
        "erreur": lu.get("erreur"),
        "cree": lu.get("cree"),
        "maj": lu.get("maj"),
        "persiste": True,
    }


async def _run_sse(run_id: str, after_seq: int = 0, request: Request | None = None):
    """Générateur SSE asynchrone : ne bloque pas le threadpool AnyIO et détecte
    immédiatement la déconnexion client ; heartbeat 15 s."""
    rec = _run_get(run_id)
    if rec is None:
        yield "event: error\ndata: {\"erreur\": \"run introuvable\", \"code\": \"RUN_INTROUVABLE\"}\n\n"
        return
    seq = int(after_seq or 0)
    # Run rechargé depuis SQLite (process redémarré) : événements persistés.
    if rec.get("persiste"):
        evenements = memoire.run_lire_evenements(run_id, seq)
        for ev in evenements:
            s = int(ev.pop("_seq", 0))
            typ = ev.get("type", "message")
            yield f"id: {s}\nevent: {typ}\ndata: {json.dumps(ev, ensure_ascii=False, default=str)}\n\n"
        if rec.get("resultat") is not None and rec.get("statut") == "done":
            r = dict(rec["resultat"])
            yield f"event: final\ndata: {json.dumps({'type': 'final', **r}, ensure_ascii=False, default=str)}\n\n"
        return
    dernier_ping = time.monotonic()
    while True:
        if request is not None:
            try:
                if await request.is_disconnected():
                    break
            except Exception:
                pass
        with rec["cond"]:
            lot = [dict(e) for e in rec["events"] if int(e.get("_seq", 0)) > seq]
            terminal = rec["statut"] in ("done", "error", "cancelled")
        if lot:
            for ev in lot:
                s = int(ev.get("_seq", 0))
                seq = max(seq, s)
                typ = ev.get("type", "message")
                yield f"id: {s}\nevent: {typ}\ndata: {json.dumps({k: v for k, v in ev.items() if k != '_seq'}, ensure_ascii=False, default=str)}\n\n"
            dernier_ping = time.monotonic()
        if terminal:
            with rec["cond"]:
                reste = [dict(e) for e in rec["events"] if int(e.get("_seq", 0)) > seq]
            for ev in reste:
                s = int(ev.get("_seq", 0))
                seq = max(seq, s)
                typ = ev.get("type", "message")
                yield f"id: {s}\nevent: {typ}\ndata: {json.dumps({k: v for k, v in ev.items() if k != '_seq'}, ensure_ascii=False, default=str)}\n\n"
            if rec["statut"] == "error":
                yield f"event: error\ndata: {json.dumps({'type': 'error', 'erreur': rec.get('erreur') or 'erreur interne', 'code': 'RUN_ERREUR', 'run_id': run_id}, ensure_ascii=False)}\n\n"
            break
        if not lot:
            if time.monotonic() - dernier_ping >= 15.0:
                dernier_ping = time.monotonic()
                yield ": ping\n\n"
            await asyncio.sleep(0.05)


def _run_demander_approbation(
    run_id: str,
    outil: str,
    args: dict | None = None,
    diff: str | None = None,
    timeout: float = 120.0,
) -> dict:
    """Met un run en attente d'approbation humaine (HITL) et émet approval.required."""
    rec = _run_get(run_id)
    if rec is None or rec.get("persiste"):
        return {"decision": "deny", "raison": "run_indisponible"}
    approval_id = f"apr-{uuid.uuid4().hex[:10]}"
    evt = threading.Event()
    entree = {
        "approval_id": approval_id,
        "outil": outil,
        "args": args or {},
        "diff": diff,
        "event": evt,
        "decision": None,
        "payload": None,
        "cree": time.time(),
    }
    with rec["cond"]:
        rec.setdefault("approvals", {})[approval_id] = entree
        ancien_statut = rec["statut"]
        rec["statut"] = "waiting_approval"
        rec["maj"] = time.time()
        rec["cond"].notify_all()
    _run_emit(run_id, {
        "type": "approval.required",
        "approval_id": approval_id,
        "outil": outil,
        "args": args or {},
        **({"diff": diff} if diff is not None else {}),
    })
    echeance = time.time() + max(0.1, float(timeout))
    while not evt.is_set() and not rec["annuler"].is_set():
        reste = echeance - time.time()
        if reste <= 0:
            break
        evt.wait(timeout=min(0.25, reste))
    with rec["cond"]:
        rec.get("approvals", {}).pop(approval_id, None)
        if rec["statut"] == "waiting_approval":
            rec["statut"] = "cancelled" if rec["annuler"].is_set() else (ancien_statut or "running")
            rec["maj"] = time.time()
            rec["cond"].notify_all()
    if rec["annuler"].is_set():
        decision = "deny"
        raison = "annule"
    elif not evt.is_set():
        decision = "deny"
        raison = "timeout"
    else:
        decision = entree.get("decision") or "deny"
        raison = "humain"
    _run_emit(run_id, {
        "type": "approval.resolved",
        "approval_id": approval_id,
        "decision": decision,
        "raison": raison,
    })
    return {"approval_id": approval_id, "decision": decision, "raison": raison, "payload": entree.get("payload")}


class RequeteApprobation(BaseModel):
    approval_id: str = Field(min_length=1, max_length=80)
    decision: str = Field(pattern="^(allow|deny|edit)$")
    payload: dict | None = None


class MessageHistorique(BaseModel):
    role: str = Field(pattern="^(utilisateur|assistant)$")
    contenu: str


class PieceJointe(BaseModel):
    """v10.3 — pièce jointe transmise par la passerelle (file_id + nom)."""
    file_id: str = Field(min_length=1, max_length=200)
    name: str | None = Field(default=None, max_length=300)


class RequeteChat(BaseModel):
    question: str = Field(min_length=1, max_length=64000)
    historique: list[MessageHistorique] = []
    fil_id: str | None = Field(default=None, max_length=120)
    options: dict = {}
    attachments: list[PieceJointe] = []
    # v10.9.4 (HUD) : modèle choisi côté UI (id complet « genre:nom »).
    # Optionnel : absent/vide/"auto" → cascade par défaut inchangée.
    model_id: str | None = Field(default=None, max_length=120)
    # v1.2 (anti-bâclage, item 12) : température préférée de l'UI (0..2).
    # None = défauts raisonnés du moteur. Validée ici, transmise au moteur.
    temperature: float | None = Field(default=None)
    # P0 (audit fainéant) : effort de raisonnement du HUD (low/medium/high/xhigh/max)
    # — transmis jusqu'au pont (reasoning_effort nvidia). None = défaut modèle.
    effort: str | None = Field(default=None, max_length=8)
    # v10.10 — skill forcé (id court, ex. « math-exact »). Absent/vide →
    # sélection automatique par type de tâche / motifs.
    skill: str | None = Field(default=None, max_length=64)
    # v20261224 — orchestration : idempotence par message_id, run_id client
    # optionnel, trace_id, et mode delta (le client n'envoie que le nouveau
    # message ; l'historique vient du fil SQLite serveur).
    message_id: str | None = Field(default=None, max_length=120)
    run_id: str | None = Field(default=None, max_length=80)
    trace_id: str | None = Field(default=None, max_length=64)
    delta: bool = False


class RequeteEntrainement(BaseModel):
    question: str = Field(min_length=1, max_length=2000)
    reponse_attendue: str = Field(min_length=1, max_length=4000)


class RequeteConfirmation(BaseModel):
    """v10.6 (F1) : toute purge exige une confirmation EXPLICITE du corps —
    plus aucun wipe possible par un DELETE nu."""
    confirm: bool = False


@app.get("/sante")
def sante() -> dict:
    dispo = MOTEUR.disponible()
    return {"ok": True, "service": "athena", "version": __version__,
            "llm": dispo, "llm_disponible": dispo, "memoire": memoire.stat()}


@app.get("/telemetrie/scorecard")
def telemetrie_scorecard() -> dict:
    """Scorecard de performance réelle par type de tâche (taux de succès, durée)."""
    return memoire.scorecard_modeles()


@app.get("/skills")
def skills_liste() -> dict:
    """v10.10 — registre de skills (playbooks du planner) : lecture seule.
    Chaque skill porte son type de tâche, ses outils, le genre de
    vérificateur et s'il repose sur l'autorité déterministe."""
    return {"skills": skill_reg.lister()}


class RequeteMCP(BaseModel):
    """Appel d'un outil d'un serveur MCP branché (blender, gdrive, …).

    v1.3 : `confirme: true` est exigé pour les outils mutants/écriture (les
    outils de lecture seule restent appelables sans confirmation)."""
    serveur: str = Field(min_length=1, max_length=80)
    outil: str = Field(min_length=1, max_length=120)
    arguments: dict = {}
    confirme: bool = False


@app.get("/mcp")
def mcp_liste(force: bool = False) -> dict:
    """MCP — inventaire des serveurs branchés (mcp.json) : état + outils.
    Premier appel = démarrage réel des sous-processus (une quinzaine de
    secondes), ensuite lecture de l'état. Un serveur en échec est répertorié
    avec sa cause, jamais remonté en erreur HTTP."""
    return tmcp.connecter(force=force)


@app.post("/mcp/appel")
def mcp_appel_route(req: RequeteMCP):
    """Appel synchrone d'un outil MCP — résultat du serveur, erreur codée sinon.
    Outil mutant/écriture sans `confirme:true` → 428 (confirmation requise)."""
    if tmcp.outil_est_mutant(req.serveur, req.outil) and not req.confirme:
        return JSONResponse(status_code=428, content={
            "statut": "UNKNOWN",
            "confirmation_requise": True,
            "raison": ("confirmation requise : cet outil MCP est classé mutant/écriture — "
                       "renvoyer {\"confirme\": true} après approbation utilisateur"),
            "serveur": req.serveur, "outil": req.outil,
        })
    return tmcp.appeler(req.serveur, req.outil, req.arguments)


@app.get("/telemetrie")
def telemetrie() -> dict:
    """v10.9 — canari de sortie : distribution des classes terminales
    (outillee / modele / hegdee / inconnu_honnete / politique /
    conversationnelle) par domaine, compteur de non-réponses détectées (doit
    tendre vers 0), v10.9.1 DIVERSITÉ des sorties (signatures uniques,
    taux_unique_pct, top_repetees) et v10.9.2 ÉTAT PROVIDERS (circuit,
    compteurs du pont LLM — télémétrie infrastructure, aucune chaîne brute)."""
    distribution = memoire.distribution_sortie()
    # v10.9.2 : état du pont LLM (best-effort, timeout court, cache 5 s).
    try:
        distribution["providers"] = MOTEUR.statut_providers()
    except Exception:
        distribution["providers"] = {"dispo": False, "erreur": "PONT_INJOIGNABLE"}
    with _RUNS_LOCK:
        recs = list(_RUNS.values())
    distribution["runs"] = {
        "actifs": sum(1 for r in recs if r["statut"] in ("queued", "running")),
        "total_memoire": len(recs),
        "par_statut": {
            s: sum(1 for r in recs if r["statut"] == s)
            for s in ("queued", "running", "done", "error", "cancelled")
        },
    }
    return distribution


_VALID_RUN_ID = re.compile(r"^[A-Za-z0-9_.-]{3,80}$")


def _run_id_depuis(client: str | None) -> str:
    if client and _VALID_RUN_ID.match(client):
        return client
    return f"run-{uuid.uuid4().hex[:12]}"


def _args_chat(req: RequeteChat) -> tuple[dict | None, JSONResponse | None]:
    """Construit les arguments de run_agent + fil canonique ; erreur 400 sinon."""
    try:
        max_etapes = int(req.options.get("max_etapes", 14))
    except (TypeError, ValueError):
        max_etapes = 14
    max_etapes = max(1, min(32, max_etapes))
    mode = req.options.get("mode", "auto")
    fil_id = req.fil_id or f"fil-{uuid.uuid4().hex[:8]}"
    historique = [{"role": m.role, "contenu": m.contenu} for m in req.historique][-20:]
    # v20261224 — source de vérité serveur : en mode delta (ou historique vide
    # avec fil_id + delta), l'historique est relu depuis le fil SQLite.
    if req.delta and not historique:
        try:
            messages = memoire.fil_messages(fil_id, limite=20)
        except Exception:
            messages = []
        historique = [
            {"role": m.get("role"), "contenu": m.get("contenu", "")}
            for m in messages
            if m.get("role") in ("utilisateur", "assistant") and m.get("contenu")
        ]
    pieces = [{"file_id": p.file_id, "name": p.name} for p in req.attachments][:10]
    inconnus = [p["file_id"] for p in pieces if memoire.lire_fichier(p["file_id"]) is None]
    if inconnus:
        return None, JSONResponse(status_code=400, content={
            "erreur": "fichier(s) joint(s) introuvable(s) dans le registre : "
                      + ", ".join(inconnus),
            "fichiers_inconnus": inconnus,
            "code": "FICHIERS_INCONNUS",
        })
    temperature = req.temperature
    if temperature is not None:
        try:
            temperature = float(temperature)
        except (TypeError, ValueError):
            temperature = None
        if temperature is not None and not (0.0 <= temperature <= 2.0):
            temperature = None
    effort = req.effort if req.effort in ("low", "medium", "high", "xhigh", "max") else None
    sous_agent = req.options.get("sous_agent")
    sous_agent_mode = None
    if isinstance(sous_agent, bool):
        sous_agent_mode = "1" if sous_agent else "0"
    elif isinstance(sous_agent, str) and sous_agent.strip():
        sous_agent_mode = sous_agent.strip().lower()
    args = {
        "question": req.question,
        "historique": historique,
        "fil_id": fil_id,
        "max_etapes": max_etapes,
        "mode": mode,
        "attachments": pieces,
        "model_id": (req.model_id or None),
        "skill": (req.skill or None),
        "temperature": temperature,
        "effort": effort,
    }
    if sous_agent_mode is not None:
        args["sous_agent_mode"] = sous_agent_mode
    return args, None


def _executer_run(run_id: str, args: dict, trace_id: str) -> None:
    rec = _run_get(run_id)
    if rec is None:
        return
    rec["statut"] = "running"
    try:
        memoire.run_maj(run_id, statut="running")
    except Exception:
        pass

    def _emettre(ev: dict) -> None:
        if not isinstance(ev, dict):
            return
        if ev.get("type") == "final":
            return  # le final est émis une seule fois par _executer_run
        _run_emit(run_id, ev)

    args_run = dict(args)
    args_run["emetteur"] = _emettre
    args_run["cancel_event"] = rec["annuler"]
    args_run["run_id"] = run_id
    args_run["trace_id"] = trace_id
    args_run["demander_approbation"] = lambda outil, a=None, d=None: _run_demander_approbation(run_id, outil, a, d)
    try:
        resultat = run_agent(**args_run)
        annule = bool(rec["annuler"].is_set() or resultat.get("annule"))
        statut = "cancelled" if annule else "done"
        _run_emit(run_id, {"type": "final", **resultat})
        _run_terminer(run_id, statut, resultat)
    except Exception as e:
        print(f"[serveur] erreur interne run {run_id} : {type(e).__name__}: {e}", flush=True)
        traceback.print_exc()
        msg = "une erreur interne est survenue côté moteur"
        _run_emit(run_id, {
            "type": "error",
            "erreur": msg,
            "reponse": "Une erreur interne est survenue. Je préfère l'admettre que d'inventer une réponse.",
            "statut": "ECHEC_HONNETE",
            "code": "ERREUR_MOTEUR",
            "run_id": run_id,
            "trace_id": trace_id,
        })
        _run_terminer(run_id, "error", None, msg)


def _headers_run(run_id: str, trace_id: str) -> dict[str, str]:
    return {
        "X-Athena-Run-Id": run_id,
        "X-Trace-Id": trace_id,
        "Cache-Control": "no-store",
        "X-Accel-Buffering": "no",
    }


@app.post("/runs")
def runs_creer(req: RequeteChat, request: Request):
    """Crée un run asynchrone : 202 {run_id, events_url}."""
    trace_id = (req.trace_id or getattr(request.state, "trace_id", "") or uuid.uuid4().hex[:12])[:64]
    if req.message_id:
        existant = memoire.run_par_message_id(req.message_id)
        if existant and existant.get("run_id"):
            statut = existant.get("statut") or "queued"
            return JSONResponse(
                status_code=202 if statut in ("queued", "running") else 200,
                content={
                    "run_id": existant["run_id"],
                    "fil_id": existant.get("fil_id"),
                    "statut": statut,
                    "events_url": f"/runs/{existant['run_id']}/events",
                    "trace_id": trace_id,
                    "idempotent": True,
                    **(existant.get("resultat") or {}),
                },
                headers=_headers_run(existant["run_id"], trace_id))
    args, err = _args_chat(req)
    if err is not None:
        return err
    run_id = _run_id_depuis(req.run_id)
    rec = _run_creer(run_id, args["fil_id"], req.message_id,
                     payload={"question": req.question[:500], "fil_id": args["fil_id"]})
    threading.Thread(target=_executer_run, args=(run_id, args, trace_id), daemon=True).start()
    return JSONResponse(
        status_code=202,
        content={
            "run_id": run_id,
            "fil_id": args["fil_id"],
            "statut": rec["statut"],
            "events_url": f"/runs/{run_id}/events",
            "trace_id": trace_id,
        },
        headers=_headers_run(run_id, trace_id))


@app.get("/runs/{run_id}")
def runs_lire(run_id: str):
    rec = _run_get(run_id)
    if rec is None:
        raise HTTPException(404, "run introuvable")
    return {
        "run_id": run_id,
        "fil_id": rec.get("fil_id"),
        "statut": rec.get("statut"),
        "resultat": rec.get("resultat"),
        "erreur": rec.get("erreur"),
        "cree": rec.get("cree"),
        "maj": rec.get("maj"),
        "nb_evenements": len(rec.get("events") or []),
        "approvals_en_attente": [
            {"approval_id": a["approval_id"], "outil": a["outil"], "args": a["args"], "diff": a.get("diff"), "cree": a["cree"]}
            for a in (rec.get("approvals") or {}).values()
        ],
    }


@app.post("/runs/{run_id}/approve")
def runs_approuver(run_id: str, req: RequeteApprobation):
    """Résout une demande d'approbation HITL sur un run en attente."""
    rec = _run_get(run_id)
    if rec is None or rec.get("persiste"):
        raise HTTPException(404, "run introuvable ou déjà terminé")
    with rec["cond"]:
        entree = (rec.get("approvals") or {}).get(req.approval_id)
        if entree is None:
            raise HTTPException(404, "approbation introuvable ou expirée")
        entree["decision"] = req.decision
        entree["payload"] = req.payload
        entree["event"].set()
        rec["cond"].notify_all()
    return {
        "ok": True,
        "run_id": run_id,
        "approval_id": req.approval_id,
        "decision": req.decision,
    }


@app.post("/runs/{run_id}/cancel")
def runs_annuler(run_id: str):
    rec = _run_get(run_id)
    if rec is None:
        raise HTTPException(404, "run introuvable")
    rec["annuler"].set()
    with rec["cond"]:
        for entree in (rec.get("approvals") or {}).values():
            entree["decision"] = "deny"
            entree["event"].set()
        rec["cond"].notify_all()
    if rec["statut"] in ("queued", "running", "waiting_approval"):
        _run_emit(run_id, {"type": "progress", "etape": "annulation",
                           "message": "Annulation demandée par l'utilisateur"})
    return {
        "ok": True,
        "run_id": run_id,
        "statut": rec["statut"],
        "annulation_demandee": True,
    }


@app.get("/runs/{run_id}/events")
def runs_evenements(run_id: str, request: Request, after: int = 0):
    """Flux SSE reprenable : `Last-Event-ID` ou ?after=<seq>."""
    entete = request.headers.get("last-event-id") or request.headers.get("Last-Event-ID") or ""
    try:
        after_seq = max(int(after or 0), int(entete.strip()) if entete.strip() else 0)
    except (TypeError, ValueError):
        after_seq = 0
    return StreamingResponse(
        _run_sse(run_id, after_seq, request),
        media_type="text/event-stream; charset=utf-8",
        headers={
            "Cache-Control": "no-cache, no-store",
            "X-Accel-Buffering": "no",
            "X-Athena-Run-Id": run_id,
        })


@app.post("/chat/stream")
def chat_stream(req: RequeteChat, request: Request):
    """Chat en streaming SSE (événements typés + jetons temps réel)."""
    trace_id = (req.trace_id or getattr(request.state, "trace_id", "") or uuid.uuid4().hex[:12])[:64]
    if req.message_id:
        existant = memoire.run_par_message_id(req.message_id)
        if existant and existant.get("run_id"):
            run_id_ex = existant["run_id"]
            if run_id_ex in _RUNS:
                # Run vivant en mémoire (queued/running/done) : raccrocher le flux existant (zéro doublon)
                return StreamingResponse(
                    _run_sse(run_id_ex, 0, request),
                    media_type="text/event-stream; charset=utf-8",
                    headers=_headers_run(run_id_ex, trace_id))
            if existant.get("resultat") is not None:
                async def _rejeu(resultat=existant["resultat"]):
                    ev0 = {"type": "final", **resultat}
                    yield f"event: final\ndata: {json.dumps(ev0, ensure_ascii=False, default=str)}\n\n"

                return StreamingResponse(_rejeu(), media_type="text/event-stream; charset=utf-8",
                                         headers=_headers_run(run_id_ex, trace_id))
    args, err = _args_chat(req)
    if err is not None:
        return err
    run_id = _run_id_depuis(req.run_id)
    rec = _run_creer(run_id, args["fil_id"], req.message_id,
                     payload={"question": req.question[:500], "fil_id": args["fil_id"]})
    threading.Thread(target=_executer_run, args=(run_id, args, trace_id), daemon=True).start()
    return StreamingResponse(
        _run_sse(run_id, 0, request),
        media_type="text/event-stream; charset=utf-8",
        headers=_headers_run(run_id, trace_id))


@app.get("/fils/{fil_id}/messages")
def fil_messages_route(fil_id: str, limite: int = 50):
    """Messages d'un fil (source de vérité serveur)."""
    limite = max(1, min(200, int(limite or 50)))
    return {"fil_id": fil_id, "messages": memoire.fil_messages(fil_id, limite=limite)}


@app.post("/chat")
def chat(req: RequeteChat, request: Request):
    trace_id = (req.trace_id or getattr(request.state, "trace_id", "") or uuid.uuid4().hex[:12])[:64]
    try:
        # Idempotence : un même message_id déjà terminé renvoie le même résultat
        # (les retries réseau ne relancent pas une génération payée).
        if req.message_id:
            existant = memoire.run_par_message_id(req.message_id)
            if existant and existant.get("resultat") is not None:
                run_id_ex = existant.get("run_id") or _run_id_depuis(None)
                return JSONResponse(
                    content={**existant["resultat"], "idempotent": True},
                    headers=_headers_run(run_id_ex, trace_id))
        args, err = _args_chat(req)
        if err is not None:
            return err
        run_id = _run_id_depuis(req.run_id)
        rec = _run_creer(run_id, args["fil_id"], req.message_id,
                         payload={"question": req.question[:500], "fil_id": args["fil_id"]},
                         statut="running")
        args["run_id"] = run_id
        args["trace_id"] = trace_id
        args["cancel_event"] = rec["annuler"]
        try:
            resultat = run_agent(**args)
        finally:
            pass
        statut = "cancelled" if (rec["annuler"].is_set() or resultat.get("annule")) else "done"
        _run_emit(run_id, {"type": "final", **resultat})
        _run_terminer(run_id, statut, resultat)
        return JSONResponse(content=resultat, headers=_headers_run(run_id, trace_id))
    except Exception as e:  # jamais de crash silencieux : échec honnête
        # v10.9.2 (P0) : le DÉTAIL (type + message d'exception) reste dans le
        # log serveur (uvicorn/console). Le corps HTTP n'emporte qu'une phrase
        # neutre — la route.ts ne doit jamais pouvoir afficher une traceback.
        print(f"[serveur] erreur interne /chat : {type(e).__name__}: {e}", flush=True)
        traceback.print_exc()
        return JSONResponse(status_code=500, content={
            "erreur": "une erreur interne est survenue côté moteur",
            "reponse": "Une erreur interne est survenue. Je préfère l'admettre que d'inventer une réponse.",
            "statut": "ECHEC_HONNETE",
            "code": "ERREUR_MOTEUR",
            "trace_id": trace_id})


@app.post("/entrainer")
def entrainer(req: RequeteEntrainement) -> dict:
    return memoire.entrainer(req.question, req.reponse_attendue)


@app.get("/entrainer")
def etat_entrainement() -> dict:
    """État d'entraînement (lecture seule) pour la passerelle : compteurs
    mémoire + corpus d'erreurs récents. v10.6 (F2) : « conversations » compte
    les FILS DISTINCTS (vraies conversations), plus le nombre brut de lignes
    mémoire — un échange question/réponse ne gonfle plus le compteur de 2.
    La machine d'état complète (collecte web, progression, PATCH) n'existe pas
    dans ce moteur — la passerelle le présente honnêtement comme « en pause »."""
    s = memoire.stat()
    lignes = [
        {
            "id": r.get("id"),
            "question": r.get("question", ""),
            "attendu": r.get("attendu", ""),
            "prediction": r.get("prediction", ""),
            "source": r.get("source", "eval"),
            "tache": r.get("tache", ""),
            "ts": r.get("ts", 0),
            "corrige": bool(r.get("corrige")),
        }
        for r in memoire.corpus_erreurs(50)
    ]
    return {
        "conversations": memoire.compter_conversations(),
        "tours_memoire": s.get("tours", 0),
        "base_connaissances": s.get("faits", 0),
        "preuves": s.get("chunks", 0),
        "exemples": lignes,
    }


@app.delete("/entrainer")
def entrainer_delete(req: RequeteConfirmation) -> dict:
    """v10.6 (F1) : purge RÉELLE des conversations enregistrées — uniquement
    avec {confirm:true} (anti-wipe accidentel, contrat du frontend v20260922k).
    Seule la mémoire de conversation (tours) est vidée : le corpus d'erreurs
    (L5) et les faits (L3) sont préservés."""
    if not req.confirm:
        return JSONResponse(status_code=400, content={
            "erreur": "confirmation manquante : renvoyer {\"confirm\": true} pour purger les conversations."
        })
    supprimes = memoire.purger_tours()
    return {
        "statut": "purge",
        "tours_supprimes": supprimes,
        "conversations": 0,
        "message": f"{supprimes} ligne(s) de conversation supprimée(s). Corpus d'erreurs et base de connaissances conservés.",
    }


@app.get("/files")
def lister_fichiers() -> dict:
    return {"fichiers": memoire.lister_fichiers()}


@app.get("/files/{file_id}")
def ficher_fichier(file_id: str) -> dict:
    """v10.6 (F8/F10) : fiche d'UN fichier — le client peut cibler un id."""
    rec = memoire.lire_fichier(file_id)
    if rec is None:
        raise HTTPException(404, "fichier introuvable")
    return {"fichier": rec}


def _content_disposition(nom: str, file_id: str) -> str:
    """Content-Disposition RFC 5987/6266 : repli ASCII + filename*=UTF-8''… .

    Neutralise CR/LF, guillemets, antislash, point-virgule et caractères de
    contrôle (injection d'en-tête / de paramètre) ; les noms non ASCII (emoji…)
    passent en percent-encoding RFC 5987, le repli ASCII reste sûr.
    """
    propre = str(nom or "").replace("\r", " ").replace("\n", " ").strip()
    propre = re.sub(r'[\x00-\x1f\x7f";\\]', "_", propre).strip().strip(".")[:120]
    if not propre:
        propre = f"{file_id}.txt"
    ascii_nom = propre.encode("ascii", "ignore").decode("ascii")
    ascii_nom = re.sub(r'[\x00-\x1f\x7f";\\]', "_", ascii_nom).strip().strip(".")
    if not ascii_nom or not re.search(r"[A-Za-z0-9]", ascii_nom):
        ascii_nom = f"{file_id}.txt"
    elif "." not in ascii_nom:
        ascii_nom = ascii_nom[:100] + ".txt"
    quoted = quote(propre, safe="")
    return f"attachment; filename=\"{ascii_nom[:120]}\"; filename*=UTF-8''{quoted}"


@app.get("/files/{file_id}/contenu")
def contenu_fichier(file_id: str) -> Response:
    """v10.6 (F9) : contenu BRUT du fichier (chunks réassemblés, ordre idx) —
    support du téléchargement ?raw=1 de la passerelle."""
    texte = memoire.lire_contenu_fichier(file_id)
    if texte is None:
        raise HTTPException(404, "fichier introuvable")
    rec = memoire.lire_fichier(file_id)
    nom = (rec or {}).get("nom") or f"{file_id}.txt"
    return Response(
        content=texte,
        media_type="text/plain; charset=utf-8",
        headers={"Content-Disposition": _content_disposition(nom, file_id)},
    )


@app.delete("/files/{file_id}")
def purger_fichier(file_id: str) -> dict:
    """v10.6 (F4) : purge RÉELLE — le frontend appelle DELETE ?id=… pour les
    échecs d'upload, les chips retirées et les envois abandonnés."""
    if not memoire.supprimer_fichier(file_id):
        raise HTTPException(404, "fichier introuvable")
    return {"statut": "purge", "file_id": file_id}


@app.post("/files/ingest")
async def ingest(fichier: UploadFile = File(...)) -> dict:
    # v20260926d (kimi) : lecture par blocs plafonnée — un upload géant ne
    # doit pas épuiser la RAM du sidecar d'un coup.
    morceaux: list[bytes] = []
    total = 0
    while True:
        bloc = await fichier.read(1024 * 1024)
        if not bloc:
            break
        total += len(bloc)
        if total > MAX_OCTETS_INGEST:
            raise HTTPException(413, "fichier trop volumineux (limite 50 Mo)")
        morceaux.append(bloc)
    octets = b"".join(morceaux)
    if not octets:
        raise HTTPException(400, "fichier vide")
    nom_fichier = fichier.filename or "fichier"
    # v1.3 : parsing + écritures SQLite DÉPORTÉS hors de l'event loop (threadpool).
    try:
        resultat = await asyncio.to_thread(tfiles.ingester, nom_fichier, octets)
    except Exception as e:  # toute exception d'ingestion → 422 + trace serveur
        traceback.print_exc()
        file_id = uuid.uuid4().hex[:12]
        print(f"[serveur] ingestion en échec pour {nom_fichier!r} : {type(e).__name__}: {e}", flush=True)
        try:
            await asyncio.to_thread(
                memoire.enregistrer_echec_fichier, file_id, nom_fichier,
                "application/octet-stream", len(octets),
                f"ingestion exception ({type(e).__name__})")
        except Exception:
            pass
        return JSONResponse(status_code=422, content={
            "statut": "ERREUR",
            "raison": "ingestion en échec côté serveur (exception traitée)",
            "file_id": file_id,
            "nom": nom_fichier,
        })
    if resultat.get("statut") == "ERREUR":
        # v10.6 (F14/F22) : un refus est traçable (registre « failed ») et
        # renvoyé comme 422 explicite — plus d'exe « indexé » en silence.
        file_id = resultat.get("file_id") or uuid.uuid4().hex[:12]
        if not resultat.get("file_id"):
            await asyncio.to_thread(
                memoire.enregistrer_echec_fichier, file_id, nom_fichier,
                resultat.get("mime", "application/octet-stream"),
                len(octets), resultat.get("raison", "ingestion refusée"))
        return JSONResponse(status_code=422, content={
            "statut": "ERREUR",
            "raison": resultat.get("raison", "ingestion refusée"),
            "file_id": file_id,
            "nom": nom_fichier,
        })
    return resultat


@app.get("/modeles")
def modeles_liste() -> dict:
    """v10.9.4 (HUD) : liste des modèles (cloud + locaux best-effort) via le
    pont. Jamais bloquant : pont injoignable → {dispo: False, modeles: []} —
    l'UI garde la sélection « auto » et la cascade continue de servir."""
    try:
        return MOTEUR.liste_modeles(rafraichir=False)
    except Exception as e:
        print(f"[serveur] /modeles : {type(e).__name__}", flush=True)
        return {"dispo": False, "modeles": []}


@app.post("/modeles")
def modeles_rafraichir() -> dict:
    """v10.9.4 (HUD) : rafraîchissement manuel (re-catalogue cloud + re-scan
    des serveurs locaux Ollama/LM Studio/llama.cpp)."""
    try:
        return MOTEUR.liste_modeles(rafraichir=True)
    except Exception as e:
        print(f"[serveur] /modeles POST : {type(e).__name__}", flush=True)
        return {"dispo": False, "modeles": []}
