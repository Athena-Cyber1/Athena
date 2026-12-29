import {
  nettoyerErreur,
  nettoyerLibelle,
  type ReponseSidecar,
  versFormatDemo,
} from "@/lib/chat/sanitize";

/** Événement final NDJSON unifié (format démo + orchestration/usage). */
export function evenementFinal(
  demo: ReturnType<typeof versFormatDemo>,
  api: ReponseSidecar,
  ids: { runId?: string; traceId?: string },
): Record<string, unknown> {
  const extra = api as ReponseSidecar & {
    run_id?: string;
    trace_id?: string;
    usage?: Record<string, unknown>;
    llm_appels?: number;
  };
  return {
    reponse: demo.reponse,
    outil: demo.outil,
    verification: demo.verification,
    rag: demo.rag,
    tache: demo.tache,
    conversation_id: demo.conversation_id,
    raisonnement: demo.raisonnement,
    modele_repli: demo.modele_repli,
    tronquee: demo.tronquee,
    provider: demo.provider,
    model: demo.model,
    duree_ms: demo.duree_ms,
    statut: demo.statut,
    run_id: extra.run_id || ids.runId || null,
    trace_id: extra.trace_id || ids.traceId || null,
    usage: extra.usage || null,
    llm_appels: typeof extra.llm_appels === "number" ? extra.llm_appels : null,
  };
}

/** Fusionne des AbortSignals (timeout + déconnexion client) sans dépendre d'AbortSignal.any. */
export function fusionnerSignaux(
  ...signaux: Array<AbortSignal | null | undefined>
): AbortSignal {
  const ctrl = new AbortController();
  for (const s of signaux) {
    if (!s) continue;
    if (s.aborted) {
      ctrl.abort(s.reason);
      break;
    }
    s.addEventListener("abort", () => ctrl.abort(s.reason), { once: true });
  }
  return ctrl.signal;
}

/** Traduit le flux SSE du moteur en NDJSON historique + événements typés. */
export function fluxSseVersNdjson(
  corps: ReadableStream<Uint8Array>,
  meta: { runId?: string; traceId?: string; annuler: () => void },
): Response {
  const enc = new TextEncoder();
  const dec = new TextDecoder();
  const entetes: Record<string, string> = {
    "Content-Type": "application/x-ndjson; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Accel-Buffering": "no",
    ...(meta.traceId ? { "X-Trace-Id": meta.traceId } : {}),
    ...(meta.runId ? { "X-Athena-Run-Id": meta.runId } : {}),
  };
  const flux = new ReadableStream<Uint8Array>({
    async start(ctrl) {
      const lecteur = corps.getReader();
      let tampon = "";
      let finalBrut: (ReponseSidecar & Record<string, unknown>) | null = null;
      let finalEmis = false;
      const emit = (obj: Record<string, unknown>) => {
        try {
          ctrl.enqueue(enc.encode(JSON.stringify(obj) + "\n"));
        } catch {
          /* flux déjà fermé */
        }
      };
      const traiterBloc = (bloc: string) => {
        let typeEv = "";
        const datas: string[] = [];
        for (const ligne of bloc.split(/\r?\n/)) {
          if (ligne.startsWith("event:")) typeEv = ligne.slice(6).trim();
          else if (ligne.startsWith("data:")) datas.push(ligne.slice(5).trimStart());
        }
        if (!datas.length) return;
        let ev: Record<string, unknown>;
        try {
          ev = JSON.parse(datas.join("\n")) as Record<string, unknown>;
        } catch {
          return;
        }
        const type = String(ev.type || typeEv || "message");
        if (type === "token") {
          emit({ type: "jeton", canal: String(ev.canal || "reponse"), texte: String(ev.texte || "") });
          return;
        }
        if (type === "progress") {
          emit({
            type: "progress",
            etape: String(ev.etape || "progress"),
            message: nettoyerLibelle(String(ev.message || "")),
          });
          return;
        }
        if (
          type === "plan.created" ||
          type === "critic.verdict" ||
          type === "verification" ||
          type === "run.started" ||
          type === "cancelled"
        ) {
          emit({ ...ev, type });
          return;
        }
        if (type === "final") {
          finalBrut = ev as ReponseSidecar & Record<string, unknown>;
          return;
        }
        if (type === "error") {
          emit({
            type: "erreur",
            erreur: nettoyerErreur(String(ev.erreur || "erreur moteur")),
            code: String(ev.code || "ERREUR_MOTEUR"),
          });
          return;
        }
      };
      try {
        for (;;) {
          const { done, value } = await lecteur.read();
          if (done) break;
          tampon += dec.decode(value, { stream: true });
          let idx: number;
          while ((idx = tampon.indexOf("\n\n")) >= 0) {
            const bloc = tampon.slice(0, idx);
            tampon = tampon.slice(idx + 2);
            if (bloc.trim()) traiterBloc(bloc);
          }
        }
        tampon += dec.decode();
        if (tampon.trim()) traiterBloc(tampon);
        if (finalBrut && !finalEmis) {
          finalEmis = true;
          const demo = versFormatDemo(finalBrut);
          emit({ type: "final", ...evenementFinal(demo, finalBrut, { runId: meta.runId, traceId: meta.traceId }) });
        }
        if (!finalEmis) {
          emit({
            type: "erreur",
            erreur: "Le flux de raisonnement a été interrompu avant la réponse — renvoyez votre message.",
            code: "FLUX_INTERROMPU",
          });
        }
      } catch (err) {
        const nom = err instanceof Error ? err.name : "";
        emit({
          type: "erreur",
          erreur:
            nom === "AbortError"
              ? "Génération annulée."
              : "Le flux de raisonnement a été interrompu en cours de route — renvoyez votre message.",
          code: nom === "AbortError" ? "ANNULE" : "FLUX_INTERROMPU",
        });
      } finally {
        try {
          ctrl.close();
        } catch {
          /* déjà fermé */
        }
        try {
          lecteur.releaseLock();
        } catch {
          /* ignore */
        }
      }
    },
    cancel() {
      try {
        meta.annuler();
        corps.cancel().catch(() => {});
      } catch {
        /* ignore */
      }
    },
  });
  return new Response(flux, { status: 200, headers: entetes });
}

/** Flux NDJSON : un JSON par ligne, terminé. */
export function fluxNdjson(
  evenements: Array<Record<string, unknown>>,
  entetesSup: Record<string, string> = {},
) {
  const corps = evenements.map((e) => JSON.stringify(e)).join("\n") + "\n";
  return new Response(corps, {
    status: 200,
    headers: {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Accel-Buffering": "no",
      ...entetesSup,
    },
  });
}

/** Flux NDJSON d'erreur (statut réel préservé, v10.6 F15). */
export function fluxNdjsonErreur(
  corps: Record<string, unknown>,
  statut: number,
  entetesSup: Record<string, string> = {},
) {
  return new Response(JSON.stringify(corps) + "\n", {
    status: statut,
    headers: {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Accel-Buffering": "no",
      ...entetesSup,
    },
  });
}
