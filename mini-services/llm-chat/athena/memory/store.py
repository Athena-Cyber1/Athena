"""Mémoire hiérarchique L0→L5 + mini-RAG symbole/lexique + corpus d'erreurs.

- mémoire ≠ vérité : chaque élément porte source / confiance / verifie / preuves.
- RAG orienté code : correspondance symbole exacte > nom de fichier > lexique BM25-lite.
- Mémoire des erreurs : erreur → cause → test de régression → verrouillage.

Concurrence (v1.3) : le threadpool FastAPI exécute plusieurs requêtes en
parallèle. Une connexion SQLite GLOBALE partagée sans verrou sur les lectures
produisait des erreurs/corruptions. Désormais :
- une connexion par thread (`threading.local`), WAL + busy_timeout=5000 ;
- TOUTES les opérations (lectures ET écritures) passent par le context manager
  `_transaction()` qui sérialise l'accès (RLock) et commit/rollback ;
- fermeture propre des connexions (`fermer_connexions`, `fermer_tout`).
"""
from __future__ import annotations

import atexit
import json
import math
import os
import re
import sqlite3
import threading
import time
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Iterator

_DOSSIER_ENV = os.environ.get("ATHENA_DATA_DIR")
DOSSIER = Path(_DOSSIER_ENV) if _DOSSIER_ENV else (
    Path(__file__).resolve().parent.parent.parent / "data")
DB = Path(os.environ.get("ATHENA_DB") or (DOSSIER / "memoire.db"))
CORPUS = Path(os.environ.get("ATHENA_CORPUS") or (DOSSIER / "corpus.ndjson"))

_VERROU = threading.RLock()
_LOCAL = threading.local()
_INITIALISE = False
_CONNEXIONS: list[sqlite3.Connection] = []

_SCHEMA = """
    CREATE TABLE IF NOT EXISTS tours (
        id INTEGER PRIMARY KEY AUTOINCREMENT, fil_id TEXT, ts REAL, role TEXT,
        contenu TEXT, type_tache TEXT, statut TEXT);
    CREATE TABLE IF NOT EXISTS faits (
        id INTEGER PRIMARY KEY AUTOINCREMENT, contenu TEXT, source TEXT,
        confiance REAL DEFAULT 0.5, verifie INTEGER DEFAULT 0, scope TEXT DEFAULT 'conversation',
        preuves TEXT DEFAULT '[]', maj_ts REAL);
    CREATE TABLE IF NOT EXISTS erreurs (
        id INTEGER PRIMARY KEY AUTOINCREMENT, question TEXT, prediction TEXT, attendu TEXT,
        type_erreur TEXT, corrige INTEGER DEFAULT 0, source TEXT, tache TEXT, ts REAL);
    CREATE TABLE IF NOT EXISTS fichiers (
        file_id TEXT PRIMARY KEY, nom TEXT, mime TEXT, sha256 TEXT, langue TEXT,
        lignes INTEGER, symboles TEXT DEFAULT '[]', ts REAL);
    CREATE TABLE IF NOT EXISTS chunks (
        id INTEGER PRIMARY KEY AUTOINCREMENT, file_id TEXT, idx INTEGER, texte TEXT,
        symboles TEXT DEFAULT '[]');
    CREATE INDEX IF NOT EXISTS idx_chunks_file ON chunks(file_id);
    CREATE INDEX IF NOT EXISTS idx_tours_fil ON tours(fil_id);
    CREATE TABLE IF NOT EXISTS telemetrie_sorties (
        id INTEGER PRIMARY KEY AUTOINCREMENT, ts REAL, fil_id TEXT, type_tache TEXT,
        classe TEXT, codes TEXT, duree_ms INTEGER, non_reponse TEXT);
    CREATE TABLE IF NOT EXISTS runs (
        run_id TEXT PRIMARY KEY, fil_id TEXT, message_id TEXT, statut TEXT,
        payload TEXT DEFAULT '{}', resultat TEXT, erreur TEXT,
        cree REAL, maj REAL);
    CREATE TABLE IF NOT EXISTS run_events (
        run_id TEXT, seq INTEGER, data TEXT, PRIMARY KEY (run_id, seq));
    CREATE INDEX IF NOT EXISTS idx_runs_maj ON runs(maj);
"""


def _ouvrir_connexion() -> sqlite3.Connection:
    DOSSIER.mkdir(parents=True, exist_ok=True)
    DB.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(DB), check_same_thread=False, timeout=5.0)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA busy_timeout=5000")
    conn.execute("PRAGMA synchronous=NORMAL")
    conn.execute("PRAGMA temp_store=MEMORY")
    conn.execute("PRAGMA cache_size=-16000")
    try:
        conn.execute("PRAGMA mmap_size=268435456")
    except sqlite3.OperationalError:
        pass
    _CONNEXIONS.append(conn)
    return conn


def _colonne_existe(conn: sqlite3.Connection, table: str, colonne: str) -> bool:
    rows = conn.execute(f"PRAGMA table_info({table})").fetchall()
    return any(r["name"] == colonne for r in rows)


