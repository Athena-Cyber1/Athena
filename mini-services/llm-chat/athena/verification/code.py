"""Vérificateur code — simulateur AST Python + sandbox subprocess (opt-in).

Le LLM n'explique QUE ; la sortie du code est déterminée par :
  1. le simulateur AST (sous-ensemble Python, pas d'exécution arbitraire),
  2. un croisement avec python sandboxé (subprocess isolé, DÉSACTIVÉ par défaut,
     activable uniquement via ATHENA_ALLOW_PYTHON_SANDBOX=1).

Sécurité du sandbox (quand activé) :
- analyse AST préalable : imports et appels dangereux refusés (os, subprocess,
  socket, sys, pathlib, shutil, ctypes, importlib, open/exec/eval…) ;
- processus dans une nouvelle session (setsid) + rlimits (CPU, AS, FSIZE,
  NPROC) sur POSIX, répertoire de travail temporaire vide, env minimal ;
- wrapper avec audit hook Python : réseau, sous-processus, écriture hors du
  répertoire temporaire refusés ;
- sortie lue par morceaux bornés (pas de capture_output illimité) ;
- timeout → killpg de tout le groupe de processus (petits-enfants compris).

Par défaut (sandbox désactivée) : le simulateur AST reste actif (sûr), aucune
exécution subprocess n'a lieu et le résultat porte une note honnête.
"""
from __future__ import annotations

import ast
import copy
import os
import shutil
import signal
import subprocess
import sys
import tempfile
import threading
import time
from typing import Any

MAX_PAS = 100_000
MAX_PROFONDEUR = 64
MAX_SORTIE = 4000
MAX_SORTIE_SANDBOX_OCTETS = 64 * 1024
MAX_DUREE_SIMULATION = 3.0
MAX_EXPOSANT = 10_000
MAX_TAILLE = 100_000
MAX_CHIFFRES = 4_000  # borne anti-DoS des entiers convertis en chaîne

NOTE_SANDBOX_DESACTIVE = "sandbox Python désactivé (ATHENA_ALLOW_PYTHON_SANDBOX=1 pour activer)"

_IMPORTS_INTERDITS = {
    "os", "posix", "nt", "subprocess", "socket", "sys", "pathlib", "shutil",
    "ctypes", "importlib", "builtins", "io", "tempfile", "threading",
    "multiprocessing", "signal", "pty", "fcntl", "resource", "http", "urllib",
    "ftplib", "smtplib", "ssl", "select", "asyncio", "pickle", "marshal",
    "code", "codeop", "inspect", "gc", "dis", "platform", "webbrowser",
    "glob", "runpy", "site", "sysconfig", "telnetlib", "xmlrpc",
}
_FONCTIONS_INTERDITES = {
    "open", "exec", "eval", "compile", "__import__", "input", "breakpoint",
    "globals", "locals", "vars", "getattr", "setattr", "delattr",
    "memoryview", "help", "exit", "quit",
}


class ErreurSimulateur(Exception):
    def __init__(self, construct: str):
        super().__init__(construct)
        self.construct = construct


class _Env(dict):
    pass


class _Plage:
    """range virtualisé : jamais matérialisé avant le tick de boucle."""

    __slots__ = ("debut", "fin", "pas")

    def __init__(self, debut: int, fin: int, pas: int = 1):
        self.debut, self.fin, self.pas = int(debut), int(fin), int(pas)

    def __len__(self) -> int:
        return len(range(self.debut, self.fin, self.pas))

    def __iter__(self):
        return iter(range(self.debut, self.fin, self.pas))

    def __getitem__(self, idx):
        return range(self.debut, self.fin, self.pas)[idx]

    def __repr__(self) -> str:
        return f"range({self.debut}, {self.fin}, {self.pas})"


