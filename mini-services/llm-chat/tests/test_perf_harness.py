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
        carte = reg.executer("repo_map", {"limite_fichiers": 20, "max_chars": 2000})
        assert carte["statut"] == "SUPPORTED"
        assert "architecture_cache.py" in carte["carte"]
        assert "calculer_ewma" in carte["carte"]
    finally:
        memoire.supprimer_fichier(fid)


def test_oracle_verifier_code_python_et_json():
    ok_py = reg.executer("verifier_code", {"code": "def f(x):\n    return x + 1\n", "langue": "python"})
    assert ok_py["statut"] == "VERIFIED"
    ko_py = reg.executer("verifier_code", {"code": "def f(x)\n    return x\n", "langue": "python"})
    assert ko_py["statut"] == "ERREUR"
    assert ">>" in ko_py["extrait_fautif"]
    ok_js = reg.executer("verifier_code", {"code": '{"a": 1}', "langue": "json"})
    assert ok_js["statut"] == "VERIFIED"
    ko_js = reg.executer("verifier_code", {"code": '{"a": }', "langue": "json"})
    assert ko_js["statut"] == "ERREUR"


def test_contradiction_faits_et_working_memory_card_et_scorecard():
    from fastapi.testclient import TestClient
    import serveur
    from athena.llm.budget import appliquer_budget

    # 1) Résolution de contradiction sur faits
    old_id = memoire.memoriser_fait("Le port API AthenaV99 est 8888", source="test")
    new_id = memoire.remplacer_fait(old_id, "Le port API AthenaV99 est 9999", source="test")
    assert new_id > old_id
    faits = memoire.chercher_faits("port AthenaV99")
    assert any("9999" in f["contenu"] for f in faits)
    assert not any("8888" in f["contenu"] for f in faits)

    # 2) Working Memory Card lors de la compaction
    msgs = [{"role": "system", "content": "Tu es Athéna."}]
    msgs.append({"role": "user", "content": "Corrige le bug dans src/app/api/health/route.ts (erreur 403)"})
    for i in range(12):
        msgs.append({"role": "assistant" if i % 2 else "user", "content": f"Tour {i} " + ("x" * 600)})
    msgs.append({"role": "user", "content": "Quelle est la suite ?"})
    compacts, info = appliquer_budget(msgs, max_tokens=900, reserve_sortie=200)
    assert info["compresse"] is True
    assert info.get("fiche_travail") is True
    assert compacts[0]["content"] == "Tu es Athéna."  # préfixe système intact (KV-cache)
    assert any("[MEMOIRE_TRAVAIL" in str(m.get("content", "")) for m in compacts)

    # 3) Endpoint /telemetrie/scorecard
    client = TestClient(serveur.app)
    r = client.get("/telemetrie/scorecard")
    assert r.status_code == 200
    assert "par_tache" in r.json()
