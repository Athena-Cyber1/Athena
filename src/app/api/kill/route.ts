import { entetesAgent, garderOrigine, reponseRefus } from "@/lib/secu";

const AGENT = "http://127.0.0.1:3020";

export async function POST(req: Request) {
  const refus = garderOrigine(req);
  if (!refus.ok) return reponseRefus(refus.raison ?? "origine non autorisée");
  try {
    const r = await fetch(`${AGENT}/kill`, {
      method: "POST",
      headers: entetesAgent(req),
      signal: AbortSignal.timeout(5_000),
      cache: "no-store",
    });
    const txt = await r.text();
    return new Response(txt, {
      status: r.status,
      headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
    });
  } catch {
    return Response.json({ arrets: 0, agent: false }, { status: 200 });
  }
}
