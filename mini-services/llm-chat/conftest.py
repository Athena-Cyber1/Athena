"""Hygiène de suite (v1.2 / v1.3) :
- isolation de la base réelle : ATHENA_DB / ATHENA_CORPUS / ATHENA_DATA_DIR
  pointent vers un répertoire temporaire AVANT tout import d'athena ;
- sandbox Python subprocess désactivée par défaut dans les tests (opt-in) ;
- la fenêtre de dédup `voix._HISTORIQUE` est un état global de processus —
  reset automatique avant/après chaque test.
"""
import os
import shutil
import tempfile
from pathlib import Path

import pytest

# --- Isolation AVANT les imports athena (store lit l'env à l'import) --------
_TMP_DATA = Path(tempfile.mkdtemp(prefix="athena-tests-"))
os.environ["ATHENA_DATA_DIR"] = str(_TMP_DATA)
os.environ["ATHENA_DB"] = str(_TMP_DATA / "memoire.db")
os.environ["ATHENA_CORPUS"] = str(_TMP_DATA / "corpus.ndjson")
os.environ["ATHENA_ALLOW_PYTHON_SANDBOX"] = "0"

from athena.agent import voix  # noqa: E402


@pytest.fixture(autouse=True)
def _fenetre_dedup_vierge():
    voix.reinitialiser()
    yield
    voix.reinitialiser()


@pytest.fixture(scope="session", autouse=True)
def _nettoyer_donnees_temporaires():
    yield
    try:
        from athena.memory import store as memoire
        memoire.fermer_tout()
    except Exception:
        pass
    shutil.rmtree(_TMP_DATA, ignore_errors=True)
