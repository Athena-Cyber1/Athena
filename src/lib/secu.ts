import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * Garde d'origine v3 (audit 2026-12) — same-origin strict.
 *
 * Objectif : bloquer les requêtes cross-site forgées (CSRF / déclenchement
 * depuis un site tiers) sur les routes API qui mutent de l'état ou consomment
 * du budget LLM, tout en laissant passer :
 *   - les clients sans navigateur (curl, healthchecks, tests) : ni Origin ni
 *     Sec-Fetch-Site, et hôte autorisé (localhost:3000 / 127.0.0.1:3000 ou
 *     hôte de la liste blanche ZAI_ORIGINES_SUP) ;
 *   - les fetchs same-origin du site (Origin === http(s)://<hôte autorisé>) ;
 *   - les origines explicitement listées via ZAI_ORIGINES_SUP (virgules).
 *
 * Refusés : `Sec-Fetch-Site: same-site` (tous les ports localhost sont
 * same-site), `Origin: null` (file://, iframe sandboxée), X-Forwarded-Host
 * brut (sauf TRUST_PROXY=1), hôte inconnu.
 */

const RAISON_REFUS = "origine non autorisée";
const HOTES_AUTORISES = new Set(["localhost:3000", "127.0.0.1:3000"]);

export interface ResultatOrigine {
  ok: boolean;
  raison?: string;
}

/** Normalise un en-tête (null-safe, minuscules, sans espaces parasites). */
function norme(valeur: string | null): string {
  return (valeur ?? "").trim().toLowerCase();
}

/** Liste blanche explicite d'origines supplémentaires (séparées par des virgules). */
function originesSupplementaires(): string[] {
  const sup = process.env.ZAI_ORIGINES_SUP;
  if (!sup) return [];
  return sup
    .split(",")
    .map((o) => o.trim())
    .filter(Boolean);
}

function hoteDe(origine: string): string {
  try {
    return new URL(origine).host.toLowerCase();
  } catch {
    return "";
  }
}

/**
 * Hôte effectif de la requête. X-Forwarded-Host n'est cru QUE si TRUST_PROXY=1
 * (sinon un client peut le forger pour valider sa propre origine).
 */
function hoteEffectif(req: Request): string {
  const host = norme(req.headers.get("host"));
  const xfh = norme(req.headers.get("x-forwarded-host"));
  if (process.env.TRUST_PROXY === "1" && xfh) return xfh.split(",")[0].trim();
  return host;
}

/** L'hôte est-il autorisé (hôtes locaux connus ou hôte d'une origine en liste blanche) ? */
function hoteAutorise(host: string): boolean {
  if (!host) return false;
  if (HOTES_AUTORISES.has(host)) return true;
  return originesSupplementaires().some((o) => hoteDe(o) === host);
}

export function garderOrigine(req: Request): ResultatOrigine {
  const originBrut = req.headers.get("origin");
  const origin = originBrut === null ? null : originBrut.trim();
  const sfs = norme(req.headers.get("sec-fetch-site"));
  const host = hoteEffectif(req);

  // Règle 1 — Origin: null → TOUJOURS refusé (file://, iframe sandboxée).
  if (origin === "null") {
    return { ok: false, raison: RAISON_REFUS };
  }

  // Règle 2 — Origin présente.
  if (origin) {
    // 2a) Liste blanche explicite via ZAI_ORIGINES_SUP.
    if (originesSupplementaires().includes(origin)) {
      return { ok: true };
    }
    // 2b) same-origin STRICT : Sec-Fetch-Site absent ou same-origin
    //     (same-site, cross-site et none sont refusés avec une Origin).
    if (sfs && sfs !== "same-origin") {
      return { ok: false, raison: RAISON_REFUS };
    }
    // 2c) L'hôte doit être autorisé et correspondre exactement à l'Origin.
    if (!host || !hoteAutorise(host)) {
      return { ok: false, raison: RAISON_REFUS };
    }
    if (origin === `https://${host}` || origin === `http://${host}`) {
      return { ok: true };
    }
    return { ok: false, raison: RAISON_REFUS };
  }

  // Règle 3 — Pas d'Origin mais Sec-Fetch-Site présent (navigation/fetch
  //      navigateur) : same-origin uniquement, jamais same-site.
  if (sfs) {
    if (sfs !== "same-origin" && sfs !== "none") {
      return { ok: false, raison: RAISON_REFUS };
    }
    if (host && !hoteAutorise(host)) {
      return { ok: false, raison: RAISON_REFUS };
    }
    return { ok: true };
  }

  // Règle 4 — Ni Origin ni Sec-Fetch-Site : client non navigateur (curl,
  //      tests). On vérifie quand même Host s'il est fourni.
  if (host && !hoteAutorise(host)) {
    return { ok: false, raison: RAISON_REFUS };
  }
  return { ok: true };
}

/** Réponse 403 JSON standardisée pour un refus d'origine. */
export function reponseRefus(raison: string): Response {
  return Response.json(
    { erreur: "Origine non autorisée", raison },
    { status: 403 }
  );
}

/**
 * v1.3.8 — lecture du corps HTTP avec compteur d'octets RÉEL (flux), pour ne
 * plus dépendre du seul Content-Length (contournable en chunked).
 * Renvoie les octets bruts (≤ maxOctets) ou une erreur 413/400.
 */
export async function lireCorpsLimite(
  req: Request,
  maxOctets: number
): Promise<{ ok: true; octets: Uint8Array } | { ok: false; statut: number; erreur: string }> {
  const declare = Number(req.headers.get("content-length") || 0);
  if (Number.isFinite(declare) && declare > maxOctets) {
    return { ok: false, statut: 413, erreur: `Corps trop volumineux (max ${maxOctets} octets).` };
  }
  if (!req.body) {
    return { ok: true, octets: new Uint8Array(0) };
  }
  const lecteur = req.body.getReader();
  const morceaux: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await lecteur.read();
      if (done) break;
      if (value && value.byteLength > 0) {
        total += value.byteLength;
        if (total > maxOctets) {
          try {
            await lecteur.cancel();
          } catch {
            /* flux déjà fermé */
          }
          return { ok: false, statut: 413, erreur: `Corps trop volumineux (max ${maxOctets} octets).` };
        }
        morceaux.push(value);
      }
    }
  } catch {
    return { ok: false, statut: 400, erreur: "Corps de requête illisible." };
  }
  const out = new Uint8Array(total);
  let pos = 0;
  for (const m of morceaux) {
    out.set(m, pos);
    pos += m.byteLength;
  }
  return { ok: true, octets: out };
}

