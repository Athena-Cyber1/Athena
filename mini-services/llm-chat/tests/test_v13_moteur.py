"""Tests de non-régression v1.3 — moteur (audit §3).

Couvre : mode sec déterministe, bornes solveurs/TVA/overflow, simulateur &
sandbox opt-in, ingestion archives/erreurs/troncature, store concurrent,
routage skills resserré, agent_local commande explicite, planner, grammaire
COD/COI, claims LLM HYPOTHESIS, voix (langue/verrou/reset), MCP (config
stricte, JSON imbriqué, fermeture, plafond, classement mutant).
"""
from __future__ import annotations

import io
import json
import sys
import tarfile
import threading
import time
import zipfile

import pytest


# --------------------------------------------------------------------- mode sec
def test_mode_sec_aucun_appel_llm(monkeypatch):
    import athena.llm.engine as engine
    from athena.agent import policies
    from athena.agent.agent import run_agent
    from athena.agent.observer import raisonner_llm
    from athena.agent.state import AgentState

    appels: list[int] = []
    recherches: list[int] = []

    def interdit(*args, **kwargs):
        appels.append(1)
        raise AssertionError("MOTEUR.complete appelé en mode sec")

    def recherche_interdite(*args, **kwargs):
        recherches.append(1)
        raise AssertionError("MOTEUR.search appelé en mode sec")

    monkeypatch.setattr(engine.MOTEUR, "disponible", lambda cache_s=0.0: True)
    monkeypatch.setattr(engine.MOTEUR, "complete", interdit)
    monkeypatch.setattr(engine.MOTEUR, "search", recherche_interdite)

    # raisonner_llm court-circuite AVANT même disponible()
    état = AgentState(but="test", mode="sec")
    obs = raisonner_llm(état, [{"role": "user", "content": "bonjour"}])
    assert obs.erreurs == ["MODE_SEC"]
    assert obs.resultat["statut"] == "UNKNOWN"

    # _hedge ne produit rien en mode sec
    assert policies._hedge(état) == ""

    r = run_agent("Explique le principe du pare-feu informatique", mode="sec")
    assert r["reponse"]
    assert appels == [], "aucun appel LLM ne doit avoir lieu en mode sec"
    assert recherches == [], "aucune recherche web (pont LLM) en mode sec"


# ------------------------------------------------------------------- solveurs
def test_tva_augmentation_reduction():
    from athena.verification import math as m

    r = m.resoudre("Un article coûte 100 € avec 20 % de TVA.")
    assert r["statut"] == "VERIFIED", r
    assert r["resultat_num"] == 120.0
    assert "120" in r["resultat"]

    r2 = m.resoudre("Un article coûte 100 € avec 20 % de réduction.")
    assert r2["statut"] == "VERIFIED", r2
    assert r2["resultat_num"] == 80.0

    r3 = m.resoudre("Un article coûte 100 € avec une augmentation de 20 %.")
    assert r3["statut"] == "VERIFIED", r3
    assert r3["resultat_num"] == 120.0


def test_overflow_solveur_math_sans_crash():
    from athena.verification import math as m

    for q in ("2^10000", "9^9999999", "2 ^ 9999999"):
        r = m.resoudre(q)
        assert r["statut"] != "VERIFIED" or r.get("resultat_num") is None
        assert r["statut"] == "UNKNOWN", (q, r)
        assert r.get("raison") in ("LIMITE_CALCUL", "STRUCTURE_NON_RECONNUE"), (q, r)


def test_simulateur_code_borne_range_et_chaines():
    from athena.verification import code as c

    # range virtuel : assignation instantanée, jamais matérialisé
    t0 = time.monotonic()
    r = c.simuler("x = range(10**18)")
    assert r["statut"] == "VERIFIED", r
    assert time.monotonic() - t0 < 2.0
    assert "range(" in r["variables"].get("x", "")

    # sum(range géant) → borné (NON_SUPPORTÉ), pas de matérialisation
    r2 = c.simuler("print(sum(range(10**18)))")
    assert r2["statut"] == "NON_SUPPORTÉ", r2

    # chaîne géante bornée
    r3 = c.simuler("print('a' * 10**9)")
    assert r3["statut"] == "NON_SUPPORTÉ", r3

    # boucle très longue bornée par MAX_PAS
    r4 = c.simuler("for i in range(10**18):\n    pass")
    assert r4["statut"] == "NON_SUPPORTÉ", r4


