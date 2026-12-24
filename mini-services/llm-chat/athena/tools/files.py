"""Ingestion de fichiers : détection de type → extraction → chunks → index symboles.

Formats traités : texte/code/markdown/json/csv (natif), zip/tar (listing + entrées texte),
pdf (pypdf si dispo), docx (python-docx si dispo), xlsx (openpyxl si dispo), images (métadonnées).
Symboles : Python via ast, JS/Java/C par regex définitions (première classe pour le RAG).

Sécurité ingestion (v1.3) :
- archives ZIP/TAR lues par MORCEAUX BORNÉS (`open` + `read(limite)`), jamais
  `zf.read(n)` complet avant slice ; plafond cumulé de taille décompressée,
  nombre d'entrées borné, ratio de compression suspect ignoré (anti-bombe) ;
- sniff texte sur un échantillon (pas de décodage UTF-8 de tout le fichier) ;
- tar magic lu à l'offset 257 (`ustar`) ;
- parseurs PDF/DOCX/XLSX sous try/except Exception avec note honnête et
  enregistrement d'échec (statut failed) ;
- troncature des chunks SIGNALÉE par le drapeau `tronque` (jamais silencieuse).
"""
from __future__ import annotations

import ast as pyast
import codecs
import hashlib
import io
import json
import re
import tarfile
import uuid
import zipfile
from pathlib import Path
from typing import Any

from ..memory import store as memoire

MAX_OCTETS = 50 * 1024 * 1024
CHUNK = 900
CHEVAUCHEMENT = 120
MAX_CHUNKS = 1000

# Bornes anti-bombe pour les archives (ZIP/TAR)
MAX_ENTREES_ARCHIVE = 2000
MAX_ENTREES_TRAITEES = 40
MAX_DECOMPRESSE = 50 * 1024 * 1024      # cumul décompressé max (50 Mo)
MAX_OCTETS_MEMBRE = 25_000
MAX_RATIO_COMPRESSION = 100

# v10.6 (F14) : les exécutables ne sont PAS des documents — rejet explicite.
EXTENSIONS_EXECUTABLES = {
    ".exe", ".dll", ".msi", ".sys", ".bin", ".so", ".dmg", ".app",
    ".dylib", ".com", ".scr", ".cpl", ".ocx", ".efi", ".ko", ".o", ".a",
}

_EXT_TEXTE_ARCHIVE = (".py", ".js", ".ts", ".java", ".c", ".h", ".md", ".txt", ".json", ".csv")


def _est_texte_utf8(octets: bytes) -> bool:
    """Sniff texte sur un échantillon borné (jamais décoder tout le fichier)."""
    echantillon = octets[:4096]
    if b"\x00" in echantillon:
        return False
    try:
        decodeur = codecs.getincrementaldecoder("utf-8")()
        decodeur.decode(echantillon, final=False)
        return True
    except UnicodeDecodeError:
        return False


def detecter_type(nom: str, octets: bytes) -> dict[str, str]:
    mime = "application/octet-stream"
    if octets.startswith(b"%PDF"):
        mime = "application/pdf"
    elif octets.startswith(b"PK\x03\x04"):
        mime = "application/zip"
    elif octets.startswith(b"\x1f\x8b"):
        mime = "application/gzip"
    elif len(octets) > 262 and octets[257:262] == b"ustar":
        mime = "application/x-tar"
    elif octets.startswith((b"\x89PNG", b"\xff\xd8\xff")):
        mime = "image/" + ("png" if octets.startswith(b"\x89PNG") else "jpeg")
    elif octets.startswith(b"\x7fELF"):
        mime = "application/x-elf"
    elif octets.startswith(b"MZ"):
        mime = "application/x-pe"
    else:
        if _est_texte_utf8(octets):
            mime = "text/plain"
    ext = Path(nom).suffix.lower()
    if mime == "application/octet-stream" and nom.lower().endswith((".tar.gz", ".tgz", ".tar")):
        mime = "application/x-tar"
    langue = {"py": "python", "js": "javascript", "ts": "typescript", "java": "java", "c": "c",
              "cpp": "cpp", "h": "c", "md": "markdown", "json": "json", "csv": "csv",
              "txt": "texte", "html": "html"}.get(ext.lstrip("."), "")
    return {"mime": mime, "langue": langue, "ext": ext}


def _ratio_suspect(taille_decompressee: int, taille_compressee: int) -> bool:
    if taille_decompressee <= 0:
        return False
    if taille_compressee <= 0:
        return taille_decompressee > MAX_RATIO_COMPRESSION * 1024
    return taille_decompressee / taille_compressee > MAX_RATIO_COMPRESSION


