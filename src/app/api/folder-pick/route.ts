import { entetesAgent, garderOrigine, reponseRefus } from "@/lib/secu";

/**
 * POST /api/folder-pick — ouvre le sélecteur de dossier natif du PC
 * via local-agent (127.0.0.1:3020/pick-folder).
 */
const AGENT = "http://127.0.0.1:3020";

export async function POST(req: Request) {
  const refus = garderOrigine(req);
  if (!refus.ok) return reponseRefus(refus.raison ?? "origine non autorisée");
  try {
    const r = await fetch(`${AGENT}/pick-folder`, {
      method: "POST",
      headers: entetesAgent(req),
      signal: AbortSignal.timeout(125_000),
      cache: "no-store",
    });
    const txt = await r.text();
    return new Response(txt, {
      status: r.status,
      headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
    });
  } catch {
    return Response.json(
      { ok: false, erreur: "Agent local injoignable" },
      { status: 503, headers: { "Cache-Control": "no-store" } }
    );
  }
}
