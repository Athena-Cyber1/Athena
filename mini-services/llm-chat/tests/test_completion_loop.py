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