def _initialiser(conn: sqlite3.Connection) -> None:
    """Schéma + migrations douces (idempotentes), exécutés une seule fois."""
    conn.executescript(_SCHEMA)
    # --- v10.6 migrations douces (ALTER idempotent) ------------------------
    if not _colonne_existe(conn, "fichiers", "statut"):
        conn.execute("ALTER TABLE fichiers ADD COLUMN statut TEXT DEFAULT 'indexed'")
    if not _colonne_existe(conn, "fichiers", "taille"):
        conn.execute("ALTER TABLE fichiers ADD COLUMN taille INTEGER DEFAULT 0")
    if not _colonne_existe(conn, "fichiers", "erreur"):
        conn.execute("ALTER TABLE fichiers ADD COLUMN erreur TEXT")
    # v10.9.1 — télémétrie de diversité : variante de pool + signature squelette
    if not _colonne_existe(conn, "telemetrie_sorties", "variante"):
        conn.execute("ALTER TABLE telemetrie_sorties ADD COLUMN variante TEXT DEFAULT ''")
    if not _colonne_existe(conn, "telemetrie_sorties", "empreinte"):
        conn.execute("ALTER TABLE telemetrie_sorties ADD COLUMN empreinte TEXT DEFAULT ''")
    # v20261225 — résolution de contradictions en mémoire (faits obsolètes)
    if not _colonne_existe(conn, "faits", "obsolete"):
        conn.execute("ALTER TABLE faits ADD COLUMN obsolete INTEGER DEFAULT 0")
    if not _colonne_existe(conn, "faits", "remplace_par"):
        conn.execute("ALTER TABLE faits ADD COLUMN remplace_par INTEGER")

    # v10.6 (F14) : purge des entrées binaires existantes (PE/ELF) + chunks.
    n = conn.execute(
        "SELECT COUNT(*) c FROM fichiers WHERE mime IN ('application/x-pe','application/x-elf')"
    ).fetchone()["c"]
    if n:
        conn.execute(
            "DELETE FROM chunks WHERE file_id IN "
            "(SELECT file_id FROM fichiers WHERE mime IN ('application/x-pe','application/x-elf'))"
        )
        conn.execute("DELETE FROM fichiers WHERE mime IN ('application/x-pe','application/x-elf')")

    # v10.6 (F16) : dédoublonnage du corpus d'erreurs (question, source).
    conn.execute(
        "DELETE FROM erreurs WHERE id NOT IN "
        "(SELECT MAX(id) FROM erreurs GROUP BY question, source)"
    )
    # v20261225 (perf) : index plein texte FTS5 sur chunks + triggers auto-sync.
    try:
        conn.execute(
            "CREATE VIRTUAL TABLE IF NOT EXISTS chunks_fts USING fts5("
            "texte, content='chunks', content_rowid='id', tokenize='unicode61')"
        )
        conn.execute(
            "CREATE TRIGGER IF NOT EXISTS chunks_ai AFTER INSERT ON chunks BEGIN "
            "INSERT INTO chunks_fts(rowid, texte) VALUES (new.id, new.texte); END;"
        )
        conn.execute(
            "CREATE TRIGGER IF NOT EXISTS chunks_ad AFTER DELETE ON chunks BEGIN "
            "INSERT INTO chunks_fts(chunks_fts, rowid, texte) VALUES ('delete', old.id, old.texte); END;"
        )
        conn.execute(
            "CREATE TRIGGER IF NOT EXISTS chunks_au AFTER UPDATE ON chunks BEGIN "
            "INSERT INTO chunks_fts(chunks_fts, rowid, texte) VALUES ('delete', old.id, old.texte); "
            "INSERT INTO chunks_fts(rowid, texte) VALUES (new.id, new.texte); END;"
        )
        nb_c = conn.execute("SELECT COUNT(*) c FROM chunks").fetchone()["c"]
        if nb_c > 0:
            nb_f = conn.execute("SELECT COUNT(*) c FROM chunks_fts").fetchone()["c"]
            if nb_f != nb_c:
                conn.execute("INSERT INTO chunks_fts(chunks_fts) VALUES ('rebuild')")
    except sqlite3.OperationalError:
        pass  # SQLite compilé sans FTS5 : repli transparent sur BM25 Python
    conn.commit()


@contextmanager
def _transaction() -> Iterator[sqlite3.Connection]:
    """Verrou process + transaction SQLite pour TOUTES les opérations.

    Une connexion par thread (WAL), sérialisée par `_VERROU` (RLock) : les
    lectures comme les écritures sont protégées. Commit en sortie normale,
    rollback en cas d'exception.
    """
    global _INITIALISE
    with _VERROU:
        conn: sqlite3.Connection | None = getattr(_LOCAL, "conn", None)
        if conn is None:
            conn = _ouvrir_connexion()
            _LOCAL.conn = conn
        if not _INITIALISE:
            _initialiser(conn)
            _INITIALISE = True
        try:
            yield conn
            conn.commit()
        except Exception:
            try:
                conn.rollback()
            except Exception:
                pass
            raise


def _connexion() -> sqlite3.Connection:
    """Connexion du thread courant (créée à la demande, WAL + busy_timeout)."""
    conn: sqlite3.Connection | None = getattr(_LOCAL, "conn", None)
    if conn is None:
        with _VERROU:
            conn = getattr(_LOCAL, "conn", None)
            if conn is None:
                conn = _ouvrir_connexion()
                _LOCAL.conn = conn
                if not _INITIALISE:
                    _initialiser(conn)
    return conn


def fermer_connexions() -> None:
    """Ferme proprement la connexion du thread courant."""
    conn: sqlite3.Connection | None = getattr(_LOCAL, "conn", None)
    if conn is not None:
        with _VERROU:
            try:
                conn.close()
            except Exception:
                pass
            if conn in _CONNEXIONS:
                _CONNEXIONS.remove(conn)
            _LOCAL.conn = None


def fermer_tout() -> None:
    """Ferme toutes les connexions ouvertes (shutdown / tests)."""
    with _VERROU:
        for conn in list(_CONNEXIONS):
            try:
                conn.close()
            except Exception:
                pass
        _CONNEXIONS.clear()
        _LOCAL.conn = None


atexit.register(fermer_tout)

# ---------------------------------------------------------------------- L0/L2 fil
_TOUR_BORNE = 2000          # mémoire de conversation bornée (pas une fuite)
_compteur_tours = {"n": 0}