class _Simulateur:
    """Interpréteur déterministe d'un sous-ensemble de Python."""

    def __init__(self, code: str):
        self.arbre = ast.parse(code)
        self.env: _Env = _Env()
        self.sortie: list[str] = []
        self.pas = 0
        self.echeance = time.monotonic() + MAX_DUREE_SIMULATION

    # ------------------------------------------------------------- utilitaires
    def _tick(self):
        self.pas += 1
        if self.pas > MAX_PAS:
            raise ErreurSimulateur("limite de pas dépassée (boucle infinie ?)")
        if self.pas % 512 == 0 and time.monotonic() > self.echeance:
            raise ErreurSimulateur("timeout du simulateur (limite globale)")

    def _borne_int(self, v):
        if isinstance(v, int) and not isinstance(v, bool):
            try:
                if v.bit_length() > MAX_CHIFFRES * 4:
                    raise ErreurSimulateur("entier trop grand")
            except OverflowError:
                raise ErreurSimulateur("entier trop grand")
        return v

    def _borne_taille(self, v):
        if isinstance(v, (str, list, tuple, dict)) and len(v) > MAX_TAILLE:
            raise ErreurSimulateur("taille maximale dépassée")
        return v

    def _materialiser(self, v, limite: int = MAX_TAILLE):
        if isinstance(v, _Plage):
            if len(v) > limite:
                raise ErreurSimulateur("itérable trop grand")
            return list(v)
        if isinstance(v, (str, list, tuple, dict)):
            if len(v) > limite:
                raise ErreurSimulateur("itérable trop grand")
            return list(v)
        raise ErreurSimulateur("itérable non supporté")

    def _fmt(self, v) -> str:
        if isinstance(v, str):
            return v
        if isinstance(v, float) and v.is_integer():
            return str(int(v))
        if isinstance(v, bool):
            return "True" if v else "False"
        if isinstance(v, list):
            return "[" + ", ".join(self._fmt(x) for x in v) + "]"
        if isinstance(v, _Plage):
            return repr(v)
        return str(v)

    # ---------------------------------------------------------------- exec
    def executer(self) -> list[str]:
        self._bloc(self.arbre.body, global_env=True)
        return list(self.sortie)

    def _bloc(self, corps, global_env=False):
        for noeud in corps:
            self._tick()
            if isinstance(noeud, ast.Assign):
                val = self._eval(noeud.value)
                for cible in noeud.targets:
                    self._affecter(cible, val)
            elif isinstance(noeud, ast.AugAssign):
                val = self._eval(noeud.value)
                actuel = self._lire(noeud.target)
                self._affecter(noeud.target, self._binop(actuel, noeud.op, val))
            elif isinstance(noeud, ast.AnnAssign) and noeud.value is not None:
                self._affecter(noeud.target, self._eval(noeud.value))
            elif isinstance(noeud, ast.Expr):
                self._eval(noeud.value)
            elif isinstance(noeud, ast.If):
                if self._eval(noeud.test):
                    self._bloc(noeud.body)
                else:
                    self._bloc(noeud.orelse)
            elif isinstance(noeud, ast.For):
                iterable = self._iterable(noeud.iter)
                for item in iterable:
                    self._tick()
                    self._affecter(noeud.target, item)
                    try:
                        self._bloc(noeud.body)
                    except _Break:
                        break
                    except _Continue:
                        continue
                else:
                    self._bloc(noeud.orelse)
            elif isinstance(noeud, ast.While):
                garde = 0
                while self._eval(noeud.test):
                    self._tick()
                    garde += 1
                    if garde > MAX_PAS:
                        raise ErreurSimulateur("while infini")
                    try:
                        self._bloc(noeud.body)
                    except _Break:
                        break
                    except _Continue:
                        continue
            elif isinstance(noeud, ast.Break):
                raise _Break()
            elif isinstance(noeud, ast.Continue):
                raise _Continue()
            elif isinstance(noeud, ast.Pass):
                pass
            else:
                raise ErreurSimulateur(type(noeud).__name__)

    def _affecter(self, cible, val):
        if isinstance(cible, ast.Name):
            self.env[cible.id] = val
        elif isinstance(cible, ast.Subscript):
            base = self.env[cible.value.id]
            base[self._eval(cible.slice)] = val
        elif isinstance(cible, ast.Tuple):
            for c, v in zip(cible.elts, val):
                self._affecter(c, v)
        else:
            raise ErreurSimulateur(f"affectation {type(cible).__name__}")

    def _lire(self, cible):
        if isinstance(cible, ast.Name):
            if cible.id not in self.env:
                raise NameError(cible.id)
            return self.env[cible.id]
        if isinstance(cible, ast.Subscript):
            base = self.env[cible.value.id]
            return base[self._eval(cible.slice)]
        raise ErreurSimulateur(f"lecture {type(cible).__name__}")

    def _iterable(self, noeud):
        v = self._eval(noeud)
        if isinstance(v, _Plage):
            return v
        if isinstance(v, (list, str)):
            return v
        raise ErreurSimulateur("itérable non supporté")

    # ---------------------------------------------------------------- eval
    def _eval(self, noeud, profondeur=0):
        if profondeur > MAX_PROFONDEUR:
            raise ErreurSimulateur("profondeur d'expression")
        self._tick()
        if isinstance(noeud, ast.Constant):
            return noeud.value
        if isinstance(noeud, ast.Name):
            return self._lire(noeud)
        if isinstance(noeud, ast.BinOp):
            return self._binop(self._eval(noeud.left, profondeur + 1), noeud.op, self._eval(noeud.right, profondeur + 1))
        if isinstance(noeud, ast.UnaryOp):
            v = self._eval(noeud.operand, profondeur + 1)
            if isinstance(noeud.op, ast.USub):
                return -v
            if isinstance(noeud.op, ast.UAdd):
                return +v
            if isinstance(noeud.op, ast.Not):
                return not v
            raise ErreurSimulateur("unary op")
        if isinstance(noeud, ast.BoolOp):
            vals = [self._eval(v, profondeur + 1) for v in noeud.values]
            if isinstance(noeud.op, ast.And):
                return all(vals)
            return any(vals)
        if isinstance(noeud, ast.Compare):
            gauche = self._eval(noeud.left, profondeur + 1)
            for op, comp in zip(noeud.ops, noeud.comparators):
                droite = self._eval(comp, profondeur + 1)
                if not self._compare(op, gauche, droite):
                    return False
                gauche = droite
            return True
        if isinstance(noeud, ast.List):
            if len(noeud.elts) > MAX_TAILLE:
                raise ErreurSimulateur("liste trop grande")
            return [self._eval(e, profondeur + 1) for e in noeud.elts]
        if isinstance(noeud, ast.Tuple):
            return tuple(self._eval(e, profondeur + 1) for e in noeud.elts)
        if isinstance(noeud, ast.Subscript):
            base = self._eval(noeud.value, profondeur + 1)
            idx = self._eval(noeud.slice, profondeur + 1)
            return base[idx]
        if isinstance(noeud, ast.Slice):
            lo = self._eval(noeud.lower) if noeud.lower else None
            hi = self._eval(noeud.upper) if noeud.upper else None
            return slice(lo, hi)
        if isinstance(noeud, ast.JoinedStr):  # f-string
            morceaux = []
            for v in noeud.values:
                if isinstance(v, ast.Constant):
                    morceaux.append(str(v.value))
                elif isinstance(v, ast.FormattedValue):
                    morceaux.append(self._fmt(self._eval(v.value, profondeur + 1)))
            resultat = "".join(morceaux)
            self._borne_taille(resultat)
            return resultat
        if isinstance(noeud, ast.Call):
            return self._appel(noeud, profondeur)
        if isinstance(noeud, ast.Attribute):
            base = self._eval(noeud.value, profondeur + 1)
            return _MethodeObjet(base, noeud.attr)
        raise ErreurSimulateur(type(noeud).__name__)

    def _compare(self, op, a, b):
        if isinstance(op, ast.Eq):
            return a == b
        if isinstance(op, ast.NotEq):
            return a != b
        if isinstance(op, ast.Lt):
            return a < b
        if isinstance(op, ast.LtE):
            return a <= b
        if isinstance(op, ast.Gt):
            return a > b
        if isinstance(op, ast.GtE):
            return a >= b
        if isinstance(op, ast.In):
            return a in b
        if isinstance(op, ast.NotIn):
            return a not in b
        raise ErreurSimulateur("comparaison")

    def _binop(self, a, op, b):
        if isinstance(op, ast.Add):
            if isinstance(a, str) and isinstance(b, str) and len(a) + len(b) > MAX_TAILLE:
                raise ErreurSimulateur("chaîne trop grande")
            if isinstance(a, (list, tuple)) and isinstance(b, (list, tuple)) and len(a) + len(b) > MAX_TAILLE:
                raise ErreurSimulateur("liste trop grande")
            res = a + b
        elif isinstance(op, ast.Sub):
            res = a - b
        elif isinstance(op, ast.Mult):
            if isinstance(a, (str, list, tuple)) and isinstance(b, int):
                if len(a) * max(b, 0) > MAX_TAILLE:
                    raise ErreurSimulateur("taille maximale dépassée")
            elif isinstance(b, (str, list, tuple)) and isinstance(a, int):
                if len(b) * max(a, 0) > MAX_TAILLE:
                    raise ErreurSimulateur("taille maximale dépassée")
            res = a * b
        elif isinstance(op, ast.Div):
            res = a / b
        elif isinstance(op, ast.FloorDiv):
            res = a // b
        elif isinstance(op, ast.Mod):
            res = a % b
        elif isinstance(op, ast.Pow):
            if isinstance(b, int) and isinstance(a, int):
                if abs(b) > MAX_EXPOSANT:
                    raise ErreurSimulateur("exposant trop grand")
                if abs(a) > 1 and b > 0:
                    bits = abs(a).bit_length() * b
                    if bits > MAX_CHIFFRES * 4:
                        raise ErreurSimulateur("résultat trop grand")
            res = a ** b
        else:
            raise ErreurSimulateur("opérateur binaire")
        self._borne_int(res)
        self._borne_taille(res)
        return res

    def _appel(self, noeud: ast.Call, profondeur: int):
        args = [self._eval(a, profondeur + 1) for a in noeud.args]
        kwargs = {k.arg: self._eval(k.value) for k in noeud.keywords}
        if isinstance(noeud.func, ast.Name):
            nom = noeud.func.id
            if nom == "print":
                sep = kwargs.get("sep", " ")
                fin = kwargs.get("end", "\n")
                self.sortie.append(sep.join(self._fmt(a) for a in args) + fin)
                return None
            if nom == "range":
                if len(args) == 1:
                    debut, fin, pas = 0, args[0], 1
                elif len(args) == 2:
                    debut, fin, pas = args[0], args[1], 1
                else:
                    debut, fin, pas = args[0], args[1], args[2]
                if pas == 0:
                    raise ValueError("range: pas nul")
                return _Plage(int(debut), int(fin), int(pas))
            if nom == "len":
                return len(args[0])
            if nom == "int":
                return int(float(args[0])) if args else 0
            if nom == "float":
                return float(args[0]) if args else 0.0
            if nom == "str":
                return self._fmt(args[0]) if args else ""
            if nom == "sum":
                return sum(self._materialiser(args[0], MAX_TAILLE))
            if nom == "min":
                if len(args) == 1:
                    args = [self._materialiser(args[0], MAX_TAILLE)]
                return min(*args)
            if nom == "max":
                if len(args) == 1:
                    args = [self._materialiser(args[0], MAX_TAILLE)]
                return max(*args)
            if nom == "abs":
                return abs(args[0])
            if nom == "sorted":
                return sorted(self._materialiser(args[0], MAX_TAILLE),
                              reverse=kwargs.get("reverse", False))
            if nom == "reversed":
                return list(reversed(self._materialiser(args[0], MAX_TAILLE)))
            if nom == "enumerate":
                return list(enumerate(self._materialiser(args[0], MAX_TAILLE),
                                      start=kwargs.get("start", 0)))
            if nom == "list":
                return list(args[0]) if args else []
            if nom == "bool":
                return bool(args[0]) if args else False
            if nom == "round":
                return round(args[0], args[1] if len(args) > 1 else None)
            if nom == "divmod":
                return divmod(args[0], args[1])
            raise ErreurSimulateur(f"fonction {nom}")
        if isinstance(noeud.func, ast.Attribute):
            base_obj = noeud.func.value
            if isinstance(base_obj, ast.Name) and base_obj.id in self.env:
                conteneur = self.env[base_obj.id]
                methode = noeud.func.attr
                if isinstance(conteneur, list):
                    if methode == "append":
                        self._verifier_ajout(conteneur, 1)
                        conteneur.append(args[0]); return None
                    if methode == "extend":
                        ajout = self._materialiser(args[0], MAX_TAILLE)
                        self._verifier_ajout(conteneur, len(ajout))
                        conteneur.extend(ajout); return None
                    if methode == "pop":
                        return conteneur.pop(*args) if args else conteneur.pop()
                    if methode == "insert":
                        self._verifier_ajout(conteneur, 1)
                        conteneur.insert(args[0], args[1]); return None
                    if methode == "sort":
                        conteneur.sort(reverse=kwargs.get("reverse", False)); return None
                if isinstance(conteneur, str):
                    if methode == "upper":
                        return conteneur.upper()
                    if methode == "lower":
                        return conteneur.lower()
                    if methode == "strip":
                        return conteneur.strip(*args)
                    if methode == "split":
                        return conteneur.split(*args)
                    if methode == "join":
                        res = conteneur.join(self._materialiser(args[0], MAX_TAILLE))
                        self._borne_taille(res)
                        return res
                    if methode == "replace":
                        return conteneur.replace(args[0], args[1])
                    if methode == "startswith":
                        return conteneur.startswith(args[0])
                    if methode == "endswith":
                        return conteneur.endswith(args[0])
                if isinstance(conteneur, dict):
                    if methode == "get":
                        return conteneur.get(args[0], args[1] if len(args) > 1 else None)
                    if methode == "keys":
                        return list(conteneur.keys())
                    if methode == "values":
                        return list(conteneur.values())
                    if methode == "items":
                        return list(conteneur.items())
            raise ErreurSimulateur(f"méthode .{noeud.func.attr}")
        raise ErreurSimulateur("appel")

    def _verifier_ajout(self, conteneur: list, n: int):
        if len(conteneur) + n > MAX_TAILLE:
            raise ErreurSimulateur("liste trop grande")


