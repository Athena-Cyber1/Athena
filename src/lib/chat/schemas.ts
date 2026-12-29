import { createHash } from "crypto";
import { z } from "zod";

export const URL_SIDECAR_BASE = "http://127.0.0.1:3010";
export const URL_SIDECAR_CHAT = `${URL_SIDECAR_BASE}/chat`;
export const URL_SIDECAR_CHAT_STREAM = `${URL_SIDECAR_BASE}/chat/stream`;
export const URL_SIDECAR_SANTE = `${URL_SIDECAR_BASE}/sante`;
export const TIMEOUT_MS = 150_000;

export const MAX_MESSAGES = 400;
export const MAX_CONTENU = 400000;
export const CORPS_MAX_OCTETS = 12_000_000;

const schemaMessageDemo = z.object({
  role: z.enum(["user", "assistant", "system"]).catch("user"),
  content: z.string().max(MAX_CONTENU).catch((v) => String(v ?? "").slice(-MAX_CONTENU)),
});

const schemaPieceJointe = z.object({
  file_id: z.string().min(1).max(200),
  name: z.string().max(300).optional().catch(undefined),
});

const schemaPiecesJointes = z.preprocess(
  (v) =>
    Array.isArray(v)
      ? v.filter(
          (x: unknown): x is { file_id: string; name?: string } =>
            Boolean(x) &&
            typeof (x as { file_id?: unknown }).file_id === "string" &&
            String((x as { file_id?: unknown }).file_id).trim().length > 0
        )
      : undefined,
  z.array(schemaPieceJointe).max(10).optional().catch(undefined)
);

const schemaFilOptionnel = z.preprocess(
  (v) => (typeof v === "string" && v.trim() ? v.trim() : undefined),
  z.string().min(1).max(200).optional().catch(undefined)
);

const schemaModeleOptionnel = z.preprocess(
  (v) => (typeof v === "string" && v.trim() ? v.trim() : undefined),
  z
    .string()
    .min(1)
    .max(200)
    .regex(/^[A-Za-z0-9._\-:/]+$/)
    .optional()
    .catch(undefined)
);

const schemaTemperatureOptionnelle = z.preprocess(
  (v) =>
    typeof v === "number" && Number.isFinite(v)
      ? Math.min(2, Math.max(0, v))
      : undefined,
  z.number().min(0).max(2).optional().catch(undefined)
);

const schemaEffortOptionnel = z.preprocess(
  (v) => (typeof v === "string" && v.trim() ? v.trim().toLowerCase() : undefined),
  z.enum(["low", "medium", "high", "xhigh", "max"]).optional().catch(undefined)
);

const schemaSkillOptionnel = z.preprocess(
  (v) => (typeof v === "string" && v.trim() ? v.trim() : undefined),
  z
    .string()
    .min(1)
    .max(64)
    .regex(/^[A-Za-z0-9]+(-[\p{L}\p{N}]+)*$/u)
    .optional()
    .catch(undefined)
);

export const schemaCorpsDemo = z.object({
  messages: z.preprocess(
    (v) => (Array.isArray(v) ? v.filter((m) => m && typeof m === "object") : v),
    z.array(schemaMessageDemo).min(0).max(MAX_MESSAGES)
  ),
  outils: z
    .union([z.boolean(), z.array(z.string().max(60)).max(20)])
    .optional()
    .catch(undefined),
  stream: z.boolean().optional().catch(undefined),
  attachments: schemaPiecesJointes,
  conversation_id: schemaFilOptionnel,
  model_id: schemaModeleOptionnel,
  temperature: schemaTemperatureOptionnelle,
  skill: schemaSkillOptionnel,
  effort: schemaEffortOptionnel,
  plan: z.array(z.string().max(300)).max(12).optional().catch(undefined),
  message_id: z.string().min(1).max(120).optional().catch(undefined),
  run_id: z
    .string()
    .regex(/^[A-Za-z0-9_.-]{3,80}$/)
    .optional()
    .catch(undefined),
  trace_id: z.string().min(1).max(64).optional().catch(undefined),
  delta: z.boolean().optional().catch(undefined),
  sous_agent: z.union([z.boolean(), z.string().max(16)]).optional().catch(undefined),
});

const schemaMessageLegacy = z.object({
  role: z.enum(["utilisateur", "assistant"]),
  contenu: z.string().min(1).max(MAX_CONTENU),
});

export const schemaCorpsLegacy = z.object({
  question: z.string().min(1).max(MAX_CONTENU),
  historique: z.array(schemaMessageLegacy).max(50).optional(),
  filId: z.string().min(1).max(200).optional(),
  fil_id: z.string().min(1).max(200).optional(),
  options: z
    .object({
      maxEtapes: z.number().int().min(1).max(40).optional(),
      sous_agent: z.union([z.boolean(), z.string().max(16)]).optional(),
    })
    .optional(),
  message_id: z.string().min(1).max(120).optional().catch(undefined),
  run_id: z
    .string()
    .regex(/^[A-Za-z0-9_.-]{3,80}$/)
    .optional()
    .catch(undefined),
  trace_id: z.string().min(1).max(64).optional().catch(undefined),
});