def memoriser_tour(fil_id: str, role: str, contenu: str, type_tache: str = "", statut: str = "") -> None:
    with _transaction() as conn:
        conn.execute("INSERT INTO tours (fil_id, ts, role, contenu, type_tache, statut) VALUES (?,?,?,?,?,?)",
                     (fil_id, time.time(), role, contenu[:6000], type_tache, statut))
        # v10.6 (F2) : la mémoire L0/L2 est bornée — au-delà de _TOUR_BORNE
        # tours, les plus anciens sont retirés (pas de gonflement infini).
        _compteur_tours["n"] += 1
        if _compteur_tours["n"] % 50 == 0:
            conn.execute(
                "DELETE FROM tours WHERE id NOT IN "
                "(SELECT id FROM tours ORDER BY id DESC LIMIT ?)", (_TOUR_BORNE,))


def compter_conversations() -> int:
    """v10.6 (F2) : nombre de VRAIES conversations (fils distincts), pas de
    lignes brutes (question + réponse = 2 lignes pour UN même échange)."""
    with _transaction() as conn:
        row = conn.execute(
            "SELECT COUNT(DISTINCT fil_id) c FROM tours WHERE fil_id IS NOT NULL AND fil_id != ''"
        ).fetchone()
    return int(row["c"])


def purger_tours() -> int:
    """v10.6 (F1) : purge RÉELLE des conversations enregistrées (mémoire L0/L2).
    Le corpus d'erreurs (L5) et la base de connaissances (faits L3) sont
    préservés — on ne vide que l'historique de discussion."""
    with _transaction() as conn:
        n = conn.execute("SELECT COUNT(*) c FROM tours").fetchone()["c"]
        conn.execute("DELETE FROM tours")
    return int(n)


@contextmanager
def _lecture() -> Iterator[sqlite3.Connection]:
    """Lecture concurrente sans verrou global (SQLite WAL + connexion par thread).

    L'initialisation initiale et l'ouverture de connexion restent protégées par
    `_VERROU` ; ensuite chaque thread lit sa propre connexion WAL en parallèle
    (DAG / SSE runs).
    """
    global _INITIALISE
    conn: sqlite3.Connection | None = getattr(_LOCAL, "conn", None)
    if conn is None or not _INITIALISE:
        with _VERROU:
            conn = getattr(_LOCAL, "conn", None)
            if conn is None:
                conn = _ouvrir_connexion()
                _LOCAL.conn = conn
            if not _INITIALISE:
                _initialiser(conn)
                _INITIALISE = True
    yield conn


def retrouver_fil(fil_id: str, limite: int = 8) -> list[dict[str, Any]]:
    with _lecture() as conn:
        rows = conn.execute(
            "SELECT role, contenu, type_tache, statut, ts FROM tours WHERE fil_id=? ORDER BY id DESC LIMIT ?",
            (fil_id, limite)).fetchall()
    return [dict(r) for r in reversed(rows)]


# ---------------------------------------------------------------------- L3 faits
def memoriser_fait(contenu: str, source: str = "utilisateur", confiance: float = 0.5,
                   verifie: bool = False, scope: str = "conversation", preuves: list[str] | None = None) -> int:
    with _transaction() as conn:
        cur = conn.execute(
            "INSERT INTO faits (contenu, source, confiance, verifie, scope, preuves, maj_ts) VALUES (?,?,?,?,?,?,?)",
            (contenu[:4000], source, confiance, int(verifie), scope, json.dumps(preuves or []), time.time()))
        return int(cur.lastrowid)


# v10.7 — mots vides français : un match sur ces jetons ne prouve AUCUNE
# pertinence. Un jeton SIGNIFICATIF (≥ 4 car., hors mots vides) est exigé.
_MOTS_VIDES = {
    "est", "sont", "que", "quoi", "qui", "quel", "quelle", "quels", "quelles",
    "comment", "pourquoi", "combien", "quand", "puis", "ainsi", "donc", "mais",
    "les", "des", "une", "mon", "ton", "son", "ses", "leur", "leurs",
    "avec", "sans", "pour", "par", "sur", "dans", "entre", "chez", "etre",
    "avoir", "fait", "faire", "peut", "plus", "moins", "tres", "tous",
    "tout", "toute", "cette", "cet", "ces", "ceux", "celle", "celui", "comme",
    "elle", "elles", "ils", "nous", "vous", "moi", "toi",
    "cest", "veux", "voudrais", "peux", "pouvez", "merci",
    "salut", "bonjour", "bonsoir", "explique", "dire", "parle",
    "pas", "aux", "car", "soit", "rien", "voir", "comme",
}


def jetons_significatifs(requete: str) -> list[str]:
    """Jetons de la requête qui portent du contenu (≥ 3 car. HORS mots vides —
    « vpn », « dns », « ssh » sont significatifs ; « est », « que » jamais)."""
    sortis = []
    for w in re.findall(r"\w{3,}", requete.lower()):
        if w not in _MOTS_VIDES and w not in sortis:
            sortis.append(w)
    return sortis[:10]


# v10.8 (Classe 2 du benchmark) — les documents de TEST/fixture ne doivent
# JAMAIS sortir dans le RAG destiné à l'utilisateur.
_JETONS_FIXTURES = {
    "test", "tests", "probe", "fake", "fixture", "fixtures", "secret",
    "confidentiel", "draft", "brouillon", "demo", "démo",
    "athenafiledata", "filedata",
}


def _est_fixture(nom: str | None) -> bool:
    if not nom:
        return False
    bas = nom.lower()
    if "contenu de test" in bas or "athena-filedata" in bas or "athéna-filedata" in bas:
        return True
    jetons = re.split(r"[._\-\s]+", bas)
    return any(j in _JETONS_FIXTURES for j in jetons)


