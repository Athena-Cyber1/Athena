import { entetesAgent, garderOrigine, reponseRefus } from "@/lib/secu";

const AGENT = "http://127.0.0.1:3020";

export async function GET(req: Request) {
  const refus = garderOrigine(req);
  if (!refus.ok) return reponseRefus(refus.raison ?? "origine non autorisée");
  const u = new URL(req.url);
  if (!u.searchParams.get("chemin") && !u.searchParams.get("path")) {
    return Response.json({ erreur: "paramètre chemin requis" }, { status: 400 });
  }
  try {
    const r = await fetch(`${AGENT}/read-raw${u.search}`, {
      method: "GET",
      headers: entetesAgent(req),
      signal: AbortSignal.timeout(15_000),
      cache: "no-store",
    });
    const txt = await r.text();
    return new Response(txt, {
      status: r.status,
      headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
    });
  } catch {
    return Response.json({ erreur: "Agent local injoignable", port: 3020 }, { status: 503 });
  }
}
