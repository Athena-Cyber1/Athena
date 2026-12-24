import { decoderJson, entetesBridge, garderOrigine, lireCorpsLimite, reponseRefus } from "@/lib/secu";

/**
 * /api/relais — v20261004 : relais NAVIGATEUR → PONT (llm-bridge :3015).
 *
 * Pollinations bloque tout appel émis depuis un NAVIGATEUR (403
 * « Missing Turnstile token » — challenge Cloudflare) alors que le même appel
 * passe côté serveur (Bun/Node). Sans relais, chaque message hors skill qui
 * vise un modèle gratuit échoue en « Échec du modèle : … 403 », l'historique
 * se remplit d'erreurs et le tour suivant (skill compris) perd le contexte.
 *
 * Contrat ENTRANT (shim api-shim.js, même corps qu'un appel OpenAI) :
 *   POST { messages:[{role, content}], model?, temperature?, max_tokens? }
 * Contrat SORTANT (tel quel depuis le pont) :
 *   { texte, provider, model, repli, fin, duree_ms }  → 200
 *   ou erreur structurée neutre du pont               → 502/503/504
 *
 * Le pont conserve le modèle choisi (route directe), la cascade saine et le
 * cache — le relais n'ajoute AUCUN comportement, il contourne seulement le
 * blocage navigateur. Jamais bloquant : pont injoignable → 503 neutre, le
 * shim enchaîne alors sur le provider suivant de sa chaîne.
 */

const URL_PONT_COMPLETE = "http://127.0.0.1:3015/complete";
const TIMEOUT_MS = 60_000;
/* v1.3.8 : aligné sur la validation stricte du pont (max 50 messages,
   100 000 car./message, 200 000 car. au total). */
const MAX_MESSAGES = 50;
const MAX_CONTENU = 100_000;
const MAX_TOTAL = 200_000;
/* v20261007 : plafond de corps (avant parsing) — 400 × 200 000 = 80 Mo
   théoriques, inacceptable à charger en mémoire. */
const CORPS_MAX_OCTETS = 12_000_000;

type MessageRelais = { role: string; content: string };

export async function POST(request: Request) {
  const garde = garderOrigine(request);
  if (!garde.ok) return reponseRefus(garde.raison ?? "origine non autorisée");

  /* v20261007 (B1) / v1.3.8 : plafond réel compté sur le FLUX (Content-Length
     seul est contournable en chunked). */
  const lecture = await lireCorpsLimite(request, CORPS_MAX_OCTETS);
  if (!lecture.ok) {
    return Response.json({ erreur: "corps trop volumineux (relais)" }, { status: lecture.statut });
  }

  const decode = decoderJson(lecture.octets);
  const corps = decode && typeof decode === "object" && !Array.isArray(decode)
    ? (decode as Record<string, unknown>)
    : null;
  const brut = Array.isArray(corps?.messages) ? corps.messages : null;
  if (!brut || brut.length === 0) {
    return Response.json({ erreur: "messages manquants" }, { status: 400 });
  }
  /* v1.3.8 : on garde les MAX_MESSAGES derniers messages (contexte récent)
     dans la limite totale de 200 000 caractères du pont. */
  const messages: MessageRelais[] = [];
  let total = 0;
  const debutFenetre = Math.max(0, brut.length - MAX_MESSAGES);
  for (let i = brut.length - 1; i >= debutFenetre; i--) {
    const o = (brut[i] ?? {}) as { role?: unknown; content?: unknown };
    const role = typeof o.role === "string" ? o.role : "user";
    const content = typeof o.content === "string" ? o.content : "";
    if (!content || content.length > MAX_CONTENU) continue;
    if (total + content.length > MAX_TOTAL) break;
    messages.unshift({ role, content });
    total += content.length;
  }
  if (messages.length === 0) {
    return Response.json({ erreur: "aucun message exploitable" }, { status: 400 });
  }

  const aEnvoyer: Record<string, unknown> = { messages };
  if (typeof corps?.model === "string" && corps.model.trim()) {
    aEnvoyer.model = corps.model.trim().slice(0, 120);
  }
  if (typeof corps?.temperature === "number" && Number.isFinite(corps.temperature)) {
    aEnvoyer.temperature = Math.max(0, Math.min(2, corps.temperature));
  }
  if (typeof corps?.max_tokens === "number" && Number.isFinite(corps.max_tokens)) {
    aEnvoyer.max_tokens = Math.max(1, Math.min(8192, Math.floor(corps.max_tokens)));
  }

  try {
    const reponse = await fetch(URL_PONT_COMPLETE, {
      method: "POST",
      /* v1.3.8 : jeton partagé du pont s'il est configuré côté serveur. */
      headers: entetesBridge(),
      body: JSON.stringify(aEnvoyer),
      signal: AbortSignal.timeout(TIMEOUT_MS),
      cache: "no-store",
    });
    const texte = await reponse.text();
    return new Response(texte, {
      status: reponse.status,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
      },
    });
  } catch {
    return Response.json(
      { code: "PONT_INJOIGNABLE", erreur: "relais local indisponible" },
      { status: 503, headers: { "Cache-Control": "no-store" } }
    );
  }
}
