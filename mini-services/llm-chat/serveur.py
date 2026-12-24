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
import re
import sys
import traceback
from pathlib import Path
from urllib.parse import quote

sys.path.insert(0, str(Path(__file__).resolve().parent))

from fastapi import FastAPI, File, HTTPException, UploadFile  # noqa: E402
from fastapi.responses import JSONResponse, Response  # noqa: E402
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

app = FastAPI(title="Athéna", version=__version__, docs_url=None, redoc_url=None)


@app.on_event("shutdown")
def _arret_serveur() -> None:
    """Shutdown FastAPI : ferme proprement les sous-processus MCP et la base."""
    try:
        tmcp.fermer_tout()
    except Exception:
        pass
    try:
        memoire.fermer_connexions()
    except Exception:
        pass


class MessageHistorique(BaseModel):
    role: str = Field(pattern="^(utilisateur|assistant)$")
    contenu: str


class PieceJointe(BaseModel):
    """v10.3 — pièce jointe transmise par la passerelle (file_id + nom)."""
    file_id: str = Field(min_length=1, max_length=200)
    name: str | None = Field(default=None, max_length=300)


class RequeteChat(BaseModel):
    question: str = Field(min_length=1, max_length=8000)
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


class RequeteEntrainement(BaseModel):
    question: str = Field(min_length=1, max_length=2000)
    reponse_attendue: str = Field(min_length=1, max_length=4000)


class RequeteConfirmation(BaseModel):
    """v10.6 (F1) : toute purge exige une confirmation EXPLICITE du corps —
    plus aucun wipe possible par un DELETE nu."""
    confirm: bool = False


@app.get("/sante")
def sante() -> dict:
    return {"ok": True, "service": "athena", "version": __version__,
            "llm": MOTEUR.disponible(), "memoire": memoire.stat()}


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
    return distribution


@app.post("/chat")
def chat(req: RequeteChat) -> dict:
    try:
        # v20260926d (kimi) : max_etapes borné et parsé sans exception — un
        # client ne peut ni crasher la route (ValueError → 500) ni gonfler
        # la boucle agent.
        try:
            max_etapes = int(req.options.get("max_etapes", 14))
        except (TypeError, ValueError):
            max_etapes = 14
        max_etapes = max(1, min(32, max_etapes))
        mode = req.options.get("mode", "auto")
        # v1.2 (anti-bâclage, item 18) : les 20 DERNIERS (avant : les 20
        # premiers — piège pour tout appelant hors route.ts).
        historique = [{"role": m.role, "contenu": m.contenu} for m in req.historique][-20:]
        pieces = [{"file_id": p.file_id, "name": p.name} for p in req.attachments][:10]
        # v10.6 (F15) : un file_id FANTÔME n'est plus accepté en silence —
        # l'utilisateur croyait le fichier joint alors qu'il n'existait pas.
        # Refus dédié (400) avec la liste des ids inconnus.
        inconnus = [p["file_id"] for p in pieces if memoire.lire_fichier(p["file_id"]) is None]
        if inconnus:
            return JSONResponse(status_code=400, content={
                "erreur": "fichier(s) joint(s) introuvable(s) dans le registre : "
                          + ", ".join(inconnus),
                "fichiers_inconnus": inconnus,
            })
        # v1.2 (anti-bâclage, item 12) : température UI validée (0..2).
        temperature = req.temperature
        if temperature is not None:
            try:
                temperature = float(temperature)
            except (TypeError, ValueError):
                temperature = None
            if temperature is not None and not (0.0 <= temperature <= 2.0):
                temperature = None
        # P0 (audit fainéant) : effort du HUD validé (échelle low..max),
        # None sinon — jamais d'erreur pour une valeur inconnue.
        effort = req.effort if req.effort in ("low", "medium", "high", "xhigh", "max") else None
        return run_agent(req.question, historique=historique, fil_id=req.fil_id,
                         max_etapes=max_etapes, mode=mode, attachments=pieces,
                         model_id=(req.model_id or None),
                         skill=(req.skill or None),
                         temperature=temperature,
                         effort=effort)
    except Exception as e:  # jamais de crash silencieux : échec honnête
        # v10.9.2 (P0) : le DÉTAIL (type + message d'exception) reste dans le
        # log serveur (uvicorn/console). Le corps HTTP n'emporte qu'une phrase
        # neutre — la route.ts ne doit jamais pouvoir afficher une traceback.
        print(f"[serveur] erreur interne /chat : {type(e).__name__}: {e}", flush=True)
        return JSONResponse(status_code=500, content={
            "erreur": "une erreur interne est survenue côté moteur",
            "reponse": "Une erreur interne est survenue. Je préfère l'admettre que d'inventer une réponse.",
            "statut": "ECHEC_HONNETE"})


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