def chercher_faits(requete: str, limite: int = 4) -> list[dict[str, Any]]:
    """v10.7 : ne retourne un fait QUE s'il matche au moins un jeton
    SIGNIFICATIF de la question (≥ 3 car., hors mots vides), en excluant les
    faits marqués obsolètes (résolution de contradictions)."""
    significatifs = jetons_significatifs(requete)
    if not significatifs:
        return []
    with _lecture() as conn:
        rows = conn.execute(
            "SELECT id, contenu, source, confiance, verifie, maj_ts FROM faits "
            "WHERE COALESCE(obsolete, 0) = 0 ORDER BY id DESC LIMIT 400"
        ).fetchall()
    scores = []
    for r in rows:
        contenu = r["contenu"].lower()
        score = sum(1 for m in significatifs if m in contenu)
        if score:
            # Bonus léger aux faits vérifiés pour éviter qu'un fait bruité les éclipse
            bonus = 0.5 if r["verifie"] else 0.0
            scores.append((score + bonus, dict(r)))
    scores.sort(key=lambda x: -x[0])
    return [{**s, "verifie": bool(s["verifie"]), "score": round(sc, 2)} for sc, s in scores[:limite]]


def remplacer_fait(ancien_id: int, nouveau_contenu: str, source: str = "utilisateur",
                   confiance: float = 0.8, verifie: bool = True, scope: str = "conversation",
                   preuves: list[str] | None = None) -> int:
    """Résolution de contradiction : insère le nouveau fait et marque l'ancien obsolète."""
    with _transaction() as conn:
        cur = conn.execute(
            "INSERT INTO faits (contenu, source, confiance, verifie, scope, preuves, maj_ts, obsolete) "
            "VALUES (?,?,?,?,?,?,?,0)",
            (nouveau_contenu[:4000], source, confiance, int(verifie), scope, json.dumps(preuves or []), time.time()))
        nouveau_id = int(cur.lastrowid)
        conn.execute(
            "UPDATE faits SET obsolete=1, remplace_par=? WHERE id=?",
            (nouveau_id, int(ancien_id)))
    return nouveau_id


def chercher_erreurs_similaires(requete: str, limite: int = 3) -> list[dict[str, Any]]:
    """Negative Few-Shot : retrouve des erreurs passées pertinentes pour prévenir les récidives."""
    significatifs = jetons_significatifs(requete)
    if not significatifs:
        return []
    with _lecture() as conn:
        rows = conn.execute(
            "SELECT question, prediction, attendu, type_erreur, tache, ts FROM erreurs "
            "ORDER BY id DESC LIMIT 200"
        ).fetchall()
    scores = []
    for r in rows:
        cible = (str(r["question"] or "") + " " + str(r["type_erreur"] or "")).lower()
        sc = sum(1 for m in significatifs if m in cible)
        if sc >= 1 and (sc >= 2 or len(significatifs) == 1):
            scores.append((sc, dict(r)))
    scores.sort(key=lambda x: -x[0])
    return [d for _, d in scores[:limite]]


def generer_repo_map(limite_fichiers: int = 40, max_chars: int = 3200) -> str:
    """Carte compacte (fichiers + symboles AST) des fichiers indexés hors fixtures."""
    with _lecture() as conn:
        rows = conn.execute(
            "SELECT nom, langue, lignes, symboles FROM fichiers "
            "WHERE COALESCE(statut, 'indexed') = 'indexed' ORDER BY nom ASC LIMIT ?",
            (max(1, min(200, int(limite_fichiers) * 2)),),
        ).fetchall()
    lignes_out: list[str] = []
    total = 0
    compteur = 0
    for r in rows:
        if _est_fixture(r["nom"]):
            continue
        if compteur >= limite_fichiers:
            break
        try:
            syms = json.loads(r["symboles"] or "[]")
        except Exception:
            syms = []
        syms_str = ", ".join(str(s) for s in syms[:14]) if syms else "(aucun symbole)"
        ligne = f"- {r['nom']} ({r['langue'] or '?'}, {r['lignes'] or 0}L): {syms_str}"
        if total + len(ligne) + 1 > max_chars:
            break
        lignes_out.append(ligne)
        total += len(ligne) + 1
        compteur += 1
    return "\n".join(lignes_out)


def scorecard_modeles() -> dict[str, Any]:
    """Agrège les performances réelles par type de tâche depuis telemetrie_sorties."""
    with _lecture() as conn:
        rows = conn.execute(
            "SELECT type_tache, classe, duree_ms, non_reponse FROM telemetrie_sorties "
            "ORDER BY id DESC LIMIT 1000"
        ).fetchall()
    par_tache: dict[str, dict[str, Any]] = {}
    for r in rows:
        t = str(r["type_tache"] or "INCONNU")
        acc = par_tache.setdefault(t, {"total": 0, "duree_somme": 0, "non_reponses": 0, "classes": {}})
        acc["total"] += 1
        acc["duree_somme"] += int(r["duree_ms"] or 0)
        if (r["non_reponse"] or "").strip():
            acc["non_reponses"] += 1
        c = str(r["classe"] or "?")
        acc["classes"][c] = acc["classes"].get(c, 0) + 1
    resume = {}
    for t, acc in par_tache.items():
        n = acc["total"] or 1
        resume[t] = {
            "total": acc["total"],
            "duree_moy_ms": round(acc["duree_somme"] / n, 1),
            "taux_succes": round(1.0 - (acc["non_reponses"] / n), 4),
            "classes": acc["classes"],
        }
    return {"par_tache": resume, "echantillon": len(rows)}


