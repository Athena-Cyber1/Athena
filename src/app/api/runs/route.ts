import { decoderJson, garderOrigine, lireCorpsLimite } from "@/lib/secu";
import { erreurApi, traceIdDe, urlSidecar } from "@/lib/api-reponse";

const CORPS_MAX = 12_000_000;

export async function POST(req: Request) {
  const garde = garderOrigine(req);
  const traceId = traceIdDe(req);
  if (!garde.ok) {
    return erreurApi(403, "ORIGINE_REFUSEE", "Origine non autorisée", traceId, {
      raison: garde.raison,
    });
  }
  const lecture = await lireCorpsLimite(req, CORPS_MAX);
  if (!lecture.ok) {
    return erreurApi(lecture.statut, lecture.statut === 413 ? "CORPS_TROP_VOLUMINEUX" : "CORPS_ILLISIBLE",
      lecture.erreur, traceId);
  }
  if (decoderJson(lecture.octets) === null) {
    return erreurApi(400, "JSON_INVALIDE", "Corps de requête invalide (JSON attendu).", traceId);
  }
  try {
    const amont = await fetch(urlSidecar("/runs"), {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Trace-Id": traceId },
      body: new TextDecoder().decode(lecture.octets),
      signal: AbortSignal.timeout(15_000),
      cache: "no-store",
    });
    const texte = await amont.text();
    const headers = new Headers({
      "Content-Type": amont.headers.get("content-type") || "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Trace-Id": traceId,
    });
    const runId = amont.headers.get("x-athena-run-id");
    if (runId) headers.set("X-Athena-Run-Id", runId);
    return new Response(texte, { status: amont.status, headers });
  } catch (err) {
    const timeout = err instanceof Error && err.name === "TimeoutError";
    return erreurApi(timeout ? 504 : 502, timeout ? "DELAI" : "MOTEUR_INJOIGNABLE",
      timeout ? "Le moteur Athéna n'a pas répondu à temps." : "Le moteur Athéna est indisponible.",
      traceId);
  }
}
