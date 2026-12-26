import { entetesAgent, entetesBridge, garderOrigine } from "@/lib/secu";
import { erreurApi, traceIdDe, urlSidecar } from "@/lib/api-reponse";

/**
 * GET /api/health — santé agrégée du stack local Athéna.
 * Sonde en parallèle (timeout 1,5 s chacun) :
 *   - llm-chat   (:3010/sante)
 *   - llm-bridge (:3015/sante)
 *   - local-agent (:3020/sante)
 */

const BRIDGE = (process.env.ATHENA_LLM_BRIDGE || "http://127.0.0.1:3015").replace(/\/+$/, "");
const AGENT = (process.env.ATHENA_LOCAL_AGENT || "http://127.0.0.1:3020").replace(/\/+$/, "");
const TIMEOUT_MS = 1500;

interface SondeService {
  ok: boolean;
  statut: number | null;
  latence_ms: number;
  details?: Record<string, unknown>;
  erreur?: string;
}

async function sonder(url: string, headers: Record<string, string>): Promise<SondeService> {
  const t0 = performance.now();
  try {
    const r = await fetch(url, {
      method: "GET",
      headers,
      signal: AbortSignal.timeout(TIMEOUT_MS),
      cache: "no-store",
    });
    const latence_ms = Math.round(performance.now() - t0);
    let details: Record<string, unknown> | undefined;
    try {
      const data = await r.json();
      if (data && typeof data === "object") details = data as Record<string, unknown>;
    } catch {
      /* réponse non JSON */
    }
    return {
      ok: r.ok,
      statut: r.status,
      latence_ms,
      ...(details ? { details } : {}),
    };
  } catch (e: unknown) {
    const code = e instanceof Error && e.name === "TimeoutError" ? "timeout" : "inactif";
    return {
      ok: false,
      statut: null,
      latence_ms: Math.round(performance.now() - t0),
      erreur: code,
    };
  }
}

export async function GET(req: Request) {
  const garde = garderOrigine(req);
  const traceId = traceIdDe(req);
  if (!garde.ok) return erreurApi(403, "ORIGINE_REFUSEE", "Origine non autorisée", traceId);

  const debut = performance.now();
  const [chat, bridge, agent] = await Promise.all([
    sonder(urlSidecar("/sante"), { "X-Trace-Id": traceId }),
    sonder(`${BRIDGE}/sante`, entetesBridge()),
    sonder(`${AGENT}/sante`, entetesAgent(req)),
  ]);

  /* En mode moderne (Next.js + local-agent + providers cloud), l'agent local
     est le service principal ; les sidecars :3010/:3015 sont optionnels. */
  const ok = agent.ok;
  const degraded = !agent.ok;

  return Response.json(
    {
      ok,
      degraded,
      latence_ms: Math.round(performance.now() - debut),
      trace_id: traceId,
      services: {
        agent: {
          ok: agent.ok,
          statut: agent.statut,
          latence_ms: agent.latence_ms,
          version: agent.details?.version ?? null,
          mode: agent.details?.mode ?? (agent.details?.auto ? "auto" : "confirm"),
          ...(agent.erreur ? { erreur: agent.erreur } : {}),
        },
        chat: {
          ok: chat.ok,
          optionnel: true,
          statut: chat.statut,
          latence_ms: chat.latence_ms,
          version: chat.details?.version ?? null,
          llm_disponible: chat.details?.llm_disponible ?? chat.details?.llm ?? null,
          ...(chat.erreur ? { etat: chat.erreur } : {}),
        },
        bridge: {
          ok: bridge.ok,
          optionnel: true,
          statut: bridge.statut,
          latence_ms: bridge.latence_ms,
          version: bridge.details?.version ?? null,
          llm_disponible: bridge.details?.llm_disponible ?? null,
          ...(bridge.erreur ? { etat: bridge.erreur } : {}),
        },
      },
    },
    {
      status: 200,
      headers: {
        "Cache-Control": "no-store",
        "X-Trace-Id": traceId,
      },
    }
  );
}