# ------------------------------------------------------------------- corpus erreurs
def memoriser_erreur(question: str, prediction: str, attendu: str, type_erreur: str,
                     corrige: bool, source: str = "eval", tache: str = "") -> None:
    """v10.6 (F16) : une entrée UNIQUE par (question, source) — la plus
    récente remplace l'ancienne (fini les doublons ×3/×4 d'un même cas)."""
    with _transaction() as conn:
        conn.execute("DELETE FROM erreurs WHERE question=? AND source=?", (question[:2000], source))
        conn.execute(
            "INSERT INTO erreurs (question, prediction, attendu, type_erreur, corrige, source, tache, ts) "
            "VALUES (?,?,?,?,?,?,?,?)",
            (question[:2000], prediction[:2000], str(attendu)[:500], type_erreur, int(corrige), source, tache, time.time()))


def corpus_erreurs(limite: int = 50) -> list[dict[str, Any]]:
    with _transaction() as conn:
        rows = conn.execute("SELECT * FROM erreurs ORDER BY id DESC LIMIT ?", (limite,)).fetchall()
    return [dict(r) for r in rows]


def marquer_erreurs_corrigees(questions: list[str]) -> int:
    """v10.7 — boucle erreur → cause → régression → VERROUILLAGE."""
    if not questions:
        return 0
    n = 0
    with _transaction() as conn:
        for q in questions[:100]:
            cur = conn.execute("UPDATE erreurs SET corrige=1 WHERE question=? AND corrige=0", (q[:2000],))
            n += cur.rowcount
    return n


# ----------------------------------------------------------------------- L4 fichiers
_GENRE_PAR_MIME = (
    ("application/pdf", "document"), ("application/zip", "archive"),
    ("application/gzip", "archive"), ("image/", "image"),
)


def _genre(mime: str | None) -> str:
    m = mime or ""
    for prefixe, genre in _GENRE_PAR_MIME:
        if m.startswith(prefixe):
            return genre
    if m.startswith("text/") or m in ("application/json",):
        return "document"
    return "autre"


def enregistrer_fichier(rec: dict[str, Any], morceaux: list[dict[str, Any]]) -> str:
    with _transaction() as conn:
        conn.execute(
            "INSERT OR REPLACE INTO fichiers (file_id, nom, mime, sha256, langue, lignes, symboles, ts, statut, taille, erreur) "
            "VALUES (?,?,?,?,?,?,?,?,?,?,?)",
            (rec["file_id"], rec.get("nom"), rec.get("mime"), rec.get("sha256"), rec.get("langue"),
             rec.get("lignes", 0), json.dumps(rec.get("symboles", [])), time.time(),
             rec.get("statut", "indexed"), rec.get("taille", 0), rec.get("erreur")))
        conn.execute("DELETE FROM chunks WHERE file_id=?", (rec["file_id"],))
        for c in morceaux:
            conn.execute("INSERT INTO chunks (file_id, idx, texte, symboles) VALUES (?,?,?,?)",
                         (rec["file_id"], c.get("idx", 0), c.get("texte", ""), json.dumps(c.get("symboles", []))))
    return rec["file_id"]


def enregistrer_echec_fichier(file_id: str, nom: str, mime: str, taille: int, erreur: str) -> str:
    """v10.6 (F7/F22) : un upload REFUSÉ laisse une trace honnête dans le
    registre (statut « failed » + raison), au lieu de disparaître."""
    with _transaction() as conn:
        conn.execute(
            "INSERT OR REPLACE INTO fichiers (file_id, nom, mime, sha256, langue, lignes, symboles, ts, statut, taille, erreur) "
            "VALUES (?,?,?,?,?,?,?,?,?,?,?)",
            (file_id, nom, mime, "", "", 0, "[]", time.time(), "failed", taille, erreur[:300]))
        conn.execute("DELETE FROM chunks WHERE file_id=?", (file_id,))
    return file_id


def supprimer_fichier(file_id: str) -> bool:
    """v10.6 (F4) : purge RÉELLE d'un fichier indexé (registre + chunks)."""
    with _transaction() as conn:
        n = conn.execute("SELECT COUNT(*) c FROM fichiers WHERE file_id=?", (file_id,)).fetchone()["c"]
        conn.execute("DELETE FROM chunks WHERE file_id=?", (file_id,))
        conn.execute("DELETE FROM fichiers WHERE file_id=?", (file_id,))
    return n > 0


def lister_fichiers() -> list[dict[str, Any]]:
    """v10.6 (F7/F22) : schéma harmonisé avec la réponse d'upload."""
    with _transaction() as conn:
        rows = conn.execute(
            "SELECT f.file_id, f.nom, f.mime, f.sha256, f.langue, f.lignes, f.ts, "
            "f.statut, f.taille, f.erreur, "
            "(SELECT COUNT(*) FROM chunks c WHERE c.file_id = f.file_id) AS chunks "
            "FROM fichiers f ORDER BY f.ts DESC"
        ).fetchall()
    return [
        {
            "file_id": r["file_id"],
            "nom": r["nom"],
            "filename": r["nom"],
            "mime": r["mime"],
            "langue": r["langue"],
            "lignes": r["lignes"],
            "ts": r["ts"],
            "status": r["statut"] or "indexed",
            "kind": _genre(r["mime"]),
            "sha256": r["sha256"] or "",
            "size_bytes": r["taille"] or 0,
            "chunks": r["chunks"],
            "erreur": r["erreur"],
        }
        for r in rows
    ]


def lire_fichier(file_id: str) -> dict[str, Any] | None:
    with _transaction() as conn:
        row = conn.execute("SELECT * FROM fichiers WHERE file_id=?", (file_id,)).fetchone()
        if not row:
            return None
        rec = dict(row)
        rec["chunks"] = conn.execute(
            "SELECT COUNT(*) c FROM chunks WHERE file_id=?", (file_id,)).fetchone()["c"]
    rec["symboles"] = json.loads(rec.get("symboles") or "[]")
    rec["filename"] = rec.get("nom")
    rec["status"] = rec.get("statut") or "indexed"
    rec["kind"] = _genre(rec.get("mime"))
    rec["size_bytes"] = rec.get("taille") or 0
    return rec


