"""Tests HTTP FastAPI (TestClient) v1.3 : /sante, /chat, ingestion, contenu,
Content-Disposition RFC 5987 et confirmation MCP (428)."""
from __future__ import annotations

from fastapi.testclient import TestClient

import serveur


def test_sante_et_skills():
    with TestClient(serveur.app) as client:
        r = client.get("/sante")
        assert r.status_code == 200
        data = r.json()
        assert data["ok"] is True and data["service"] == "athena"
        assert "memoire" in data

        r2 = client.get("/skills")
        assert r2.status_code == 200
        assert any(s["nom"] == "math-exact" for s in r2.json()["skills"])


def test_chat_deterministe_et_validation():
    with TestClient(serveur.app) as client:
        r = client.post("/chat", json={"question": "Combien font 2+2 ?",
                                       "options": {"mode": "sec"}})
        assert r.status_code == 200
        data = r.json()
        assert data["reponse"]
        assert "4" in data["reponse"]

        # requête invalide (question vide) → 422
        r2 = client.post("/chat", json={"question": ""})
        assert r2.status_code == 422


def test_ingest_contenu_et_content_disposition():
    with TestClient(serveur.app) as client:
        r = client.post("/files/ingest", files={
            "fichier": ("note.txt", b"bonjour le monde", "text/plain")})
        assert r.status_code == 200, r.text
        data = r.json()
        assert data["statut"] == "SUPPORTED"
        assert data["tronque"] is False
        fid = data["file_id"]

        r2 = client.get(f"/files/{fid}/contenu")
        assert r2.status_code == 200
        assert "bonjour le monde" in r2.text
        cd = r2.headers["content-disposition"]
        assert cd.startswith("attachment;")
        assert 'filename="note.txt"' in cd

        # téléchargement d'un fichier inconnu → 404
        assert client.get("/files/inexistant/contenu").status_code == 404


def test_ingest_echec_422_et_trace_failed():
    with TestClient(serveur.app) as client:
        r = client.post("/files/ingest", files={
            "fichier": ("corrompu.docx", b"\x00\x01\x02pas un docx",
                        "application/octet-stream")})
        assert r.status_code == 422, r.text
        data = r.json()
        assert data["statut"] == "ERREUR"
        assert data["file_id"]
        rec = client.get(f"/files/{data['file_id']}").json()["fichier"]
        assert rec["statut"] == "failed"


def test_content_disposition_rfc5987_emoji_et_injection():
    cd = serveur._content_disposition("capture 😀.txt", "abc123")
    assert cd.startswith('attachment; filename="')
    assert "filename*=UTF-8''" in cd
    assert "😀" not in cd  # pas de caractère brut hors ASCII
    assert "%F0%9F%98%80" in cd

    cd2 = serveur._content_disposition('a\r\nX-Evil: 1";\\b.txt', "id")
    assert "\r" not in cd2 and "\n" not in cd2
    assert "X-Evil" in cd2.split("filename*=")[0] or "_" in cd2  # neutralisé
    assert '";\\' not in cd2.split("filename*=")[0].replace('filename="', "")


def test_mcp_appel_mutant_exige_confirmation_428():
    with TestClient(serveur.app) as client:
        r = client.post("/mcp/appel", json={
            "serveur": "demo", "outil": "create_page", "arguments": {}})
        assert r.status_code == 428, r.text
        data = r.json()
        assert data["confirmation_requise"] is True
        assert data["statut"] == "UNKNOWN"

        # un outil de lecture n'exige pas confirmation (serveur absent → 200 ERREUR)
        r2 = client.post("/mcp/appel", json={
            "serveur": "demo", "outil": "get_page", "arguments": {}})
        assert r2.status_code == 200
        assert r2.json()["statut"] == "ERREUR"