class _Break(Exception):
    pass


class _Continue(Exception):
    pass


class _MethodeObjet:
    def __init__(self, base, nom):
        self.base, self.nom = base, nom


# ------------------------------------------------------------------- extraction
def extraire_code(question: str) -> str | None:
    """Extrait le code Python : blocs ``` sinon heuristique sur les lignes."""
    import re

    blocs = re.findall(r"```(?:python|py)?\s*\n(.*?)```", question, re.DOTALL | re.IGNORECASE)
    if blocs:
        return blocs[0].strip()

    lignes = [l for l in question.splitlines()]
    candidates = [l for l in lignes if re.search(r"\b(print\s*\(|=\s*|for\s+\w+\s+in\s+|while\s+|if\s+|def\s+)", l)]
    candidates = [l.strip() for l in candidates
                  if not re.match(r"^(que|quel|qu'|combien|que va|le code|ce code)", l.lower())]
    if not candidates:
        return None
    brut = "\n".join(candidates).strip()
    # retire un préfixe de consigne : « Exécute ce code Python : », « Ce script : »…
    brut = re.sub(r"^[^\n:]{0,80}code[^\n:]{0,40}:\s*", "", brut, flags=re.IGNORECASE)
    brut = re.sub(r"^[«\"']", "", brut)
    # variantes : code tel quel, ou points-virgules → sauts de ligne (sans espaces résiduels)
    # (« compteur=0; for i in range(3): x » est invalide à plat, valide en multi-lignes)
    variante_pv = re.sub(r"\s*;\s*", "\n", brut)
    for variante in (brut, variante_pv):
        if not variante.strip():
            continue
        try:
            ast.parse(variante)
            return variante
        except SyntaxError:
            continue
    return None


