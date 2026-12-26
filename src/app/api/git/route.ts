import { entetesAgent, garderOrigine, reponseRefus } from "@/lib/secu";

/**
 * GET /api/git?cwd=...&diff=1&fichier=... — état Git (branche, fichiers modifiés)
 * et diff unifié via local-agent (127.0.0.1:3020/git).
 */
const AGENT = "http://127.0.0.1:3020";

export async function GET(req: Request) {
  const refus = garderOrigine(req);
  if (!refus.ok) return reponseRefus(refus.raison ?? "origine non autorisée");
  const u = new URL(req.url);
  try {
    const r = await fetch(`${AGENT}/git${u.search}`, {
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
      { ok: false, is_repo: false, erreur: "Agent local injoignable" },
      { status: 503, headers: { "Cache-Control": "no-store" } }
    );
  }
}