def test_sandbox_desactivee_par_defaut(monkeypatch):
    from athena.verification import code as c

    monkeypatch.delenv("ATHENA_ALLOW_PYTHON_SANDBOX", raising=False)
    r = c.sandbox("print(1+1)")
    assert r["statut"] == "UNKNOWN"
    assert r["sandbox"] == "desactive"
    assert "ATHENA_ALLOW_PYTHON_SANDBOX" in r["raison"]

    # resoudre_code reste déterministe via AST, sandbox signalée désactivée
    r2 = c.resoudre_code("```python\nprint(1+1)\n```")
    assert r2["statut"] == "VERIFIED" and r2["sortie"] == "2"
    assert r2.get("sandbox") == "desactive"


def test_sandbox_optin_refus_et_execution(monkeypatch):
    from athena.verification import code as c

    monkeypatch.setenv("ATHENA_ALLOW_PYTHON_SANDBOX", "1")
    # import interdit par l'analyse statique
    r = c.sandbox("import os\nprint(os.getcwd())")
    assert r["statut"] == "ERREUR" and r.get("refus") is True
    assert "import interdit" in r["raison"]

    # code sûr exécuté, sortie croisée
    r2 = c.resoudre_code("```python\nprint(1+1)\n```")
    assert r2["statut"] == "VERIFIED", r2
    assert r2["sortie"] == "2"
    assert "sandbox" in r2.get("croisement", "") or "AST ==" in r2.get("croisement", "") or r2.get("methode") == "simulateur_ast"


def test_sandbox_timeout_tue_le_processus(monkeypatch):
    from athena.verification import code as c

    monkeypatch.setenv("ATHENA_ALLOW_PYTHON_SANDBOX", "1")
    t0 = time.monotonic()
    r = c.sandbox("while True:\n    pass", timeout=0.7)
    assert r["statut"] == "ERREUR"
    assert "timeout" in r["raison"]
    assert time.monotonic() - t0 < 6.0


# ------------------------------------------------------------------ ingestion
def test_ingestion_docx_xlsx_pdf_corrompus_422_et_failed():
    from athena.tools import files as f

    # DOCX corrompu (octets non-UTF8 pour éviter le sniff texte)
    r = f.ingester("corrompu.docx", b"\x00\x01\x02pas un docx")
    assert r["statut"] == "ERREUR" and r.get("status") == "failed", r
    assert "DOCX illisible" in r["raison"]

    # XLSX corrompu
    r2 = f.ingester("corrompu.xlsx", b"\x00\x01\x02pas un xlsx")
    assert r2["statut"] == "ERREUR" and r2.get("status") == "failed", r2
    assert "XLSX illisible" in r2["raison"]


def test_ingestion_pdf_parseur_exception(monkeypatch):
    from athena.tools import files as f

    class FauxPdfReader:
        def __init__(self, *a, **k):
            raise ValueError("pdf corrompu")

    faux = type(sys)("pypdf")
    faux.PdfReader = FauxPdfReader
    monkeypatch.setitem(sys.modules, "pypdf", faux)

    r = f.ingester("corrompu.pdf", b"%PDF-1.4 donnees invalides")
    assert r["statut"] == "ERREUR" and r.get("status") == "failed", r
    assert "PDF illisible" in r["raison"]


def test_ingestion_zip_bombe_ratio_ignore():
    from athena.tools import files as f

    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("bombe.py", "A" * 1_000_000)
    r = f.ingester("bombe.zip", buf.getvalue())
    # le membre à ratio suspect est ignoré : pas de texte extrait, notes explicites
    assert r["statut"] == "UNKNOWN", r
    assert any("ratio de compression suspect" in n for n in r["notes"]), r["notes"]
    assert len(r.get("notes", [])) >= 1


