import { decoderJson, entetesAgent, garderOrigine, lireCorpsLimite, reponseRefus } from "@/lib/secu";

/**
 * /api/run — exécution directe d'un fichier (Python, Node, TS, PowerShell, tests)
 * via local-agent (127.0.0.1:3020/run).
 */
const AGENT = "http://127.0.0.1:3020";
const TIMEOUT_MS = 70_000;

export async function POST(req: Request) {
  const refus = garderOrigine(req);
  if (!refus.ok) return reponseRefus(refus.raison ?? "origine non autorisée");

  const lu = await lireCorpsLimite(req, 64 * 1024);
  if (!lu.ok) return Response.json({ erreur: lu.erreur }, { status: lu.statut });
  const corps = decoderJson(lu.octets);
  if (!corps || typeof corps !== "object") {
    return Response.json({ erreur: "JSON invalide" }, { status: 400 });
  }

  try {
    const r = await fetch(`${AGENT}/run`, {
      method: "POST",
      headers: entetesAgent(req),
      body: JSON.stringify(corps),
      signal: AbortSignal.timeout(TIMEOUT_MS),
      cache: "no-store",
    });
    const txt = await r.text();
    return new Response(txt, {
      status: r.status,
      headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
    });
  } catch {
    return Response.json(
      { erreur: "Agent local injoignable — démarrez : node mini-services/local-agent/index.js --auto", port: 3020 },
      { status: 503, headers: { "Cache-Control": "no-store" } }
    );
  }
}
