"""Tests de la boucle de complétion « jusqu'au bout » dans observer.py."""
from unittest.mock import patch

from athena.agent import observer
from athena.agent.state import AgentState


def test_detecteur_completude_observer():
    assert observer._est_reponse_incomplete("Réponse complète.", "stop") == (False, None)
    assert observer._est_reponse_incomplete("```py\nprint(1)\n```", "stop") == (False, None)
    assert observer._est_reponse_incomplete("Début coupé", "length") == (True, "length")
    assert observer._est_reponse_incomplete("```py\ndef f():\n    return 1", "stop") == (True, "bloc_code_ouvert")
    assert observer._est_reponse_incomplete("<html><body><p>ok", "stop") == (True, "html_inacheve")
    assert observer._est_reponse_incomplete("```py\ndef f():\n    # ... reste du code\n```", "stop") == (True, "code_abrege")


def test_fusion_sans_couture_observer():
    fusion, ajout = observer._fusionner_sans_couture(
        "```python\ndef add(a, b):\n    return a + ",
        "Voici la suite :\n```python\n    return a + b\n```",
    )
    assert fusion == "```python\ndef add(a, b):\n    return a + b\n```"
    assert ajout == "b\n```"


def test_raisonner_llm_enchaîne_jusqua_completude():
    state = AgentState(but="Ecris une fonction Python")
    segments = [
        {"texte": "Voici :\n```python\ndef carre(x):\n    return x * ", "fin": "length", "duree_ms": 10},
        {"texte": "return x * x\n# fin", "fin": "stop", "duree_ms": 12},  # fence encore ouvert !
        {"texte": "Voici la suite :\n```python\n# fin\n```", "fin": "stop", "duree_ms": 8},
    ]
    appels = []

    def faux_complete(msgs, **kwargs):
        idx = len(appels)
        appels.append(msgs)
        return dict(segments[idx])

    with patch.object(observer.MOTEUR, "disponible", return_value=True), \
         patch.object(observer.MOTEUR, "complete", side_effect=faux_complete):
        obs = observer.raisonner_llm(state, [{"role": "user", "content": "test"}])

    assert obs.succes is True
    assert len(appels) == 3
    assert obs.resultat["texte"] == "Voici :\n```python\ndef carre(x):\n    return x * x\n# fin\n```"
    assert state.derniere_fin == "stop"


def test_infra_p0_p1_serveur_et_hitl():
    import serveur
    from athena.agent import executor
    from athena.agent.state import Action
    from athena.tools import registry as reg

    # 1. RequeteChat accepte un prompt long (> 8 000 car., ex. avec <plan_publie_par_ti>)
    req_longue = serveur.RequeteChat(question="a" * 12000)
    assert len(req_longue.question) == 12000

    # 2. /sante expose llm_disponible aligné sur llm
    s = serveur.sante()
    assert "llm_disponible" in s
    assert s["llm_disponible"] == s["llm"]

    # 3. _run_emit borne rec["events"] en RAM tout en préservant les événements structurels
    rid = "run-cap-test-01"
    rec = serveur._run_creer(rid, "fil-cap", None, statut="running")
    serveur._run_emit(rid, {"type": "plan.created", "goal": "test"})
    for i in range(serveur._RUN_EVENTS_MAX + 150):
        serveur._run_emit(rid, {"type": "token", "texte": str(i)})
    assert len(rec["events"]) <= serveur._RUN_EVENTS_MAX
    assert any(e.get("type") == "plan.created" for e in rec["events"])
    serveur._RUNS.pop(rid, None)

    # 4. executor.py bloque un outil MCP mutant si le callback HITL refuse
    state = AgentState(but="test hitl")
    state.demander_approbation = lambda outil, args=None, diff=None: {"decision": "deny", "raison": "humain"}
    nom_outil = "mcp:demo:delete_all"
    reg.REGISTRE[nom_outil] = lambda _args: {"statut": "OK"}
    try:
        with patch.object(executor.tmcp, "outil_est_mutant", return_value=True):
            obs = executor.executer(Action(type="outil", objectif="supprimer", outil=nom_outil, arguments={}), state)
        assert obs.succes is False
        assert obs.resultat.get("statut") == "REFUSE_HITL"
    finally:
        reg.REGISTRE.pop(nom_outil, None)