# ----------------------------------------------------------------------- API
def simuler(code: str) -> dict[str, Any]:
    """Simulation AST déterministe — retourne la sortie stdout collectée."""
    try:
        sim = _Simulateur(code)
        sortie = sim.executer()
        return {
            "statut": "VERIFIED", "sortie": "".join(sortie).strip(),
            "lignes_sortie": [s.rstrip("\n") for s in sortie],
            "variables": {k: sim._fmt(v) for k, v in sim.env.items()},
            "pas": sim.pas, "methode": "simulateur_ast",
        }
    except SyntaxError as e:
        return {"statut": "ERREUR", "raison": f"syntaxe invalide : {e.msg}", "methode": "simulateur_ast"}
    except ErreurSimulateur as e:
        return {"statut": "NON_SUPPORTÉ", "raison": f"construct non simulé : {e.construct}", "methode": "simulateur_ast"}
    except (OverflowError, MemoryError):
        return {"statut": "NON_SUPPORTÉ", "raison": "construct non simulé : limite numérique dépassée",
                "methode": "simulateur_ast"}
    except Exception as e:
        return {"statut": "ERREUR", "raison": f"{type(e).__name__}: {e}", "methode": "simulateur_ast"}


# ------------------------------------------------------------------ sandbox
def sandbox_active() -> bool:
    """Le sandbox subprocess n'est actif que sur opt-in explicite."""
    return os.environ.get("ATHENA_ALLOW_PYTHON_SANDBOX", "0").strip() == "1"