def test_ingestion_tar_magic_ustar():
    from athena.tools import files as f

    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w", format=tarfile.USTAR_FORMAT) as tf:
        data = b"def bonjour():\n    print('salut')\n"
        info = tarfile.TarInfo("a.py")
        info.size = len(data)
        tf.addfile(info, io.BytesIO(data))
    octets = buf.getvalue()
    dt = f.detecter_type("archive.dat", octets)
    assert dt["mime"] == "application/x-tar", dt
    r = f.ingester("archive.dat", octets)
    assert r["statut"] == "SUPPORTED", r
    assert any("TAR 1 entrées" in n for n in r["notes"]), r["notes"]


def test_ingestion_troncature_signalee():
    from athena.tools import files as f

    morceaux, tronque = f._morceaux("x" * 100_000, "texte", max_chunks=3)
    assert len(morceaux) == 3 and tronque is True

    r = f.ingester("note.txt", b"bonjour le monde")
    assert r["statut"] == "SUPPORTED", r
    assert r["tronque"] is False
    assert "tronque" in r


def test_store_concurrence_lectures_ecritures():
    from athena.memory import store as memoire

    erreurs: list[BaseException] = []

    def travailleur(idx: int):
        try:
            for j in range(15):
                memoire.memoriser_tour(f"fil-conc-{idx}", "utilisateur", f"message {idx}-{j}")
                memoire.memoriser_fait(f"fait concurrent {idx}-{j}", source="test", confiance=0.5)
                memoire.stat()
                memoire.chercher_faits("fait concurrent")
        except BaseException as e:  # noqa: BLE001
            erreurs.append(e)

    fils = [threading.Thread(target=travailleur, args=(i,)) for i in range(6)]
    for t in fils:
        t.start()
    for t in fils:
        t.join(timeout=20)
    assert not erreurs, erreurs
    assert memoire.stat()["tours"] >= 90


# ---------------------------------------------------------- skills / agent_local
def test_skills_motifs_resserres():
    from athena.agent import skills

    s = skills.selectionner("FACTUEL", "Pourquoi une plante a-t-elle besoin de lumière ?")
    assert s is None or s.nom != "repair-code", s.nom

    s2 = skills.selectionner("CONVERSATIONNEL", "Qu'est-ce que le rendu 3D ?")
    assert s2 is None or s2.nom != "browser-rendu", s2.nom

    # les vrais cas restent routés
    assert skills.selectionner("CODE", "le jeu plante quand je tire").nom == "repair-code"
    assert skills.selectionner("CODE", "fais une capture de la page").nom == "browser-rendu"


def test_agent_local_commande_explicite():
    from athena.tools import enregistres as e

    assert e.extraire_commande("combien font 2+2 ?") is None
    assert e.extraire_commande("commande : echo bonjour") == "echo bonjour"
    assert e.extraire_commande("```bash\necho salut\n```") == "echo salut"
    # une question brute n'est JAMAIS transmise comme commande
    r = e.agent_local("affiche le contenu du dossier")
    assert r["statut"] == "UNKNOWN"
    assert "commande explicite requise" in r["raison"]


# ---------------------------------------------------------------- planner/classif
def test_classifier_combien_de_pays_factuel():
    from athena.agent import planner

    assert planner.classifier("Combien de pays y a-t-il en Afrique ?") == "FACTUEL"
    # les vrais calculs restent MATH
    assert planner.classifier("Combien de minutes dans une journée ?") == "MATH"
    assert planner.classifier("Combien font 15*3 ?") == "MATH"


