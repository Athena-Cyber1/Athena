import { entetesAgent, garderOrigine, reponseRefus } from "@/lib/secu";

/**
 * GET /api/memory?cwd=... et POST /api/memory { cwd, contenu } —
 * lecture/écriture de la mémoire projet persistante (ATHENA.md).
 */
const AGENT = "http://127.0.0.1:3020";

export async function GET(req: Request) {
  const refus = garderOrigine(req);
  if (!refus.ok) return reponseRefus(refus.raison ?? "origine non autorisée");
  const u = new URL(req.url);
  try {
    const r = await fetch(`${AGENT}/memory${u.search}`, {
      method: "GET",
      headers: entetesAgent(req),
      signal: AbortSignal.timeout(10_000),
      cache: "no-store",
    });
    const txt = await r.text();
    return new Response(txt, {
      status: r.status,
      headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
    });
  } catch {
    return Response.json(
      { ok: false, existe: false, contenu: "", erreur: "Agent local injoignable" },
      { status: 503, headers: { "Cache-Control": "no-store" } }
    );
  }
}

export async function POST(req: Request) {
  const refus = garderOrigine(req);
  if (!refus.ok) return reponseRefus(refus.raison ?? "origine non autorisée");
  let bodyTxt = "{}";
  try {
    const t = await req.text();
    if (t && t.length <= 200_000) bodyTxt = t;
  } catch { /* corps vide */ }
  try {
    const r = await fetch(`${AGENT}/memory`, {
      method: "POST",
      headers: entetesAgent(req),
      body: bodyTxt,
      signal: AbortSignal.timeout(10_000),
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