def _analyser_code(code: str) -> str | None:
    """Analyse AST statique : retourne la raison du refus, ou None si autorisé."""
    try:
        arbre = ast.parse(code)
    except SyntaxError:
        return None  # laissé au sandbox : erreur de syntaxe signalée proprement
    for noeud in ast.walk(arbre):
        if isinstance(noeud, ast.Import):
            for alias in noeud.names:
                racine = (alias.name or "").split(".")[0]
                if racine in _IMPORTS_INTERDITS:
                    return f"import interdit : {alias.name}"
        elif isinstance(noeud, ast.ImportFrom):
            racine = (noeud.module or "").split(".")[0]
            if racine in _IMPORTS_INTERDITS:
                return f"import interdit : {noeud.module}"
        elif isinstance(noeud, ast.Call):
            f = noeud.func
            if isinstance(f, ast.Name) and f.id in _FONCTIONS_INTERDITES:
                return f"appel interdit : {f.id}"
            if isinstance(f, ast.Attribute) and f.attr in _FONCTIONS_INTERDITES:
                return f"appel interdit : .{f.attr}"
        elif isinstance(noeud, ast.Name) and isinstance(noeud.ctx, ast.Load):
            if noeud.id.startswith("__") or noeud.id in _FONCTIONS_INTERDITES:
                return f"référence interdite : {noeud.id}"
        elif isinstance(noeud, ast.Attribute) and (noeud.attr or "").startswith("__"):
            return f"attribut interdit : .{noeud.attr}"
    return None


