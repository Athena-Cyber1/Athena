import { decoderJson, garderOrigine, lireCorpsLimite } from "@/lib/secu";
import { erreurApi, traceIdDe, urlSidecar } from "@/lib/api-reponse";

export async function POST(
  req: Request,
  ctx: { params: Promise<{ runId: string }> },
) {
  const garde = garderOrigine(req);
  const traceId = traceIdDe(req);
  if (!garde.ok) return erreurApi(403, "ORIGINE_REFUSEE", "Origine non autorisée", traceId);
  const { runId } = await ctx.params;
  if (!/^[A-Za-z0-9_.-]{3,80}$/.test(runId)) {
    return erreurApi(400, "RUN_ID_INVALIDE", "Identifiant de run invalide", traceId);
  }
  const lu = await lireCorpsLimite(req, 64 * 1024);
  if (!lu.ok) return erreurApi(lu.statut, "CORPS_TROP_VOLUMINEUX", lu.erreur, traceId);
  const corps = decoderJson(lu.octets);
  if (!corps || typeof corps !== "object") {
    return erreurApi(400, "JSON_INVALIDE", "Corps JSON invalide", traceId);
  }
  try {
    const amont = await fetch(urlSidecar(`/runs/${encodeURIComponent(runId)}/approve`), {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Trace-Id": traceId },
      body: JSON.stringify(corps),
      signal: AbortSignal.timeout(5000),
      cache: "no-store",
    });
    const texte = await amont.text();
    return new Response(texte, {
      status: amont.status,
      headers: {
        "Content-Type": amont.headers.get("content-type") || "application/json; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Trace-Id": traceId,
      },
    });
  } catch {
    return erreurApi(502, "MOTEUR_INJOIGNABLE", "Le moteur Athéna est indisponible.", traceId);
  }
}