def lire_contenu_fichier(file_id: str, max_chars: int = 2_000_000) -> str | None:
    """v10.6 (F9) : texte COMPLET d'un fichier, chunks réassemblés dans l'ordre."""
    with _transaction() as conn:
        row = conn.execute("SELECT file_id FROM fichiers WHERE file_id=?", (file_id,)).fetchone()
        if not row:
            return None
        chunks = conn.execute(
            "SELECT idx, texte FROM chunks WHERE file_id=? ORDER BY idx ASC", (file_id,)
        ).fetchall()
    if not chunks:
        return ""
    reunion = "\n".join((c["texte"] or "") for c in chunks)
    return reunion[:max_chars]


def _tok(s: str) -> list[str]:
    return re.findall(r"[a-zA-Z_àâäéèêëîïôöùûüç][\wàâäéèêëîïôöùûüç]*", s.lower())


def _bm25(requete: str, docs: list[tuple[int, str]], k1: float = 1.2, b: float = 0.75,
          n_total: int | None = None) -> list[tuple[float, int]]:
    n = max(len(docs) or 1, n_total or 0)
    freqs, longueurs = [], []
    for _, texte in docs:
        tks = _tok(texte)
        longueurs.append(len(tks) or 1)
        freqs.append({})
        for t in tks:
            freqs[-1][t] = freqs[-1].get(t, 0) + 1
    moyenne = sum(longueurs) / len(longueurs) if longueurs else 1
    df: dict[str, int] = {}
    for f in freqs:
        for t in f:
            df[t] = df.get(t, 0) + 1
    q = [t for t in _tok(requete) if t not in _MOTS_VIDES]
    scores = []
    for i, f in enumerate(freqs):
        score = 0.0
        for t in set(q):
            if t in f:
                idf = math.log(1 + (n - df[t] + 0.5) / (df[t] + 0.5))
                score += idf * (f[t] * (k1 + 1)) / (f[t] + k1 * (1 - b + b * longueurs[i] / moyenne))
        scores.append((score, docs[i][0]))
    scores.sort(key=lambda x: (-x[0], x[1]))
    return scores


def chunks_par_fichiers(file_ids: list[str], max_chars: int = 3000) -> list[dict[str, Any]]:
    """v10.3 — contenu réel des pièces jointes pour l'injection FILE_DATA."""
    sortis: list[dict[str, Any]] = []
    with _transaction() as conn:
        for fid in (file_ids or [])[:10]:
            row = conn.execute(
                "SELECT file_id, nom, mime, langue FROM fichiers WHERE file_id=?", (fid,)
            ).fetchone()
            if row is None:
                continue
            chunks = conn.execute(
                "SELECT idx, texte FROM chunks WHERE file_id=? ORDER BY idx ASC", (fid,)
            ).fetchall()
            extraits: list[str] = []
            utilise = 0
            tronque = False
            for c in chunks:
                t = (c["texte"] or "").strip()
                if not t:
                    continue
                reste = max_chars - utilise
                if reste <= 0:
                    tronque = True
                    break
                if len(t) > reste:
                    extraits.append(t[:reste] + "…[tronqué]")
                    utilise += reste
                    tronque = True
                    break
                extraits.append(t)
                utilise += len(t)
            sortis.append({
                "file_id": fid, "nom": row["nom"], "mime": row["mime"], "langue": row["langue"],
                "chunks_total": len(chunks), "extraits": extraits, "chars": utilise,
                "tronque": tronque,
            })
    return sortis


# taille du lot de chunks scoré par BM25 (ordre déterministe : id croissant)
_RAG_LIMITE_CHUNKS = 2000


