/**
 * Helpers d'API partagés (v20261224) : enveloppe d'erreur type RFC 7807
 * (`application/problem+json`) enrichie des champs historiques `erreur` +
 * `code` + `trace_id`, pour rester compatible avec le frontend existant.
 */
import { randomUUID } from "crypto";

export interface EnveloppeErreur {
  erreur: string;
  code: string;
  type?: string;
  title?: string;
  status: number;
  detail?: string;
  trace_id: string;
  [cle: string]: unknown;
}

export function traceIdDe(req: Request): string {
  const h = req.headers.get("x-trace-id");
  return (h && h.trim() ? h.trim() : randomUUID().slice(0, 12)).slice(0, 64);
}

export function erreurApi(
  statut: number,
  code: string,
  message: string,
  traceId: string,
  extra: Record<string, unknown> = {},
): Response {
  const corps: EnveloppeErreur = {
    erreur: message,
    code,
    type: "about:blank",
    title: message,
    status: statut,
    detail: message,
    trace_id: traceId,
    ...extra,
  };
  return new Response(JSON.stringify(corps), {
    status: statut,
    headers: {
      "Content-Type": "application/problem+json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Trace-Id": traceId,
    },
  });
}

export function avecTrace(reponse: Response, traceId: string): Response {
  try {
    reponse.headers.set("X-Trace-Id", traceId);
  } catch {
    /* en-têtes immuables */
  }
  return reponse;
}

export function urlSidecar(chemin: string): string {
  const base = (process.env.ATHENA_SIDECAR_URL || "http://127.0.0.1:3010").replace(/\/+$/, "");
  return `${base}${chemin.startsWith("/") ? "" : "/"}${chemin}`;
}
