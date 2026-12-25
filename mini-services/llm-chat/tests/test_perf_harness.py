"""Tests de performance du harness : compresseur d'observations, cache d'outils in-run, FTS5."""
from __future__ import annotations

from athena.agent import executor, observer
from athena.agent.state import Action, AgentState
from athena.memory import store as memoire
from athena.tools import registry as reg


def test_compresser_observation_dedoublonne_et_borne():
    brut = "\n".join(["OK line"] * 20 + ["", "", "", "ERROR detail"] + ["x" * 100] * 30)
    comp = observer.compresser_observation(brut, max_chars=400)
    assert "(x20 lignes identiques)" in comp
    assert len(comp) <= 440
    assert "ERROR detail" in comp


def test_memoisation_outil_lecture_dans_un_meme_run(monkeypatch):
    appels = {"n": 0}

    def faux_outil(**kwargs):
        appels["n"] += 1
        return {"statut": "SUPPORTED", "resultats": [{"nom": "demo.py", "texte": "def f(): pass"}]}

    monkeypatch.setattr(reg.REGISTRE["recherche_fichiers"], "executer", faux_outil)
    state = AgentState(but="cherche demo", fil_id="fil-cache-test")
    a1 = Action(type="outil", outil="recherche_fichiers", arguments={"requete": "demo"})
    a2 = Action(type="outil", outil="recherche_fichiers", arguments={"requete": "demo"})

    o1 = executor.executer(a1, state)
    o2 = executor.executer(a2, state)
    assert o1.succes and o2.succes
    assert appels["n"] == 1, "la seconde exécution identique doit venir du cache in-run"
    assert o2.duree_ms == 0


def test_sqlite_fts5_index_et_recherche():
    fid = "f-fts5-perf-test"
    memoire.enregistrer_fichier(
        {
            "file_id": fid,
            "nom": "architecture_cache.py",
            "mime": "text/plain",
            "sha256": "abc123",
            "langue": "python",
            "lignes": 10,
            "symboles": ["calculer_ewma"],
            "taille": 96,
        },
        [
            {
                "idx": 0,
                "texte": "def calculer_ewma(alpha, valeur):\n    # optimisation latence harness fts5\n    return alpha * valeur",
                "symboles": ["calculer_ewma"],
            }
        ],
    )
    try:
        res = memoire.chercher_fichiers("optimisation latence harness fts5", limite=5)
        assert any(r.get("file_id") == fid for r in res), f"FTS5/BM25 doit retrouver {fid}, obtenu: {res}"
    finally:
        memoire.supprimer_fichier(fid)