_WRAPPER_SANDBOX = r'''
import os as _os
import sys as _sys

_ALLOWED = _os.path.realpath(_os.getcwd())

def _hook(event, args):
    if event.startswith("socket.") or event in ("socket.gethostbyname", "socket.getaddrinfo"):
        raise PermissionError("r\u00e9seau interdit dans le sandbox")
    if event in ("os.system", "os.exec", "os.spawn", "os.posix_spawn", "os.fork",
                 "subprocess.Popen", "os.putenv", "os.unsetenv", "os.chdir",
                 "os.remove", "os.rename", "os.rmdir", "os.mkdir", "os.chmod",
                 "os.chown", "shutil.copyfile", "shutil.move", "ctypes.dlopen",
                 "ctypes.dlsym"):
        raise PermissionError("op\u00e9ration interdite : " + event)
    if event == "open":
        chemin = args[0]
        mode = args[1] if len(args) > 1 and isinstance(args[1], str) else "r"
        try:
            p = _os.path.realpath(_os.fspath(chemin))
        except Exception:
            raise PermissionError("chemin interdit")
        lecture = "w" not in mode and "a" not in mode and "+" not in mode and "x" not in mode
        if not lecture:
            if not (p == _ALLOWED or p.startswith(_ALLOWED + _os.sep)):
                raise PermissionError("\u00e9criture hors r\u00e9pertoire temporaire interdite")

_sys.addaudithook(_hook)
_code = _sys.argv[1]
exec(compile(_code, "<sandbox>", "exec"), {"__name__": "__main__"})
'''