def _extraire_zip(octets: bytes) -> dict[str, Any]:
    notes: list[str] = []
    morceaux_texte: list[str] = []
    try:
        with zipfile.ZipFile(io.BytesIO(octets)) as zf:
            infos = zf.infolist()
            noms = [i.filename for i in infos]
            notes.append(f"ZIP {len(noms)} entrées : {', '.join(noms[:15])}")
            if len(infos) > MAX_ENTREES_ARCHIVE:
                notes.append(f"archive bornée aux {MAX_ENTREES_ARCHIVE} premières entrées")
            cumul = 0
            traites = 0
            for info in infos[:MAX_ENTREES_ARCHIVE]:
                if traites >= MAX_ENTREES_TRAITEES:
                    break
                nom = info.filename
                if not nom.endswith(_EXT_TEXTE_ARCHIVE):
                    continue
                if _ratio_suspect(info.file_size, info.compress_size):
                    notes.append(f"membre ignoré (ratio de compression suspect) : {nom}")
                    continue
                reste = MAX_DECOMPRESSE - cumul
                if reste <= 0:
                    notes.append("plafond cumulé de décompression atteint")
                    break
                limite = min(MAX_OCTETS_MEMBRE, reste)
                try:
                    # Lecture BORNÉE : zf.open + read(limite) ne décompresse
                    # jamais le membre au-delà de la limite demandée.
                    with zf.open(info) as flux:
                        brut = flux.read(limite)
                    cumul += len(brut)
                    contenu = brut.decode("utf-8", errors="replace")
                    morceaux_texte.append(f"### fichier {nom}\n{contenu[:20000]}")
                    traites += 1
                except Exception:
                    continue
        return {"texte": "\n".join(morceaux_texte), "notes": notes}
    except Exception as e:
        return {"texte": "", "notes": [f"ZIP illisible : {type(e).__name__}"]}


def _extraire_tar(octets: bytes) -> dict[str, Any]:
    notes: list[str] = []
    morceaux_texte: list[str] = []
    try:
        with tarfile.open(fileobj=io.BytesIO(octets), mode="r:*") as tf:
            membres: list[tarfile.TarInfo] = []
            for m in tf:
                if len(membres) >= MAX_ENTREES_ARCHIVE:
                    notes.append(f"archive bornée aux {MAX_ENTREES_ARCHIVE} premières entrées")
                    break
                membres.append(m)
            notes.append(f"TAR {len(membres)} entrées")
            cumul = 0
            traites = 0
            for m in membres:
                if traites >= MAX_ENTREES_TRAITEES:
                    break
                if not m.isfile():
                    continue
                if not m.name.endswith((".py", ".js", ".md", ".txt", ".json", ".c", ".h")):
                    continue
                if _ratio_suspect(m.size, len(octets)):
                    notes.append(f"membre ignoré (ratio de compression suspect) : {m.name}")
                    continue
                reste = MAX_DECOMPRESSE - cumul
                if reste <= 0:
                    notes.append("plafond cumulé de décompression atteint")
                    break
                limite = min(MAX_OCTETS_MEMBRE, reste)
                try:
                    f = tf.extractfile(m)
                    if f is None:
                        continue
                    with f:
                        brut = f.read(limite)
                    cumul += len(brut)
                    contenu = brut.decode("utf-8", errors="replace")
                    morceaux_texte.append(f"### fichier {m.name}\n{contenu[:20000]}")
                    traites += 1
                except Exception:
                    continue
        return {"texte": "\n".join(morceaux_texte), "notes": notes}
    except Exception as e:
        return {"texte": "", "notes": [f"TAR illisible : {type(e).__name__}"]}


def _extraire_texte(nom: str, octets: bytes, mime: str, ext: str) -> dict[str, Any]:
    if mime == "text/plain" or mime in ("application/json",):
        return {"texte": octets.decode("utf-8", errors="replace"), "notes": []}
    if mime == "application/pdf":
        try:
            from pypdf import PdfReader
            lecteur = PdfReader(io.BytesIO(octets))
            texte = "\n".join((p.extract_text() or "") for p in lecteur.pages)
            return {"texte": texte, "notes": [f"PDF {len(lecteur.pages)} pages"]}
        except ImportError:
            return {"texte": "", "notes": ["PDF : pypdf non installé, texte non extrait"]}
        except Exception as e:
            raison = f"PDF illisible ({type(e).__name__})"
            return {"texte": "", "notes": [raison], "echec": raison}
    if ext == ".docx":
        try:
            import docx
            d = docx.Document(io.BytesIO(octets))
            texte = "\n".join(p.text for p in d.paragraphs)
            return {"texte": texte, "notes": ["DOCX analysé"]}
        except ImportError:
            return {"texte": "", "notes": ["DOCX : python-docx non installé"]}
        except Exception as e:
            raison = f"DOCX illisible ({type(e).__name__})"
            return {"texte": "", "notes": [raison], "echec": raison}
    if ext in (".xlsx", ".xlsm"):
        try:
            import openpyxl
            wb = openpyxl.load_workbook(io.BytesIO(octets), read_only=True, data_only=True)
            lignes = []
            for feuille in wb.worksheets:
                lignes.append(f"## feuille {feuille.title}")
                for ligne in feuille.iter_rows(values_only=True):
                    if any(v is not None for v in ligne):
                        lignes.append(" | ".join("" if v is None else str(v) for v in ligne))
            return {"texte": "\n".join(lignes), "notes": [f"XLSX {len(wb.worksheets)} feuilles"]}
        except ImportError:
            return {"texte": "", "notes": ["XLSX : openpyxl non installé"]}
        except Exception as e:
            raison = f"XLSX illisible ({type(e).__name__})"
            return {"texte": "", "notes": [raison], "echec": raison}
    if ext == ".csv":
        return {"texte": octets.decode("utf-8", errors="replace"), "notes": ["CSV brut"]}
    if mime == "application/zip":
        return _extraire_zip(octets)
    if mime in ("application/gzip", "application/x-tar") or ext in (".tar", ".tar.gz", ".tgz"):
        return _extraire_tar(octets)
    if mime.startswith("image/"):
        return {"texte": "", "notes": [f"Image {mime} ({len(octets)} octets) — OCR non disponible dans cette build"]}
    return {"texte": "", "notes": ["type non extractible"]}


