import { garderOrigine } from "@/lib/secu";
import { erreurApi, traceIdDe, urlSidecar } from "@/lib/api-reponse";

export async function GET(
  req: Request,
  ctx: { params: Promise<{ filId: string }> },
) {
  const garde = garderOrigine(req);
  const traceId = traceIdDe(req);
  if (!garde.ok) return erreurApi(403, "ORIGINE_REFUSEE", "Origine non autorisée", traceId);
  const { filId } = await ctx.params;
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(filId)) {
    return erreurApi(400, "FIL_ID_INVALIDE", "Identifiant de fil invalide", traceId);
  }
  const url = new URL(req.url);
  const limite = url.searchParams.get("limite") || "50";
  try {
    const amont = await fetch(
      urlSidecar(`/fils/${encodeURIComponent(filId)}/messages?limite=${encodeURIComponent(limite)}`),
      { headers: { "X-Trace-Id": traceId }, signal: AbortSignal.timeout(10_000), cache: "no-store" },
    );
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