def chercher_fichiers(requete: str, limite: int = 6) -> list[dict[str, Any]]:
    """RAG orienté agent de code : symbole exact > nom de fichier > lexical BM25.
    v10.8 (Classe 2) : les documents marqués test/fixture/secret sont EXCLUS
    du RAG destiné à l'utilisateur (filtre SQL + Python, aucune fuite)."""
    req = requete.strip()
    resultats: dict[str, dict[str, Any]] = {}
    with _lecture() as conn:
        files_all = conn.execute(
            "SELECT file_id, nom, langue, symboles FROM fichiers ORDER BY file_id ASC").fetchall()
        fixtures = {f["file_id"] for f in files_all if _est_fixture(f["nom"])}
        files = [f for f in files_all if f["file_id"] not in fixtures]

        # 1) symbole exact (fonction/classe) — priorité maximale
        symbole = None
        m = re.search(r"\b([a-zA-Z_]\w{2,})\s*\(", req)
        if m:
            symbole = m.group(1)
        for f in files:
            syms = json.loads(f["symboles"] or "[]")
            if symbole and any(symbole == s or symbole in s.split(".") for s in syms):
                resultats.setdefault(f["file_id"], {"file_id": f["file_id"], "nom": f["nom"],
                                                    "rangée": "symbole_exact", "score": 100})

        # 2) nom de fichier mentionné
        for f in files:
            nom = (f["nom"] or "").lower()
            base = nom.rsplit(".", 1)[0] if "." in nom else nom
            if base and len(base) > 2 and base in req.lower():
                resultats.setdefault(f["file_id"], {"file_id": f["file_id"], "nom": f["nom"],
                                                    "rangée": "nom_fichier", "score": 80})

        # 3) chunks : pré-filtre FTS5 rapide si disponible, sinon scan borné BM25
        rows_docs = []
        fts_utilise = False
        termes_fts = [t for t in _tok(req) if t not in _MOTS_VIDES and len(t) >= 3][:8]
        if termes_fts:
            try:
                match_expr = " OR ".join(f'"{t}"' for t in termes_fts)
                if fixtures:
                    placeholders = ",".join("?" * len(fixtures))
                    rows_docs = conn.execute(
                        f"SELECT c.id, c.texte FROM chunks_fts f "
                        f"JOIN chunks c ON c.id = f.rowid "
                        f"WHERE chunks_fts MATCH ? AND c.file_id NOT IN ({placeholders}) "
                        f"ORDER BY bm25(chunks_fts) ASC LIMIT ?",
                        (match_expr, *sorted(fixtures), 250)).fetchall()
                else:
                    rows_docs = conn.execute(
                        "SELECT c.id, c.texte FROM chunks_fts f "
                        "JOIN chunks c ON c.id = f.rowid "
                        "WHERE chunks_fts MATCH ? "
                        "ORDER BY bm25(chunks_fts) ASC LIMIT ?",
                        (match_expr, 250)).fetchall()
                fts_utilise = bool(rows_docs)
            except sqlite3.OperationalError:
                rows_docs = []
        if not rows_docs:
            if fixtures:
                placeholders = ",".join("?" * len(fixtures))
                rows_docs = conn.execute(
                    f"SELECT id, texte FROM chunks WHERE file_id NOT IN ({placeholders}) "
                    "ORDER BY id ASC LIMIT ?",
                    (*sorted(fixtures), _RAG_LIMITE_CHUNKS)).fetchall()
            else:
                rows_docs = conn.execute(
                    "SELECT id, texte FROM chunks ORDER BY id ASC LIMIT ?",
                    (_RAG_LIMITE_CHUNKS,)).fetchall()
        docs = [(r["id"], r["texte"]) for r in rows_docs]
        if docs:
            n_corpus = conn.execute("SELECT COUNT(*) c FROM chunks").fetchone()["c"] if fts_utilise else len(docs)
            bm = _bm25(req, docs, n_total=max(n_corpus, 10) if fts_utilise else None)
            seuil = 1.0 if fts_utilise else 2.0
            rank = {cid: sc for sc, cid in bm[: limite * 3] if sc > seuil}
            ids = list(rank.keys())[:30]
            rows = conn.execute(
                f"SELECT id, file_id, idx, texte, symboles FROM chunks WHERE id IN ({','.join('?' * len(ids))})",
                ids).fetchall() if ids else []
            for r in rows:
                if r["file_id"] in fixtures:   # défense en profondeur
                    continue
                syms = json.loads(r["symboles"] or "[]")
                priorite = 60 if (symbole and symbole in syms) else 30
                score = priorite + rank.get(r["id"], 0)
                cle = f"{r['file_id']}#{r['idx']}"
                resultats[cle] = {"file_id": r["file_id"], "idx": r["idx"], "rangée": "chunk",
                                  "texte": r["texte"][:600], "score": round(score, 2)}

    tries = sorted(resultats.values(), key=lambda x: (-x.get("score", 0), str(x.get("file_id"))))[:limite]
    return tries


def stat() -> dict[str, Any]:
    def compte(conn, table):
        return conn.execute(f"SELECT COUNT(*) c FROM {table}").fetchone()["c"]
    with _transaction() as conn:
        return {"tours": compte(conn, "tours"), "faits": compte(conn, "faits"),
                "erreurs": compte(conn, "erreurs"), "fichiers": compte(conn, "fichiers"),
                "chunks": compte(conn, "chunks")}


# ------------------------------------------------------- télémétrie de sortie (v10.9)
def enregistrer_sortie(fil_id: str, type_tache: str, classe: str, codes: list[str],
                       duree_ms: int = 0, non_reponse: str = "",
                       variante: str = "", empreinte: str = "") -> None:
    """v10.9 — canari de sortie (télémétrie, pas un mécanisme d'application)."""
    with _transaction() as conn:
        conn.execute(
            "INSERT INTO telemetrie_sorties (ts, fil_id, type_tache, classe, codes, duree_ms, "
            "non_reponse, variante, empreinte) VALUES (?,?,?,?,?,?,?,?,?)",
            (time.time(), fil_id[:60], type_tache[:30], classe[:30],
             json.dumps(codes or [])[:500], int(duree_ms), (non_reponse or "")[:60],
             (variante or "")[:60], (empreinte or "")[:20]))
        # borne douce : 20 000 dernières entrées suffisent pour une distribution
        conn.execute(
            "DELETE FROM telemetrie_sorties WHERE id NOT IN "
            "(SELECT id FROM telemetrie_sorties ORDER BY id DESC LIMIT 20000)")


def distribution_sortie() -> dict[str, Any]:
    """Distribution des classes terminales + diversité (télémétrie)."""
    with _transaction() as conn:
        rows = conn.execute("SELECT type_tache, classe, non_reponse, variante, empreinte "
                            "FROM telemetrie_sorties").fetchall()
    global_classes: dict[str, int] = {}
    par_domaine: dict[str, dict[str, int]] = {}
    n_nr = 0
    empreintes: dict[str, int] = {}
    for r in rows:
        cl = r["classe"] or "?"
        global_classes[cl] = global_classes.get(cl, 0) + 1
        par_domaine.setdefault(r["type_tache"] or "?", {})
        par_domaine[r["type_tache"] or "?"][cl] = par_domaine[r["type_tache"] or "?"].get(cl, 0) + 1
        if (r["non_reponse"] or "").strip():
            n_nr += 1
        emp = (r["empreinte"] or "").strip()
        if emp:
            empreintes[emp] = empreintes.get(emp, 0) + 1
    total = len(rows)
    n_emps = len(empreintes)
    top = sorted(empreintes.items(), key=lambda x: (-x[1], x[0]))[:5]
    diversite = {
        "signatures": n_emps,
        "avec_signature": sum(empreintes.values()),
        "taux_unique_pct": round(100 * n_emps / sum(empreintes.values()), 1)
                           if empreintes else 0.0,
        "top_repetees": [{"signature": s, "n": n} for s, n in top if n > 1],
    }
    return {
        "total": total,
        "non_reponses": n_nr,
        "diversite": diversite,
        "par_classe": {k: {"n": v, "pct": round(100 * v / total, 1)} for k, v in
                       sorted(global_classes.items(), key=lambda x: -x[1])} if total else {},
        "par_domaine": {d: {k: {"n": v, "pct": round(100 * v / sum(dc.values()), 1)}
                            for k, v in sorted(dc.items(), key=lambda x: -x[1])}
                        for d, dc in sorted(par_domaine.items())},
    }