def _symboles(texte: str, langue: str) -> list[str]:
    syms: list[str] = []
    if langue == "python":
        try:
            arbre = pyast.parse(texte)
            for n in pyast.walk(arbre):
                if isinstance(n, (pyast.FunctionDef, pyast.AsyncFunctionDef, pyast.ClassDef)):
                    syms.append(n.name)
        except SyntaxError:
            pass
    else:
        for motif in (r"\bdef\s+(\w+)", r"\bfunction\s+(\w+)", r"\bclass\s+(\w+)",
                      r"\b(?:void|int|char|float|double|bool|public|private)\s+(\w+)\s*\("):
            syms.extend(re.findall(motif, texte))
    return list(dict.fromkeys(syms))[:400]


def _morceaux(texte: str, langue: str, max_chunks: int = MAX_CHUNKS) -> tuple[list[dict[str, Any]], bool]:
    morceaux: list[dict[str, Any]] = []
    if not texte:
        return morceaux, False
    tronque = False
    pas = CHUNK - CHEVAUCHEMENT
    for i, debut in enumerate(range(0, len(texte), pas)):
        if i >= max_chunks:
            tronque = True
            break
        bout = texte[debut: debut + CHUNK]
        morceaux.append({"idx": i, "texte": bout, "symboles": _symboles(bout, langue)})
    return morceaux, tronque


def ingester(nom: str, octets: bytes) -> dict[str, Any]:
    if len(octets) > MAX_OCTETS:
        return {"statut": "ERREUR", "raison": "fichier trop volumineux (> 50 Mo)"}
    dt = detecter_type(nom, octets)
    # v10.6 (F14) : exécutables (PE/ELF ou extension binaire connue) → REFUS.
    if dt["mime"] in ("application/x-pe", "application/x-elf") or dt["ext"] in EXTENSIONS_EXECUTABLES:
        return {
            "statut": "ERREUR",
            "raison": "binaire exécutable non pris en charge — seuls les documents texte, code, archives, PDF et bureautique sont indexés",
            "mime": dt["mime"],
        }
    ex = _extraire_texte(nom, octets, dt["mime"], dt["ext"])
    if ex.get("echec"):
        file_id = uuid.uuid4().hex[:12]
        raison = ex["echec"]
        memoire.enregistrer_echec_fichier(file_id, nom, dt["mime"], len(octets), raison)
        return {
            "statut": "ERREUR", "raison": raison, "mime": dt["mime"],
            "file_id": file_id, "nom": nom, "filename": nom,
            "notes": ex.get("notes", []), "status": "failed",
        }
    syms = _symboles(ex["texte"], dt["langue"])
    file_id = uuid.uuid4().hex[:12]
    rec = {
        "file_id": file_id, "nom": nom, "mime": dt["mime"], "sha256": hashlib.sha256(octets).hexdigest(),
        "langue": dt["langue"], "lignes": (ex["texte"].count("\n") + 1) if ex["texte"] else 0,
        "symboles": syms, "statut": "indexed", "taille": len(octets), "erreur": None,
    }
    morceaux, tronque = _morceaux(ex["texte"], dt["langue"])
    notes = list(ex["notes"])
    if tronque:
        notes.append(f"texte tronqué : seuls les {len(morceaux)} premiers chunks sont indexés")
    memoire.enregistrer_fichier(rec, morceaux)
    statut = "SUPPORTED" if (ex["texte"] or syms) else "UNKNOWN"
    raison = None
    if statut == "UNKNOWN":
        raison = (ex["notes"][0] if ex["notes"] else None) or "aucun texte extractible"
    return {
        "statut": statut,
        "raison": raison,
        "file_id": file_id, "nom": nom, "filename": nom, "mime": dt["mime"], "langue": dt["langue"],
        "lignes": rec["lignes"], "symboles": syms[:30], "chunks": len(morceaux),
        "status": "indexed", "kind": memoire._genre(dt["mime"]), "size_bytes": len(octets),
        "notes": notes, "tronque": tronque,
        "preuve": f"indexé en mémoire (sha256 {rec['sha256'][:12]}…)",
    }
