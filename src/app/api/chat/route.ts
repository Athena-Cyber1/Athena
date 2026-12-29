import {
  CORPS_MAX_OCTETS,
  schemaCorps,
  TIMEOUT_MS,
  URL_SIDECAR_BASE,
  URL_SIDECAR_CHAT,
  URL_SIDECAR_CHAT_STREAM,
  URL_SIDECAR_SANTE,
  versSidecar,
} from "@/lib/chat/schemas";
import {
  nettoyerErreur,
  type ReponseSidecar,
  versFormatDemo,
} from "@/lib/chat/sanitize";
import {
  evenementFinal,
  fluxNdjson,
  fluxNdjsonErreur,
  fluxSseVersNdjson,
  fusionnerSignaux,
} from "@/lib/chat/stream";
import { decoderJson, garderOrigine, lireCorpsLimite, reponseRefus } from "@/lib/secu";
import { randomUUID } from "crypto";

/**
 * /api/chat — passerelle Next.js orchestrant :
 *  - validation & traduction (src/lib/chat/schemas.ts)
 *  - sanitize défensif & format démo (src/lib/chat/sanitize.ts)
 *  - streaming SSE → NDJSON (src/lib/chat/stream.ts)
 */

export async function GET(req: Request) {
  const garde = garderOrigine(req);
  if (!garde.ok) return reponseRefus(garde.raison ?? "origine non autorisée");
  try {
    const reponse = await fetch(URL_SIDECAR_SANTE, {
      signal: AbortSignal.timeout(5000),
      cache: "no-store",
    });
    const json = (await reponse.json().catch(() => ({}))) as {
      llm?: boolean;
      version?: string;
    };
    return Response.json(
      { modele_charge: json.llm === true, version: json.version ?? null },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch {
    return Response.json(
      { modele_charge: false },
      { headers: { "Cache-Control": "no-store" } }
    );
  }
}

export async function POST(req: Request) {
  const garde = garderOrigine(req);
  if (!garde.ok) {
    console.warn("[secu] Origine rejetée", {
      origin: req.headers.get("origin"),
      sfs: req.headers.get("sec-fetch-site"),
      chemin: "/api/chat",
    });
    return reponseRefus(garde.raison ?? "origine non autorisée");
  }

  const lecture = await lireCorpsLimite(req, CORPS_MAX_OCTETS);
  if (!lecture.ok) {
    return Response.json(
      { erreur: lecture.statut === 413 ? `Corps trop volumineux (max ${CORPS_MAX_OCTETS} octets).` : lecture.erreur },
      { status: lecture.statut }
    );
  }

  const brut: unknown = decoderJson(lecture.octets);
  if (brut === null) {
    return Response.json(
      { erreur: "Corps de requête invalide (JSON attendu)." },
      { status: 400 }
    );
  }

  const parse = schemaCorps.safeParse(brut);
  if (!parse.success) {
    return Response.json(
      {
        erreur:
          "Corps de requête invalide : « question » ou « messages[] » (avec au moins un contenu) requis — 60000 caractères max par message.",
      },
      { status: 400 }
    );
  }

  const payload = versSidecar(parse.data);
  const veutFlux =
    "stream" in parse.data && (parse.data as { stream?: boolean }).stream === true;

  if (!payload) {
    const polie = {
      reponse: "Pouvez-vous reformuler ? Je n'ai reçu qu'un message vide.",
      outil: null,
      verification: null,
      rag: { utilise: false },
      tache: null,
      conversation_id: null,
      raisonnement: [],
      duree_ms: null,
      statut: "ENTREE_VIDE",
      modele_repli: false,
    };
    return veutFlux
      ? fluxNdjson([{ type: "final", ...polie }])
      : Response.json(polie);
  }

  const traceId = (
    req.headers.get("x-trace-id") ||
    (payload as Record<string, unknown>).trace_id ||
    randomUUID().slice(0, 12)
  ).toString().slice(0, 64);
  (payload as Record<string, unknown>).trace_id = traceId;
  let runId = String((payload as Record<string, unknown>).run_id || "");
  let annulationEnvoyee = false;
  const annulerMoteur = () => {
    if (annulationEnvoyee || !runId) return;
    annulationEnvoyee = true;
    fetch(`${URL_SIDECAR_BASE}/runs/${encodeURIComponent(runId)}/cancel`, {
      method: "POST",
      signal: AbortSignal.timeout(3000),
      cache: "no-store",
    }).catch(() => {});
  };
  if (req.signal) {
    if (req.signal.aborted) annulerMoteur();
    else req.signal.addEventListener("abort", annulerMoteur, { once: true });
  }

  if (veutFlux) {
    let reponseFlux: Response | null = null;
    try {
      reponseFlux = await fetch(URL_SIDECAR_CHAT_STREAM, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Trace-Id": traceId },
        body: JSON.stringify(payload),
        signal: fusionnerSignaux(req.signal, AbortSignal.timeout(TIMEOUT_MS)),
        cache: "no-store",
      });
    } catch (err) {
      const timeout = err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
      return fluxNdjsonErreur(
        {
          erreur: timeout
            ? "La génération a dépassé le délai disponible ou a été annulée."
            : "Le moteur Athéna est indisponible. Réessayez dans un instant.",
          code: timeout ? "DELAI" : "MOTEUR_INJOIGNABLE",
          trace_id: traceId,
        },
        timeout ? 504 : 502,
        { "X-Trace-Id": traceId },
      );
    }
    const runEntete = reponseFlux.headers.get("x-athena-run-id");
    if (runEntete) runId = runEntete;
    const ctype = reponseFlux.headers.get("content-type") || "";
    if (reponseFlux.ok && reponseFlux.body && ctype.includes("text/event-stream")) {
      return fluxSseVersNdjson(reponseFlux.body, {
        runId,
        traceId,
        annuler: annulerMoteur,
      });
    }
    if (reponseFlux.status === 404 || reponseFlux.status === 405) {
      // Repli compatible synchrone ci-dessous.
    } else if (!reponseFlux.ok) {
      let message = "Le moteur Athéna est momentanément indisponible.";
      try {
        const brutErr = (await reponseFlux.json()) as { erreur?: string; detail?: string; detail_interne?: string };
        message = brutErr.erreur || brutErr.detail || brutErr.detail_interne || message;
      } catch {
        /* corps illisible → message neutre */
      }
      const codeSortie = reponseFlux.status >= 400 && reponseFlux.status < 500 ? reponseFlux.status : 502;
      return fluxNdjsonErreur(
        {
          erreur: nettoyerErreur(message),
          code: reponseFlux.status >= 500 ? "ERREUR_MOTEUR" : `HTTP_${reponseFlux.status}`,
          trace_id: traceId,
        },
        codeSortie,
        { "X-Trace-Id": traceId, ...(runId ? { "X-Athena-Run-Id": runId } : {}) },
      );
    } else {
      try {
        const json = (await reponseFlux.json()) as ReponseSidecar;
        const demo = versFormatDemo(json);
        return fluxNdjson(
          [{ type: "final", ...evenementFinal(demo, json, { runId, traceId }) }],
          { "X-Trace-Id": traceId, ...(runId ? { "X-Athena-Run-Id": runId } : {}) },
        );
      } catch {
        /* repli ci-dessous */
      }
    }
  }

  let api: ReponseSidecar;
  let statutSidecar = 0;
  let runIdReponse = runId;
  try {
    const reponse = await fetch(URL_SIDECAR_CHAT, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Trace-Id": traceId },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(TIMEOUT_MS),
      cache: "no-store",
    });
    statutSidecar = reponse.status;
    runIdReponse = reponse.headers.get("x-athena-run-id") || runId;
    const texte = await reponse.text();
    let json: ReponseSidecar;
    try {
      json = JSON.parse(texte) as ReponseSidecar;
    } catch {
      json = { erreur: "Réponse illisible du moteur Athéna." };
    }
    if (!reponse.ok && !json.reponse) {
      api = { erreur: json.erreur ?? "moteur momentanément indisponible" };
    } else {
      api = json;
    }
  } catch (err) {
    const raison =
      err instanceof Error && err.name === "TimeoutError"
        ? "La génération a dépassé le délai disponible. Essayez une question plus courte."
        : "Le moteur Athéna est indisponible. Réessayez dans un instant.";
    console.warn("[chat] Sidecar injoignable :", err);
    api = { erreur: raison };
  }

  const entetesSync: Record<string, string> = {
    "X-Trace-Id": traceId,
    ...(runIdReponse ? { "X-Athena-Run-Id": runIdReponse } : {}),
    "Cache-Control": "no-store",
  };

  if (api.erreur && !api.reponse) {
    const corps = { erreur: nettoyerErreur(api.erreur), trace_id: traceId };
    const codeSortie =
      statutSidecar >= 400 && statutSidecar < 500 ? statutSidecar : 502;
    return veutFlux
      ? fluxNdjsonErreur(corps, codeSortie, entetesSync)
      : Response.json(corps, { status: codeSortie, headers: entetesSync });
  }

  const demo = versFormatDemo(api);

  if (veutFlux) {
    const evenements: Array<Record<string, unknown>> = [];
    for (const etape of demo.raisonnement) {
      evenements.push({
        type: "progress",
        etape: etape.etape,
        message: etape.message,
      });
    }
    evenements.push({
      type: "final",
      ...evenementFinal(demo, api, { runId: runIdReponse, traceId }),
    });
    return fluxNdjson(evenements, entetesSync);
  }

  const extraJson = api as ReponseSidecar & {
    usage?: Record<string, unknown>;
    llm_appels?: number;
    run_id?: string;
    trace_id?: string;
  };
  return Response.json(
    {
      ...demo,
      trace_id: extraJson.trace_id || traceId,
      run_id: extraJson.run_id || runIdReponse || undefined,
      usage: extraJson.usage || null,
      llm_appels: typeof extraJson.llm_appels === "number" ? extraJson.llm_appels : null,
    },
    { headers: entetesSync },
  );
}