def _preexec_limites():
    """Applique les rlimits dans l'enfant (POSIX uniquement)."""
    try:
        import resource
        limits = [
            (resource.RLIMIT_CPU, (5, 6)),
            (resource.RLIMIT_AS, (256 * 1024 * 1024, 256 * 1024 * 1024)),
            (resource.RLIMIT_FSIZE, (1024 * 1024, 1024 * 1024)),
        ]
        if hasattr(resource, "RLIMIT_NPROC"):
            limits.append((resource.RLIMIT_NPROC, (16, 16)))
        for res, val in limits:
            try:
                resource.setrlimit(res, val)
            except Exception:
                pass
    except Exception:
        pass


def _lire_borne(flux, limite: int, boite: list, idx: int):
    """Lit un pipe par morceaux, au plus `limite` octets conservés ; draine le reste."""
    total = 0
    try:
        while True:
            bloc = flux.read(4096)
            if not bloc:
                break
            if total < limite:
                reste = limite - total
                garde = bloc[:reste]
                boite[idx].append(garde)
                total += len(garde)
    except Exception:
        pass
    finally:
        try:
            flux.close()
        except Exception:
            pass


def _tuer_groupe(proc: subprocess.Popen) -> None:
    """Tue le processus ET ses descendants (killpg POSIX, taskkill /T Windows)."""
    try:
        if os.name != "nt":
            os.killpg(os.getpgid(proc.pid), signal.SIGKILL)
        else:
            try:
                proc.kill()
            except Exception:
                pass
            try:
                subprocess.run(["taskkill", "/F", "/T", "/PID", str(proc.pid)],
                               stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                               timeout=5)
            except Exception:
                pass
    except Exception:
        try:
            proc.kill()
        except Exception:
            pass


def sandbox(code: str, timeout: float = 5.0) -> dict[str, Any]:
    """Exécution Python réelle isolée — DÉSACTIVÉE par défaut (opt-in env)."""
    if not sandbox_active():
        return {"statut": "UNKNOWN", "raison": NOTE_SANDBOX_DESACTIVE,
                "methode": "sandbox_python", "sandbox": "desactive"}
    refus = _analyser_code(code)
    if refus:
        return {"statut": "ERREUR", "raison": f"code refusé par l'analyse statique : {refus}",
                "methode": "sandbox_python", "refus": True}
    dossier = tempfile.mkdtemp(prefix="athena-sbx-")
    proc: subprocess.Popen | None = None
    try:
        env = {"PATH": os.environ.get("PATH", ""), "PYTHONIOENCODING": "utf-8",
               "PYTHONDONTWRITEBYTECODE": "1", "LANG": "C.UTF-8", "LC_ALL": "C.UTF-8"}
        for cle in ("SYSTEMROOT", "WINDIR", "COMSPEC", "TEMP", "TMP"):
            if cle in os.environ:
                env[cle] = os.environ[cle]
        kwargs: dict[str, Any] = dict(
            stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
            cwd=dossier, env=env, close_fds=True)
        if os.name == "nt":
            kwargs["creationflags"] = getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0)
        else:
            kwargs["start_new_session"] = True
            kwargs["preexec_fn"] = _preexec_limites
        proc = subprocess.Popen(
            [sys.executable, "-I", "-c", _WRAPPER_SANDBOX, code], **kwargs)
        boite: list[list[bytes]] = [[], []]
        fils = [
            threading.Thread(target=_lire_borne, args=(proc.stdout, MAX_SORTIE_SANDBOX_OCTETS, boite, 0), daemon=True),
            threading.Thread(target=_lire_borne, args=(proc.stderr, MAX_SORTIE_SANDBOX_OCTETS, boite, 1), daemon=True),
        ]
        for f in fils:
            f.start()
        try:
            proc.wait(timeout=timeout)
        except subprocess.TimeoutExpired:
            _tuer_groupe(proc)
            try:
                proc.wait(timeout=2)
            except Exception:
                pass
            return {"statut": "ERREUR", "raison": "timeout sandbox", "methode": "sandbox_python"}
        for f in fils:
            f.join(timeout=2)
        stdout = b"".join(boite[0]).decode("utf-8", "replace")
        stderr = b"".join(boite[1]).decode("utf-8", "replace")
        if proc.returncode == 0:
            return {"statut": "VERIFIED", "sortie": stdout.strip()[:MAX_SORTIE],
                    "methode": "sandbox_python", "tronque": len(stdout) > MAX_SORTIE}
        return {"statut": "ERREUR", "raison": stderr.strip()[-500:], "methode": "sandbox_python"}
    except Exception as e:
        return {"statut": "ERREUR", "raison": str(e), "methode": "sandbox_python"}
    finally:
        if proc is not None and proc.poll() is None:
            _tuer_groupe(proc)
        shutil.rmtree(dossier, ignore_errors=True)


