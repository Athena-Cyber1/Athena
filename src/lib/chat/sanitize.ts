export type Trace = { etape?: number; canal?: string; evenement?: string; libelle?: string };
export type Verdict = { statut?: string };

export type ReponseSidecar = {
  reponse?: string;
  reponse_courte?: string;
  type_tache?: string;
  statut?: string;
  verdicts?: Verdict[];
  verification?: Verdict[];
  trace?: Trace[];
  duree_ms?: number;
  fil_id?: string;
  erreur?: string;
  modele_repli?: boolean;
  tronquee?: boolean;
  provider?: string | null;
  model?: string | null;
  run_id?: string;
  trace_id?: string;
  usage?: Record<string, unknown>;
  llm_appels?: number;
  simule?: boolean;
};

const LIBELLE_DEGRADE =
  "modèle de langue momentanément indisponible — poursuite en mode déterministe";
const REPONSE_SECOURS =
  "Une erreur interne est survenue. Je préfère l'admettre que d'inventer une réponse.";

const FUITES_STRICTES: RegExp[] = [
  /http\s*error/i,
  /llm\s*indisponible/i,
  /bridge\s*llm/i,
  /internal-api/i,
  /api\s*request\s*failed/i,
  /function\s*invoke\s*failed/i,
  /traceback/i,
  /erreur\s*interne\s*:/i,
  /modèle de langue est momentanément\s*(?:saturé|en pause)/i,
  /modèle de langue reçoit trop de demandes/i,
];

const FUITES_TRACE: RegExp[] = [
  ...FUITES_STRICTES,
  /bad\s*gateway/i,
  /too\s*many\s*requests/i,
  /\b(?:http|erreur|status)\s*[:\-]?\s*(?:429|502|503|504)\b/i,
  /rate\s*limit/i,
];

export function contientFuiteStrict(texte: string): boolean {
  if (!texte) return false;
  return FUITES_STRICTES.some((motif) => motif.test(texte));
}

export function contientFuiteTrace(texte: string): boolean {
  if (!texte) return false;
  return FUITES_TRACE.some((motif) => motif.test(texte));
}

/** Un libellé de raisonnement qui fuirait est remplacé par un libellé neutre. */
export function nettoyerLibelle(message: string): string {
  return contientFuiteTrace(message) ? LIBELLE_DEGRADE : message;
}

/** Une réponse finale qui fuirait est remplacée par l'échec honnête. */
export function nettoyerReponse(reponse: string): string {
  return contientFuiteStrict(reponse) ? REPONSE_SECOURS : reponse;
}

/** Message d'erreur neutralisé avant émission vers le client. */
export function nettoyerErreur(erreur: string): string {
  return contientFuiteStrict(erreur)
    ? "Le moteur Athéna est momentanément indisponible. Réessayez dans un instant."
    : erreur;
}

export function raisonnementDepuisTrace(trace: Trace[] | undefined) {
  if (!Array.isArray(trace)) return [];
  return trace
    .filter((ev) => ev && typeof ev.libelle === "string" && ev.libelle.trim())
    .map((ev) => ({
      etape: String(ev.evenement ?? ev.canal ?? "etape"),
      message: nettoyerLibelle(String(ev.libelle)),
    }));
}

export function outilDepuisTrace(trace: Trace[] | undefined) {
  if (!Array.isArray(trace)) return null;
  let nom: string | null = null;
  for (const ev of trace) {
    const candidat =
      (ev as unknown as { details?: { outil?: string } })?.details?.outil;
    if (typeof candidat === "string" && candidat) nom = candidat;
  }
  if (!nom) return null;
  return { nom };
}

export function verificationDepuisVerdicts(verdicts: Verdict[] | undefined) {
  if (!Array.isArray(verdicts) || verdicts.length === 0) return null;
  const comptes = new Map<string, number>();
  for (const v of verdicts) {
    const s = String(v?.statut ?? "UNKNOWN");
    comptes.set(s, (comptes.get(s) ?? 0) + 1);
  }
  const total = verdicts.length;
  const verifies = comptes.get("VERIFIED") ?? 0;
  const contredits =
    (comptes.get("CONTRADICTED") ?? 0) + (comptes.get("DISPROVED") ?? 0);
  if (contredits > 0) {
    return {
      statut: "doute",
      detail: `vérification : ${contredits} claim(s) contredit(s) sur ${total}`,
    };
  }
  if (verifies > 0) {
    return {
      statut: "corrige",
      detail: `vérifiée par outils d'autorité (${verifies}/${total} claims VERIFIED)`,
    };
  }
  return null;
}

export function versFormatDemo(api: ReponseSidecar) {
  const verification =
    verificationDepuisVerdicts(api.verification) ??
    verificationDepuisVerdicts(api.verdicts);
  return {
    reponse: nettoyerReponse(api.reponse ?? "(réponse vide)"),
    outil: outilDepuisTrace(api.trace),
    verification,
    rag: { utilise: false },
    tache: api.type_tache ?? null,
    conversation_id: api.fil_id ?? null,
    raisonnement: raisonnementDepuisTrace(api.trace),
    duree_ms: api.duree_ms ?? null,
    statut: api.statut ?? null,
    modele_repli: api.modele_repli === true,
    tronquee: api.tronquee === true,
    provider: typeof api.provider === "string" ? api.provider : null,
    model: typeof api.model === "string" ? api.model : null,
  };
}
