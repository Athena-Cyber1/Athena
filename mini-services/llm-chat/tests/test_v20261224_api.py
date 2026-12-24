"""Tests v20261224 : budget de tokens, DAG d'outils, runs asynchrones,
streaming SSE, idempotence message_id, annulation et source de vérité fil."""
from __future__ import annotations

import json
import time

from fastapi.testclient import TestClient

import serveur
from athena.agent.planner import OUTILS_PARALLELES, _marquer_paralleles
from athena.agent.state import Action
from athena.llm.budget import appliquer_budget, estimer_tokens_messages


def test_budget_compacte_en_gardant_systeme_et_recent():
    messages = [
        {"role": "system", "content": "Consignes système importantes."},
        {"role": "user", "content": "ancien " * 2000},
        {"role": "assistant", "content": "vieille réponse " * 2000},
        {"role": "user", "content": "question récente"},
    ]
    avant = estimer_tokens_messages(messages)
    compacts, info = appliquer_budget(messages, max_tokens=600, reserve_sortie=100)
    assert info["compresse"] is True
    assert info["tokens_avant"] == avant
    assert info["tokens_apres"] <= info["tokens_budget"]
    assert compacts[0]["role"] == "system"
    assert "Consignes système" in compacts[0]["content"]
    assert compacts[-1]["content"] == "question récente"
    assert len(compacts) < len(messages)


def test_budget_sans_depassement_ne_touche_pas():
    messages = [{"role": "user", "content": "bonjour"}]
    compacts, info = appliquer_budget(messages, max_tokens=1000, reserve_sortie=100)
    assert compacts is messages or compacts == messages
    assert info["compresse"] is False
    assert info["messages_retires"] == 0


def test_planificateur_marque_outils_paralleles_et_dependances():
    a = Action(type="outil", outil="recherche_fichiers", arguments={})
    b = Action(type="outil", outil="recherche_web", arguments={})
    c = Action(type="outil", outil="ecrire_fichier", arguments={})
    d = Action(type="outil", outil="recherche_web", arguments={}, depend_de=["etape-1"])
    _marquer_paralleles([a, b, c, d])
    assert "recherche_fichiers" in OUTILS_PARALLELES
    assert a.parallelisable is True and a.depend_de == []
    assert b.parallelisable is True and b.depend_de == []
    assert c.parallelisable is False
    assert d.parallelisable is False and d.depend_de == ["etape-1"]


def _attendre_run(client: TestClient, run_id: str, timeout: float = 15.0):
    fin = time.time() + timeout
    while time.time() < fin:
        r = client.get(f"/runs/{run_id}")
        assert r.status_code == 200
        data = r.json()
        if data["statut"] in ("done", "error", "cancelled"):
            return data
        time.sleep(0.05)
    raise AssertionError("run non terminé dans le délai")


def test_runs_async_sse_et_sse_events():
    with TestClient(serveur.app) as client:
        r = client.post("/runs", json={
            "question": "Combien font 2+2 ?", "options": {"mode": "sec"},
            "message_id": "test-run-msg-1", "trace_id": "trace-test-1",
        })
        assert r.status_code == 202, r.text
        data = r.json()
        run_id = data["run_id"]
        assert data["events_url"] == f"/runs/{run_id}/events"
        assert data["trace_id"] == "trace-test-1"
        assert r.headers.get("x-athena-run-id") == run_id
        assert r.headers.get("x-trace-id") == "trace-test-1"

        rec = _attendre_run(client, run_id)
        assert rec["statut"] == "done"
        assert rec["resultat"] and rec["resultat"].get("reponse")
        assert "llm_appels" in rec["resultat"]
        assert rec["resultat"]["run_id"] == run_id
        assert "usage" in rec["resultat"]

        # Idempotence POST /runs avec le même message_id → même run.
        r2 = client.post("/runs", json={
            "question": "Combien font 2+2 ?", "options": {"mode": "sec"},
            "message_id": "test-run-msg-1",
        })
        assert r2.status_code in (200, 202)
        assert r2.json()["run_id"] == run_id
        assert r2.json().get("idempotent") is True

        # Rejeu SSE complet.
        with client.stream("GET", f"/runs/{run_id}/events?after=0") as flux:
            assert flux.status_code == 200
            assert "text/event-stream" in flux.headers["content-type"]
            corps = "".join(flux.iter_text())
        assert "event: final" in corps
        assert run_id in corps

        # Reprise depuis un seq avancé : rien à rejouer sauf heartbeat/fermeture.
        with client.stream("GET", f"/runs/{run_id}/events",
                           headers={"Last-Event-ID": "999999"}) as flux2:
            corps2 = "".join(flux2.iter_text())
        assert "event: final" not in corps2

        # Source de vérité du fil.
        fil_id = data["fil_id"] or rec["fil_id"]
        rfil = client.get(f"/fils/{fil_id}/messages")
        assert rfil.status_code == 200
        assert any("4" in str(m.get("contenu", "")) for m in rfil.json()["messages"])


def test_chat_idempotent_et_annulation():
    with TestClient(serveur.app) as client:
        corps = {"question": "Combien font 2+2 ?", "options": {"mode": "sec"},
                 "message_id": "test-chat-msg-1"}
        r1 = client.post("/chat", json=corps)
        assert r1.status_code == 200, r1.text
        d1 = r1.json()
        assert d1.get("reponse")
        assert r1.headers.get("x-athena-run-id")
        r2 = client.post("/chat", json=corps)
        assert r2.status_code == 200
        d2 = r2.json()
        assert d2.get("idempotent") is True
        assert d2.get("run_id") == d1.get("run_id")

        # Annulation d'un run déjà terminé : réponse idempotente, pas de crash.
        run_id = r1.headers["x-athena-run-id"]
        rc = client.post(f"/runs/{run_id}/cancel")
        assert rc.status_code == 200
        assert rc.json()["ok"] is True
        assert client.post("/runs/inconnu-xyz/cancel").status_code == 404


def test_chat_stream_sse_emet_final():
    with TestClient(serveur.app) as client:
        with client.stream("POST", "/chat/stream", json={
            "question": "Combien font 2+2 ?", "options": {"mode": "sec"},
            "message_id": "test-stream-msg-1",
        }) as r:
            assert r.status_code == 200, r.read()
            assert "text/event-stream" in r.headers["content-type"]
            assert r.headers.get("x-athena-run-id")
            corps = "".join(r.iter_text())
        assert "event:" in corps
        assert "event: final" in corps
        assert '"reponse"' in corps


def test_erreur_http_normalisee_avec_trace():
    with TestClient(serveur.app) as client:
        r = client.post("/chat", json={"question": ""},
                        headers={"X-Trace-Id": "trace-err-42"})
        assert r.status_code == 422
        d = r.json()
        assert d.get("code") == "HTTP_422"
        assert d.get("trace_id") == "trace-err-42"
        assert r.headers.get("x-trace-id") == "trace-err-42"
