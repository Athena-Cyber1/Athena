import { garderOrigine } from "@/lib/secu";
import { erreurApi, traceIdDe, urlSidecar } from "@/lib/api-reponse";

export const dynamic = "force-dynamic";

export async function GET(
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
  const url = new URL(req.url);
  const after = url.searchParams.get("after") || "0";
  const lastEventId = req.headers.get("last-event-id") || "";
  const headersAmont: Record<string, string> = { "X-Trace-Id": traceId };
  if (lastEventId) headersAmont["Last-Event-ID"] = lastEventId;
  try {
    const amont = await fetch(
      urlSidecar(`/runs/${encodeURIComponent(runId)}/events?after=${encodeURIComponent(after)}`),
      {
        headers: headersAmont,
        signal: req.signal,
        cache: "no-store",
      },
    );
    if (!amont.ok || !amont.body) {
      return erreurApi(amont.status || 502, "FLUX_INDISPONIBLE",
        "Flux d'événements indisponible.", traceId);
    }
    return new Response(amont.body, {
      status: 200,
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-store",
        "X-Accel-Buffering": "no",
        "X-Trace-Id": traceId,
        "X-Athena-Run-Id": runId,
      },
    });
  } catch {
    return erreurApi(502, "MOTEUR_INJOIGNABLE", "Le moteur Athéna est indisponible.", traceId);
  }
}
