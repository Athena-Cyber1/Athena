"""Tests HITL : POST /runs/{run_id}/approve et annulation sur run waiting_approval."""
from __future__ import annotations

import threading
import time

from fastapi.testclient import TestClient

import serveur


def test_hitl_approval_allow_et_evenements():
    client = TestClient(serveur.app)
    run_id = "run-hitl-allow-1"
    serveur._run_creer(run_id, "fil-hitl", None, statut="running")
    resultat_holder: dict = {}

    def _travail():
        resultat_holder["res"] = serveur._run_demander_approbation(
            run_id,
            outil="patch",
            args={"chemin": "demo.txt"},
            diff="- avant\n+ apres",
            timeout=5.0,
        )

    t = threading.Thread(target=_travail, daemon=True)
    t.start()

    # Attendre que le run passe en waiting_approval
    deadline = time.time() + 3.0
    approval_id = None
    while time.time() < deadline:
        r = client.get(f"/runs/{run_id}")
        assert r.status_code == 200
        body = r.json()
        if body["statut"] == "waiting_approval" and body["approvals_en_attente"]:
            approval_id = body["approvals_en_attente"][0]["approval_id"]
            assert body["approvals_en_attente"][0]["diff"] == "- avant\n+ apres"
            break
        time.sleep(0.03)

    assert approval_id is not None, "le run doit exposer une approbation en attente"

    r_ok = client.post(
        f"/runs/{run_id}/approve",
        json={"approval_id": approval_id, "decision": "allow"},
    )
    assert r_ok.status_code == 200
    assert r_ok.json()["decision"] == "allow"

    t.join(timeout=3.0)
    assert not t.is_alive()
    assert resultat_holder["res"]["decision"] == "allow"
    assert resultat_holder["res"]["raison"] == "humain"

    rec = serveur._run_get(run_id)
    types = [e.get("type") for e in rec["events"]]
    assert "approval.required" in types
    assert "approval.resolved" in types
    serveur._run_terminer(run_id, "done", {"ok": True})


def test_hitl_cancel_debloque_approbation():
    client = TestClient(serveur.app)
    run_id = "run-hitl-cancel-1"
    serveur._run_creer(run_id, "fil-hitl-2", None, statut="running")
    resultat_holder: dict = {}

    def _travail():
        resultat_holder["res"] = serveur._run_demander_approbation(
            run_id, outil="exec", args={"commande": "echo 1"}, timeout=5.0
        )

    t = threading.Thread(target=_travail, daemon=True)
    t.start()

    deadline = time.time() + 3.0
    while time.time() < deadline:
        r = client.get(f"/runs/{run_id}").json()
        if r["statut"] == "waiting_approval":
            break
        time.sleep(0.03)

    rc = client.post(f"/runs/{run_id}/cancel")
    assert rc.status_code == 200

    t.join(timeout=3.0)
    assert not t.is_alive()
    assert resultat_holder["res"]["decision"] == "deny"
    assert resultat_holder["res"]["raison"] == "annule"
    serveur._run_terminer(run_id, "cancelled", None)