def test_replanifier_math_utilise_resultat_num():
    from athena.agent import planner
    from athena.agent.state import AgentState, Observation

    st = AgentState(but="Un problème avec 2 chats et 42 en résultat")
    st.type_tache = "MATH"
    st.reponse_courte = "Il y a 2 chats, résultat 42"
    st.observations.append(Observation(
        action=None, outil="solveur_math", succes=True, id="O-01",
        resultat={"statut": "VERIFIED", "resultat": "42", "resultat_num": 42.0}))
    plan = planner.replanifier(st)
    codes = [a.arguments.get("code", "") for a in plan if a.outil == "python_sandbox"]
    assert any("print(42)" in c for c in codes), codes


# -------------------------------------------------------------------- grammaire
def test_grammaire_cod_coi_et_inconnu():
    from athena.verification import grammar as g

    r = g.analyser_participe("Elles se sont lavées.")
    assert r["statut"] == "VERIFIED" and r["correcte"] is True, r

    r2 = g.analyser_participe("Elles se sont lavé les mains.")
    assert r2["statut"] == "VERIFIED" and r2["correcte"] is True, r2

    r3 = g.analyser_participe("Elles se sont lavés les mains.")
    assert r3["statut"] == "VERIFIED" and r3["correcte"] is False
    assert r3["forme_attendue"] == "lavé"

    r4 = g.analyser_participe("Elles se sont parlé.")
    assert r4["statut"] == "VERIFIED" and r4["correcte"] is True, r4

    r5 = g.analyser_participe("Elles se sont baignées à la piscine.")
    assert r5["statut"] == "UNKNOWN", r5
    assert "COD/COI" in r5["raison"]


# ----------------------------------------------------------------- claims LLM
def test_claims_llm_hypothesis_et_dedup(monkeypatch):
    import athena.llm.engine as engine
    from athena.agent import observer
    from athena.agent.state import AgentState

    monkeypatch.setattr(engine.MOTEUR, "disponible", lambda cache_s=0.0: True)
    monkeypatch.setattr(engine.MOTEUR, "complete",
                        lambda *a, **k: {"texte": "La Terre tourne autour du Soleil.",
                                         "duree_ms": 3, "fin": "stop"})
    st = AgentState(but="test", mode="auto")
    obs = observer.raisonner_llm(st, [{"role": "user", "content": "question"}])
    assert obs.succes is True
    observer.observer(obs, st)
    observer.observer(obs, st)  # dédup
    claims_llm = [c for c in st.claims if c.source == "llm"]
    assert len(claims_llm) == 1
    assert claims_llm[0].statut == "HYPOTHESIS"
    assert claims_llm[0].preuves == []
    assert claims_llm[0].confiance <= 0.3


# ------------------------------------------------------------------------- voix
def test_voix_langue_reinitialiser_complet():
    from athena.agent import voix

    assert voix.langue_de("good morning") == "en"
    assert voix.langue_de("bonjour comment ça va ?") == "fr"
    voix._DERNIERE_VARIANTE["test"] = "variante"
    voix.memoriser("bonjour", variante="v", classe="conversationnelle")
    voix.reinitialiser()
    assert voix._DERNIERE_VARIANTE == {}
    assert voix.etat_historique() == []
    assert voix.est_honnete("Je ne peux pas déterminer la réponse avec certitude.")
    assert not voix.est_honnete("La réponse est 42, sans aucun doute.")


# -------------------------------------------------------------------------- MCP
def test_mcp_config_stricte_et_env(tmp_path, monkeypatch):
    from athena.tools import mcp

    p = tmp_path / "mcp.json"
    p.write_text(json.dumps({"mcpServers": {}}), encoding="utf-8")
    assert mcp.lire_config(p) == {}

    monkeypatch.setenv("MON_VAR", "valeur-test")
    p2 = tmp_path / "mcp2.json"
    p2.write_text(json.dumps({"mcpServers": {"srv": {
        "type": "local", "command": ["echo", "${MON_VAR}"],
        "env": {"CLE": "${MON_VAR}"}, "enabled": True}}}), encoding="utf-8")
    cfg = mcp.lire_config(p2)
    assert set(cfg) == {"srv"}
    assert cfg["srv"]["command"] == ["echo", "valeur-test"]
    assert cfg["srv"]["env"] == {"CLE": "valeur-test"}


