import { decoderJson, entetesAgent, garderOrigine, lireCorpsLimite, reponseRefus } from "@/lib/secu";

export const AGENT_LOCAL_URL = "http://127.0.0.1:3020";

const JSON_NO_STORE = {
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store",
};

function erreurProxy(
  erreur: string,
  status: number,
  code: string,
  retryable: boolean,
  extra?: Record<string, unknown>,
): Response {
  return Response.json(
    { erreur, code, retryable, ...(extra ?? {}) },
    { status, headers: { "Cache-Control": "no-store" } },
  );
}

interface ProxyGetOptions {
  /** Chemin sur l'agent local (ex: "/list"). */
  chemin: string;
  /** Timeout en millisecondes (défaut : 15 000). */
  timeoutMs?: number;
  /** Exige le query param `chemin` ou `path`. */
  exigeChemin?: boolean;
}

interface ProxyPostOptions {
  /** Chemin sur l'agent local (ex: "/grep"). */
  chemin: string;
  /** Timeout en millisecondes (défaut : 20 000). */
  timeoutMs?: number;
  /** Taille max du corps JSON en octets (omit = pas de corps JSON requis). */
  maxOctets?: number;
  /** Réponse de repli personnalisée si l'agent local est injoignable. */
  siInjoignable?: () => Response;
}

export async function proxyAgentGet(req: Request, opts: ProxyGetOptions): Promise<Response> {
  const refus = garderOrigine(req);
  if (!refus.ok) return reponseRefus(refus.raison ?? "origine non autorisée");
  const u = new URL(req.url);
  if (opts.exigeChemin && !u.searchParams.get("chemin") && !u.searchParams.get("path")) {
    return erreurProxy("paramètre chemin requis", 400, "PARAM_MANQUANT", false);
  }
  try {
    const r = await fetch(`${AGENT_LOCAL_URL}${opts.chemin}${u.search}`, {
      method: "GET",
      headers: entetesAgent(req),
      signal: AbortSignal.timeout(opts.timeoutMs ?? 15_000),
      cache: "no-store",
    });
    const txt = await r.text();
    return new Response(txt, { status: r.status, headers: JSON_NO_STORE });
  } catch {
    return erreurProxy("Agent local injoignable", 503, "AGENT_INJOIGNABLE", true, { port: 3020 });
  }
}

export async function proxyAgentPost(req: Request, opts: ProxyPostOptions): Promise<Response> {
  const refus = garderOrigine(req);
  if (!refus.ok) return reponseRefus(refus.raison ?? "origine non autorisée");

  let body: string | undefined;
  if (opts.maxOctets && opts.maxOctets > 0) {
    const lu = await lireCorpsLimite(req, opts.maxOctets);
    if (!lu.ok) return Response.json({ erreur: lu.erreur }, { status: lu.statut });
    const corps = decoderJson(lu.octets);
    if (!corps || typeof corps !== "object") {
      return Response.json({ erreur: "JSON invalide" }, { status: 400 });
    }
    body = JSON.stringify(corps);
  }

  try {
    const r = await fetch(`${AGENT_LOCAL_URL}${opts.chemin}`, {
      method: "POST",
      headers: entetesAgent(req),
      body,
      signal: AbortSignal.timeout(opts.timeoutMs ?? 20_000),
      cache: "no-store",
    });
    const txt = await r.text();
    return new Response(txt, { status: r.status, headers: JSON_NO_STORE });
  } catch {
    if (opts.siInjoignable) return opts.siInjoignable();
    return Response.json({ erreur: "Agent local injoignable", port: 3020 }, { status: 503 });
  }
}