export const schemaCorps = z.union([schemaCorpsDemo, schemaCorpsLegacy]);

type MsgDemo = z.infer<typeof schemaMessageDemo>;
type MsgLegacy = z.infer<typeof schemaMessageLegacy>;

/** Format de fil unifié « fil-xxxxxxxx » (dérivé déterministement via SHA-256). */
export function filCanonique(idClient?: string | null): string | undefined {
  const brut = (idClient ?? "").trim();
  if (!brut) return undefined;
  return "fil-" + createHash("sha256").update(brut).digest("hex").slice(0, 8);
}

/** Traduit le contrat entrant (démo ou legacy) vers le contrat attendu par le sidecar. */
export function versSidecar(corps: z.infer<typeof schemaCorps>) {
  if ("question" in corps) {
    const questionPropre = corps.question.trim();
    if (!questionPropre) return null;
    const payload: Record<string, unknown> = {
      question: questionPropre,
      historique: (corps.historique ?? []) as MsgLegacy[],
    };
    const fil = filCanonique(corps.filId ?? corps.fil_id);
    if (fil) payload.fil_id = fil;
    const optionsLegacy: Record<string, unknown> = {};
    if (corps.options?.maxEtapes !== undefined) optionsLegacy.max_etapes = corps.options.maxEtapes;
    if (corps.options?.sous_agent !== undefined) optionsLegacy.sous_agent = corps.options.sous_agent;
    if (Object.keys(optionsLegacy).length) payload.options = optionsLegacy;
    if (corps.message_id) payload.message_id = corps.message_id;
    if (corps.run_id) payload.run_id = corps.run_id;
    if (corps.trace_id) payload.trace_id = corps.trace_id;
    return payload;
  }

  const propres: MsgDemo[] = corps.messages.filter((m) => m.content.trim() !== "");
  const dernierUtilisateur = [...propres].reverse().find((m) => m.role === "user");
  if (!dernierUtilisateur && propres.length === 0) return null;

  const piecesJointes = corps.attachments ?? [];
  const questionBrute =
    dernierUtilisateur?.content?.trim() ||
    (piecesJointes.length
      ? `Analyse ${piecesJointes.length > 1 ? "les fichiers joints" : "le fichier joint"} : ${piecesJointes
          .map((p) => p.name ?? p.file_id)
          .join(", ")}.`
      : "");
  const question =
    questionBrute.length > MAX_CONTENU ? questionBrute.slice(-MAX_CONTENU) : questionBrute;
  if (!question) return null;

  const idxQuestion = dernierUtilisateur
    ? propres.lastIndexOf(dernierUtilisateur)
    : propres.length;
  const avant = propres.slice(0, Math.max(0, idxQuestion));
  const historique = avant
    .filter((m) => m.role !== "system")
    .slice(-200)
    .map((m) => ({
      role: m.role === "assistant" ? "assistant" : "utilisateur",
      contenu: m.content,
    }));

  const payload: Record<string, unknown> = { question, historique };
  const fil = filCanonique((corps as { conversation_id?: string }).conversation_id);
  if (fil) payload.fil_id = fil;
  const modelId = (corps as { model_id?: string }).model_id;
  if (modelId && modelId !== "auto") payload.model_id = modelId;
  const skillId = (corps as { skill?: string }).skill;
  if (skillId) payload.skill = skillId;
  const effort = (corps as { effort?: string }).effort;
  if (effort) payload.effort = effort;
  const plan = (corps as { plan?: string[] }).plan;
  if (Array.isArray(plan) && plan.length) {
    payload.plan = plan;
    const blocPlan =
      "<plan_publie_par_ti>\n" +
      "Plan en cours (publié par toi dans un bloc ```athena-plan, « [x] » = faite) :\n" +
      plan.map((e) => String(e)).join("\n") +
      "\n</plan_publie_par_ti>\n\n";
    payload.question = blocPlan + question;
  }
  payload.options = {};
  if (corps.sous_agent !== undefined) {
    (payload.options as Record<string, unknown>).sous_agent = corps.sous_agent;
  }
  if (corps.message_id) payload.message_id = corps.message_id;
  if (corps.run_id) payload.run_id = corps.run_id;
  if (corps.trace_id) payload.trace_id = corps.trace_id;
  if (corps.delta) payload.delta = true;
  if (piecesJointes.length) {
    payload.attachments = piecesJointes.map((p) => ({
      file_id: p.file_id,
      ...(p.name ? { name: p.name } : {}),
    }));
  }
  return payload;
}
