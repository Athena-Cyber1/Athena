import { entetesAgent, garderOrigine, reponseRefus } from "@/lib/secu";

/**
 * /api/batch — proxy local-agent (127.0.0.1:3020/batch).
 * Exécute jusqu'à 16 opérations lecture seule (read|list) en un seul aller-retour.
 */

const AGENT = "http://127.0.0.1:3020";

export async function POST(req: Request) {
  const refus = garderOrigine(req);
  if (!refus.ok) return reponseRefus(refus.raison ?? "origine non autorisée");
  let corps: unknown = {};
  try {
    corps = await req.json();
  } catch {
    return Response.json({ erreur: "JSON invalide" }, { status: 400 });
  }
  try {
    const r = await fetch(AGENT + "/batch", {
      method: "POST",
      headers: entetesAgent(req),
      body: JSON.stringify(corps),
      signal: AbortSignal.timeout(15_000),
      cache: "no-store",
    });
    const txt = await r.text();
    return new Response(txt, {
      status: r.status,
      headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
    });
  } catch {
    return Response.json(
      { erreur: "Agent local injoignable — démarrez : node mini-services/local-agent/index.js", port: 3020 },
      { status: 503, headers: { "Cache-Control": "no-store" } }
    );
  }
}