def test_mcp_json_imbrique_raw_decode():
    from athena.tools import mcp

    appel = mcp._extraire_appel_direct('mcp(srv.outil) {"a": {"b": [1, 2]}, "c": "x"}')
    assert appel == ("srv", "outil", {"a": {"b": [1, 2]}, "c": "x"}), appel
    obj = mcp._extraire_json_objet('bla bla {"x": {"y": 2}} fin')
    assert obj == {"x": {"y": 2}}


def test_mcp_classement_mutant():
    from athena.tools import mcp

    assert mcp.outil_est_mutant("s", "create_page") is True
    assert mcp.outil_est_mutant("s", "delete_file") is True
    assert mcp.outil_est_mutant("s", "execute_luau") is True
    assert mcp.outil_est_mutant("s", "get_page") is False
    assert mcp.outil_est_mutant("s", "read_file") is False
    assert mcp.outil_est_mutant("s", "search") is False
    assert mcp.outil_est_mutant("s", "outil_inconnu") is True
    # pas de faux positif sur un token qui CONTIENT « put » (« output »)
    assert mcp.outil_est_mutant("s", "get_output") is False
    # nom inconnu sans token de lecture → prudent (mutant)
    assert mcp.outil_est_mutant("s", "compute") is True


def test_mcp_fermer_sur_echec_et_force(monkeypatch):
    from athena.tools import mcp

    fermes: list[str] = []

    class FauxClient:
        def __init__(self, nom):
            self.nom = nom

        def demarrer(self):
            if self.nom == "echec":
                raise RuntimeError("démarrage impossible")

        def outils(self):
            return []

        def fermer(self):
            fermes.append(self.nom)

    monkeypatch.setattr(mcp, "lire_config", lambda *a, **k: {
        "echec": {"type": "local", "command": ["x"]},
        "ok": {"type": "local", "command": ["y"]},
    })
    monkeypatch.setattr(mcp, "_construire_client", lambda nom, cfg: FauxClient(nom))
    monkeypatch.setattr(mcp, "MAX_REDEMARRAGES", 10)
    mcp.fermer_tout()
    mcp._DEMARRAGES.clear()
    try:
        vue = mcp.connecter()
        etats = {s["nom"]: s["etat"] for s in vue["serveurs"]}
        assert etats == {"echec": "erreur", "ok": "connecte"}, etats
        # le client en échec a été fermé (pas de fuite de processus)
        assert "echec" in fermes

        # force=True remplace le client 'ok' et ferme l'ancien
        fermes.clear()
        vue2 = mcp.connecter(force=True)
        assert any(s["nom"] == "ok" and s["etat"] == "connecte" for s in vue2["serveurs"])
        assert "ok" in fermes
    finally:
        mcp.fermer_tout()
        mcp._DEMARRAGES.clear()


def test_mcp_plafond_redemarrages(monkeypatch):
    from athena.tools import mcp

    class FauxClient:
        def demarrer(self):
            raise RuntimeError("boom")

        def outils(self):
            return []

        def fermer(self):
            pass

    monkeypatch.setattr(mcp, "lire_config", lambda *a, **k: {"s": {"command": ["x"]}})
    monkeypatch.setattr(mcp, "_construire_client", lambda nom, cfg: FauxClient())
    monkeypatch.setattr(mcp, "MAX_REDEMARRAGES", 2)
    mcp.fermer_tout()
    mcp._DEMARRAGES.clear()
    try:
        for _ in range(3):
            vue = mcp.connecter(force=True)
            etat = [s for s in vue["serveurs"] if s["nom"] == "s"][0]
            assert etat["etat"] == "erreur"
        assert "redémarrages trop fréquents" in etat["erreur"], etat["erreur"]
    finally:
        mcp.fermer_tout()
        mcp._DEMARRAGES.clear()