# ------------------------------------------------------------------ entrainement
_CORPUS_MAX_LIGNES = 5000


def entrainer(question: str, reponse_attendue: str, source: str = "api") -> dict[str, Any]:
    """Ajoute une paire Q/R au corpus (borné : longueurs + taille du fichier)."""
    question = (question or "").strip()[:2000]
    reponse_attendue = (reponse_attendue or "").strip()[:4000]
    with _VERROU:
        DOSSIER.mkdir(parents=True, exist_ok=True)
        entree = {"question": question, "reponse_attendue": reponse_attendue,
                  "source": source[:40], "ts": time.time()}
        lignes: list[str] = []
        if CORPUS.exists():
            try:
                lignes = CORPUS.read_text(encoding="utf-8").splitlines()
            except Exception:
                lignes = []
        lignes.append(json.dumps(entree, ensure_ascii=False))
        if len(lignes) > _CORPUS_MAX_LIGNES:
            lignes = lignes[-_CORPUS_MAX_LIGNES:]
        CORPUS.write_text("\n".join(lignes) + "\n", encoding="utf-8")
    id_fait = memoriser_fait(f"{question} → {reponse_attendue}", source=f"corpus:{source}",
                             confiance=0.7, verifie=False, scope="general")
    return {"statut": "SUPPORTED", "ajoute": True, "fait_id": id_fait}


# ------------------------------------------------------------------ runs / checkpoints (v20261224)
# Source de vérité serveur des runs : permet la reprise SSE (Last-Event-ID),
# l'idempotence des envois (message_id) et l'inspection après redémarrage.
_RUNS_MAX = 500


def run_creer(run_id: str, fil_id: str | None, message_id: str | None,
              payload: dict[str, Any] | None = None, statut: str = "queued") -> None:
    maintenant = time.time()
    with _transaction() as conn:
        conn.execute(
            "INSERT OR REPLACE INTO runs (run_id, fil_id, message_id, statut, payload, resultat, erreur, cree, maj) "
            "VALUES (?,?,?,?,?,?,?,?,?)",
            (run_id, fil_id or "", message_id or "", statut,
             json.dumps(payload or {}, ensure_ascii=False), None, None, maintenant, maintenant))
        conn.execute(
            "DELETE FROM runs WHERE run_id NOT IN (SELECT run_id FROM runs ORDER BY maj DESC LIMIT ?)",
            (_RUNS_MAX,))
        conn.execute(
            "DELETE FROM run_events WHERE run_id NOT IN (SELECT run_id FROM runs)")


def run_maj(run_id: str, statut: str | None = None, resultat: dict[str, Any] | None = None,
            erreur: str | None = None) -> None:
    with _transaction() as conn:
        champs = ["maj=?"]
        vals: list[Any] = [time.time()]
        if statut is not None:
            champs.append("statut=?")
            vals.append(statut)
        if resultat is not None:
            champs.append("resultat=?")
            vals.append(json.dumps(resultat, ensure_ascii=False, default=str))
        if erreur is not None:
            champs.append("erreur=?")
            vals.append(erreur[:2000])
        vals.append(run_id)
        conn.execute(f"UPDATE runs SET {', '.join(champs)} WHERE run_id=?", vals)


def run_evenement(run_id: str, seq: int, evenement: dict[str, Any]) -> None:
    with _transaction() as conn:
        conn.execute(
            "INSERT OR REPLACE INTO run_events (run_id, seq, data) VALUES (?,?,?)",
            (run_id, int(seq), json.dumps(evenement, ensure_ascii=False, default=str)))


def run_lire(run_id: str) -> dict[str, Any] | None:
    with _transaction() as conn:
        row = conn.execute("SELECT * FROM runs WHERE run_id=?", (run_id,)).fetchone()
    if row is None:
        return None
    d = dict(row)
    for cle in ("payload", "resultat"):
        try:
            d[cle] = json.loads(d[cle]) if d.get(cle) else None
        except Exception:
            d[cle] = None
    return d


def run_lire_evenements(run_id: str, apres_seq: int = 0) -> list[dict[str, Any]]:
    with _transaction() as conn:
        rows = conn.execute(
            "SELECT seq, data FROM run_events WHERE run_id=? AND seq>? ORDER BY seq",
            (run_id, int(apres_seq))).fetchall()
    out: list[dict[str, Any]] = []
    for r in rows:
        try:
            ev = json.loads(r["data"])
        except Exception:
            continue
        ev["_seq"] = int(r["seq"])
        out.append(ev)
    return out


def run_par_message_id(message_id: str) -> dict[str, Any] | None:
    if not message_id:
        return None
    with _transaction() as conn:
        row = conn.execute(
            "SELECT run_id FROM runs WHERE message_id=? ORDER BY cree DESC LIMIT 1",
            (message_id,)).fetchone()
    return run_lire(row["run_id"]) if row else None


def fil_messages(fil_id: str, limite: int = 50) -> list[dict[str, Any]]:
    """Messages canoniques d'un fil (source de vérité serveur)."""
    with _transaction() as conn:
        rows = conn.execute(
            "SELECT role, contenu, type_tache, statut, ts FROM tours WHERE fil_id=? "
            "ORDER BY id DESC LIMIT ?", (fil_id, limite)).fetchall()
    return [dict(r) for r in reversed(rows)]