# Cache de résolution : évite de ré-exécuter 2-3× la même question CODE dans
# un même tour (simulateur + critic + replanification).
_CACHE_RESOLUTION: dict[tuple[str, bool], dict[str, Any]] = {}
_CACHE_VERROU = threading.Lock()
_CACHE_MAX = 32


def resoudre_code(question: str) -> dict[str, Any]:
    """Outil principal : « Que va afficher ce code ? » → sortie réelle vérifiée."""
    cle = (question, sandbox_active())
    with _CACHE_VERROU:
        if cle in _CACHE_RESOLUTION:
            return copy.deepcopy(_CACHE_RESOLUTION[cle])

    code = extraire_code(question)
    if not code:
        resultat: dict[str, Any] = {"statut": "UNKNOWN",
                                    "raison": "aucun code Python extractible de la question"}
    else:
        sim = simuler(code)
        if not sandbox_active():
            if sim["statut"] == "VERIFIED":
                resultat = dict(sim)
                resultat["croisement"] = NOTE_SANDBOX_DESACTIVE
                resultat["note"] = NOTE_SANDBOX_DESACTIVE
                resultat["sandbox"] = "desactive"
            elif sim["statut"] == "NON_SUPPORTÉ":
                resultat = {"statut": "UNKNOWN", "raison": sim.get("raison", ""),
                            "methode": "simulateur_ast", "note": NOTE_SANDBOX_DESACTIVE,
                            "sandbox": "desactive"}
            else:
                resultat = dict(sim)
                resultat["note"] = NOTE_SANDBOX_DESACTIVE
                resultat["sandbox"] = "desactive"
        else:
            sbx = sandbox(code)
            if sim["statut"] == "VERIFIED":
                resultat = dict(sim)
                if sbx["statut"] == "VERIFIED":
                    if sbx["sortie"] == sim["sortie"]:
                        resultat["croisement"] = "ast == sandbox (reproductible)"
                    else:
                        resultat["statut"] = "CONTRADICTED"
                        resultat["contradiction"] = True
                        resultat["resume"] = f"AST={sim['sortie']!r} ≠ sandbox={sbx['sortie']!r}"
                        resultat["sortie"] = sbx["sortie"]  # le sandbox fait foi
                        resultat["croisement"] = "désaccord → sandbox fait foi"
                elif sbx["statut"] == "ERREUR" and "timeout" not in str(sbx.get("raison", "")):
                    resultat["croisement"] = f"sandbox en erreur : {sbx.get('raison', '')[:120]}"
            elif sim["statut"] == "NON_SUPPORTÉ" and sbx["statut"] == "VERIFIED":
                resultat = {
                    "statut": "VERIFIED", "sortie": sbx["sortie"], "methode": "sandbox_python",
                    "croisement": f"AST non supporté ({sim.get('raison')}) → sandbox seul",
                }
            elif sim["statut"] == "ERREUR" and "syntaxe" in str(sim.get("raison", "")):
                resultat = sim
            else:
                resultat = sbx if sbx["statut"] == "VERIFIED" else sim

    with _CACHE_VERROU:
        if len(_CACHE_RESOLUTION) >= _CACHE_MAX:
            _CACHE_RESOLUTION.clear()
        _CACHE_RESOLUTION[cle] = copy.deepcopy(resultat)
    return resultat