/** Décode des octets UTF-8 puis parse le JSON (null si invalide). */
export function decoderJson(octets: Uint8Array): unknown {
  try {
    const texte = new TextDecoder().decode(octets);
    return JSON.parse(texte) as unknown;
  } catch {
    return null;
  }
}

/** Assainit un identifiant de fichier avant usage dans Content-Disposition. */
export function idPourEntete(id: string): string {
  const v = String(id || "").trim();
  if (/^[A-Za-z0-9_-]{1,80}$/.test(v)) return v;
  const nettoye = v.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 80);
  return nettoye || "fichier";
}

/** Lit le jeton de l'agent local (env ATHENA_AGENT_TOKEN, ~/.athena/agent-token ou fichier temp). */
function lireJetonAgentLocal(): string {
  const env = (process.env.ATHENA_AGENT_TOKEN || "").trim();
  if (env) return env;
  const candidats = [
    path.join(os.tmpdir(), "athena-local-agent-token.txt"),
    path.join(os.homedir(), ".athena", "agent-token"),
  ];
  for (const f of candidats) {
    try {
      if (fs.existsSync(f)) {
        const v = fs.readFileSync(f, "utf8").trim();
        if (v) return v;
      }
    } catch {}
  }
  return "";
}

/**
 * En-têtes de proxy vers le local-agent : transmet le jeton x-athena-token
 * fourni par le client (ou Authorization: Bearer), sinon lit automatiquement
 * ATHENA_AGENT_TOKEN ou le fichier temporaire de l'agent local.
 */
export function entetesAgent(req: Request): Record<string, string> {
  const h: Record<string, string> = { "Content-Type": "application/json" };
  const x = (req.headers.get("x-athena-token") ?? "").trim();
  const auth = (req.headers.get("authorization") ?? "").trim();
  if (x) h["x-athena-token"] = x;
  else if (auth) h["x-athena-token"] = auth.replace(/^Bearer\s+/i, "").trim();
  else {
    const jeton = lireJetonAgentLocal();
    if (jeton) h["x-athena-token"] = jeton;
  }
  return h;
}

/** Jeton du llm-bridge (serveur-à-serveur) : ATHENA_BRIDGE_TOKEN sinon ATHENA_AGENT_TOKEN. */
export function entetesBridge(): Record<string, string> {
  const h: Record<string, string> = { "Content-Type": "application/json" };
  const jeton = (process.env.ATHENA_BRIDGE_TOKEN || process.env.ATHENA_AGENT_TOKEN || "").trim();
  if (jeton) h["x-athena-token"] = jeton;
  return h;
}
