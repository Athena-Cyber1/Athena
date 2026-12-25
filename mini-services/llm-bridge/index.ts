// llm-bridge v2.3.0 — mini-service Bun :3015 (cascade multi-provider, côté serveur)
//
// v2.3.0 (sécurité / robustesse, audit 2026-12) :
//   - écoute UNIQUEMENT sur 127.0.0.1 (hostname explicite) ;
//   - jeton PARTAGÉ OPTIONNEL : si ATHENA_BRIDGE_TOKEN (ou ATHENA_AGENT_TOKEN)
//     est défini, TOUTES les routes exigent `x-athena-token: <jeton>` ou
//     `Authorization: Bearer <jeton>` (comparaison temps constant). Sans
//     variable, aucun jeton n'est exigé (compatibilité dev) ; un déploiement
//     doit définir ATHENA_BRIDGE_TOKEN et le client (engine.py / relais Next)
//     envoyer l'en-tête x-athena-token ;
//   - Origin / Sec-Fetch-Site contrôlés (Pages + localhost:3000 uniquement)
//     même sans jeton ; Content-Type application/json obligatoire ; corps
//     ≤ 1 Mo ; validation stricte messages (1..50, contenu ≤ 100 000 car.,
//     total ≤ 200 000), temperature 0..2, max_tokens 1..8192, model borné ;
//   - clé NVIDIA lue UNIQUEMENT dans l'environnement (ATHENA_NVIDIA_KEY) ;
//   - budgets : défaut 45 s, effort long 120 s MAX (chaque tentative est
//     bornée par le reste du budget, y compris l'attente dans le limiteur) —
//     le tout reste sous les 150 s du client Next / Python ;
//   - circuit lisible sans mutation (les GET ne sondent plus), sonde unique
//     en DEMI_OUVERT, 429 consécutifs ouvrant le circuit, Retry-After respecté ;
//   - cache LRU réel, clé incluant le modèle (direct ≠ auto), consulté sur le
//     chemin nominal sauf `no_cache` ;
//   - réponses exposent volontairement provider/model (le commentaire
//     « jamais le nom du provider ne sort » est retiré : c'est faux).
//
// v2.2.0 (TODO HUD — 10.9.4) : sélecteur de modèle côté UI. Le pont expose :
//   - /statut + /modeles : liste models: [{id, name, provider, active, local,
//     up}] — cloud (catalogue pollinations /openai/models, cache 10 min,
//     openai-fast garanti ; zai-principal ; zai-alternatif) + LOCAUX détectés
//     best-effort (Ollama :11434/api/tags, LM Studio :1234/v1/models,
//     llama.cpp :8080/v1/models — timeout 1,5 s, silencieux si absent) ;
//   - POST /modeles : rafraîchissement manuel (catalogue + scan locaux) ;
//   - POST /complete accepte "model": id choisi (pollinations:X, zai-principal,
//     zai-alternatif, ollama:tag, lmstudio:id, llamacpp:id) → route DIRECTE vers
//     ce modèle ; en cas d'échec → CASCADE normale + "repli": true (jamais
//     d'erreur visible, N4 inchangé ; le repli est un booléen neutre).
//
// v2.1.0 (TODO gratuit — 10.9.3) : l'upstream ZAI reste saturé (429 par fenêtres,
// quota externe épuisé). Ajout d'un provider PRIMAIRE gratuit SANS clé :
//
//   1. POLLINATIONS (primaire) — https://text.pollinations.ai/openai
//      POST {base}/chat/completions, modèle « openai-fast » (gpt-oss-20b),
//      AUCUNE clé requise (tier anonymous). Peut être lent (5–30 s observés)
//      → timeout par tentative borné par le budget global.
//   2. Cascade complète : pollinations → zai-principal → zai-alternatif.
//      Tout échec d'un provider (429/5xx/timeout/vide) → provider suivant ;
//      liste épuisée → backoff puis nouveau tour (RETRIES_MAX tours).
//      Les ZAI partagent un bucket de quota : un 429 sur l'un skip l'autre
//      au même tour (changer de modèle ZAI n'aide pas).
//   3. CIRCUIT-BREAKER PAR PROVIDER : 8 échecs consécutifs d'un provider →
//      il est mis en pause 20 s (skip immédiat), les autres continuent de
//      servir. llm_disponible = au moins un provider non-pausé.
//   4. TÉLÉMÉTRIE : /statut et /sante exposent
//      providers: [{name, up, last_status, ok, erreurs, ...}] (serveur only).
//
// Conservé de v2.0.0 (incident P0 502/429, 10.9.2) :
//   - CONTRAT D'ERREUR STRUCTURÉ {"erreur": phrase neutre, "code"} — le détail
//     technique (status/corps upstream, URL, provider) reste dans les LOGS.
//   - Retries exponentiels bornés + jitter, limiteur de concurrence (2 en vol,
//     espacement 250 ms, admission 25 s), cache LRU (60 × TTL 15 min) servi en
//     pause, GET /statut, GET /sante + llm_disponible.
//
// Contrats inchangés : GET /sante, POST /complete, POST /search.
// Aucun CORS (serveur-à-serveur). Aucun détail d'infrastructure ne franchit
// la frontière HTTP : les messages d'erreur sont des phrases neutres.
import ZAI from 'z-ai-web-dev-sdk';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { timingSafeEqual } from 'node:crypto';

const PORT = (() => {
  const n = Number(Bun.env.ATHENA_BRIDGE_PORT);
  return Number.isInteger(n) && n >= 1024 && n <= 65535 ? n : 3015;
})(); // jamais process.env.PORT (3015 par défaut)
const HOSTNAME = '127.0.0.1'; // écoute loopback uniquement (jamais 0.0.0.0)
const VERSION = '2.3.0';

// ---- Sécurité HTTP (jeton partagé optionnel, Origin, tailles) -------------
/* Jeton optionnel : s'il est défini, TOUTES les routes l'exigent (x-athena-token
   ou Authorization: Bearer). ATHENA_BRIDGE_TOKEN prioritaire, sinon
   ATHENA_AGENT_TOKEN (jeton unique du poste). */
const JETON_BRIDGE = (Bun.env.ATHENA_BRIDGE_TOKEN || Bun.env.ATHENA_AGENT_TOKEN || '').trim();
const ORIGINES_AUTORISEES = new Set([
  'https://athena-cyber1.github.io',
  'http://localhost:3000',
  'http://127.0.0.1:3000',
]);
const CORPS_MAX_OCTETS = 1_048_576;       // 1 Mo
const MESSAGES_MAX = 50;
const CONTENU_MSG_MAX = 100_000;
const CONTENU_TOTAL_MAX = 200_000;
const MODELE_MAX_CAR = 200;

// ---- Réglages résilience -------------------------------------------------
const RETRIES_MAX = 8;                    // tours de cascade max (bornés)
const BACKOFF_BASE_MS = 300;              // 300 à 500 (jusqu'à ± 30 % jitter)
const BACKOFF_CAP_MS = 500;
/* Budget global /complete : défaut 45 s, plafond absolu 120 s (effort long ou
   variable d'env), pour rester sous les 150 s du client Next / Python. */
const BUDGET_TOTAL_MS = (() => {
  const n = Number(Bun.env.ATHENA_BRIDGE_BUDGET_MS);
  return Number.isFinite(n) && n > 0 ? Math.min(n, 120_000) : 45_000;
})();
/* v20261005 (effort) : effort high/xhigh/max → budget long plafonné à 120 s. */
const EFFORTS_LONGS = new Set(['high', 'xhigh', 'max']);
const BUDGET_EFFORT_LONG_MS = 120_000;
const TIMEOUT_EFFORT_LONG_MS = 100_000;
/* Modèles NVIDIA qui REFUSENT reasoning_effort (400 vérifié en direct
   2026-10-05 : `bogus` → 400, llama-vision + max → 400) : jamais envoyé,
   on garde le défaut du modèle. */
const NVIDIA_SANS_EFFORT = new Set(['meta/llama-3.2-11b-vision-instruct']);
const CONCURRENCE_MAX = 2;                // appels upstream simultanés
const ESPACEMENT_MIN_MS = 3000;            // entre deux DÉPARTS upstream
const QUEUE_TIMEOUT_MS = 25_000;          // attente max dans la file (bornée par le budget)
const SEUIL_CIRCUIT = 15;                  // échecs consécutifs d'UN provider → pause
const SEUIL_429 = 4;                       // 429 consécutifs d'UN provider → pause
const CIRCUIT_OUVERT_MS = 6_000;
const CACHE_TAILLE = 60;
const CACHE_TTL_MS = 15 * 60_000;

// Provider gratuit sans clé (primaire). Peut être lent → 40 s.
const POLLINATIONS_BASE = 'https://text.pollinations.ai/openai';
const POLLINATIONS_MODEL = 'openai-fast';
const POLLINATIONS_TIMEOUT_MS = 12_000;
const ZAI_TIMEOUT_MS = 45_000;

// ---- v20261004 — provider NVIDIA (OpenAI-compatible) ------------------------
// Côté serveur (Bun), aucun proxy CORS n'est requis : on appelle par défaut
// integrate.api.nvidia.com directement (évite le 403 origin_required du Worker
// Cloudflare). Si ATHENA_NVIDIA_BASE pointe vers le Worker, définir aussi
// ATHENA_PROXY_KEY pour transmettre l'en-tête x-athena-proxy-key.
const NVIDIA_BASE = (Bun.env.ATHENA_NVIDIA_BASE
  ?? 'https://integrate.api.nvidia.com/v1').replace(/\/+$/, '');
const PROXY_KEY = (Bun.env.ATHENA_PROXY_KEY || Bun.env.PROXY_KEY || '').trim();
function headersNvidia(): Record<string, string> {
  return {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${NVIDIA_KEY}`,
    ...(PROXY_KEY ? { 'x-athena-proxy-key': PROXY_KEY } : {}),
  };
}
/* v20261004b (« il utilise tout le temps diffusiongemma ») : le Worker répond
   sur PLUSIEURS modèles (audit en direct 2026-10-04 : 0,9-4,7 s). On les fait
   TOURNER en cascade (auto) et le modèle choisi dans le HUD reste prioritaire
   via modeleDirect. Ordre = fiabilité/latence mesurées. */
const NVIDIA_MODELES = [
  'google/diffusiongemma-26b-a4b-it',
  'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning',
  'nvidia/nemotron-3-ultra-550b-a55b',
  'nvidia/nemotron-3.5-lightning-30b-a3b',
  'meta/muse-glimmer-30b',
  'nvidia/nemotron-3-super-120b-a12b',
  'meta/llama-3.2-11b-vision-instruct',
  'nvidia/ising-calibration-1.5-31b',
];
/* Audit 2026-10-04 : morts côté Worker CF (524/timeout à 15 s) — on ne les
   propose plus et un choix périmé échoue AU LIEU d'attendre 45 s. */
const NVIDIA_MORTS = new Set([
  'moonshotai/kimi-k3',
  'z-ai/glm-5.3',
  'z-ai/glm-5.3-flash',
  'google/gemma-4-31b-it',
]);
const NVIDIA_MODELE = Bun.env.ATHENA_NVIDIA_MODELE ?? NVIDIA_MODELES[0];
let nvidiaTour = 0; // rotation des modèles sains (auto) — anti « toujours le même »
const NVIDIA_TIMEOUT_MS = 45_000;
/* v2.3.0 (sécurité) : la clé NVIDIA vient UNIQUEMENT de l'environnement
   (ATHENA_NVIDIA_KEY). Plus aucune lecture de docs/keys.js (fichier public). */
function cleNvidia(): string {
  return (Bun.env.ATHENA_NVIDIA_KEY || '').trim();
}
const NVIDIA_KEY = cleNvidia();

// ---- Provider OpenRouter (clé serveur ATHENA_OPENROUTER_KEY) ----------------
const OPENROUTER_BASE = (Bun.env.ATHENA_OPENROUTER_BASE
  ?? 'https://openrouter.ai/api/v1').replace(/\/+$/, '');
const OPENROUTER_KEY = (Bun.env.ATHENA_OPENROUTER_KEY || '').trim();
// ---- Mode cassette Record/Replay (harness éval déterministe) ----------------
const CASSETTE_MODE = (Bun.env.ATHENA_BRIDGE_CASSETTE_MODE || '').trim().toLowerCase(); // '' | 'record' | 'replay'
const CASSETTE_FILE = (Bun.env.ATHENA_BRIDGE_CASSETTE_FILE || '').trim();
type EntreeCassette = { texte: string; fin: string | null; provider: string; model: string | null; tool_calls?: unknown[] };
const cassetteData: Map<string, EntreeCassette> = new Map();
if (CASSETTE_FILE && (CASSETTE_MODE === 'record' || CASSETTE_MODE === 'replay')) {
  try {
    if (existsSync(CASSETTE_FILE)) {
      const brut = JSON.parse(readFileSync(CASSETTE_FILE, 'utf8')) as Record<string, EntreeCassette>;
      for (const [k, v] of Object.entries(brut || {})) cassetteData.set(k, v);
    }
  } catch (e) {
    console.warn(`[llm-bridge] lecture cassette impossible : ${e instanceof Error ? e.message : String(e)}`);
  }
}
function sauverCassette(cle: string, entree: EntreeCassette): void {
  if (CASSETTE_MODE !== 'record' || !CASSETTE_FILE) return;
  cassetteData.set(cle, entree);
  try {
    writeFileSync(CASSETTE_FILE, JSON.stringify(Object.fromEntries(cassetteData), null, 2), 'utf8');
  } catch (e) {
    console.warn(`[llm-bridge] écriture cassette impossible : ${e instanceof Error ? e.message : String(e)}`);
  }
}

// ---- Télémétrie EWMA, hedged requests & routage dynamique par intention -----
type RouteIntention = 'fast' | 'reasoning' | 'code' | 'vision';
const ROUTES_INTENTION = new Set<RouteIntention>(['fast', 'reasoning', 'code', 'vision']);
const HEDGE_DELAI_MS = (() => {
  const n = Number(Bun.env.ATHENA_BRIDGE_HEDGE_MS);
  return Number.isFinite(n) && n >= 200 ? Math.min(n, 15_000) : 2_500;
})();
const hedgeStats = { lances: 0, gagnes: 0 };
const ewmaParProvider = new Map<string, { latence_ms: number; n: number; succes: number; echecs: number }>();
function noterLatence(providerId: string, dureeMs: number, ok: boolean): void {
  const prev = ewmaParProvider.get(providerId) ?? { latence_ms: dureeMs, n: 0, succes: 0, echecs: 0 };
  const alpha = 0.25;
  prev.latence_ms = prev.n === 0 ? dureeMs : Math.round(alpha * dureeMs + (1 - alpha) * prev.latence_ms);
  prev.n += 1;
  if (ok) prev.succes += 1;
  else prev.echecs += 1;
  ewmaParProvider.set(providerId, prev);
}
function resoudreModeleParIntention(route: RouteIntention | null): string {
  if (!route) return '';
  if (route === 'vision') {
    return NVIDIA_KEY ? 'nvidia:meta/llama-3.2-11b-vision-instruct' : '';
  }
  if (route === 'reasoning') {
    if (OPENROUTER_KEY) return 'openrouter:nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free';
    if (NVIDIA_KEY) return 'nvidia:nvidia/nemotron-3-nano-omni-30b-a3b-reasoning';
    return '';
  }
  if (route === 'code') {
    if (OPENROUTER_KEY) return 'openrouter:qwen/qwen3.8-27b:free';
    if (NVIDIA_KEY) return 'nvidia:nvidia/nemotron-3-super-120b-a12b';
    return '';
  }
  if (route === 'fast') {
    if (NVIDIA_KEY) return 'nvidia:google/diffusiongemma-26b-a4b-it';
    if (OPENROUTER_KEY) return 'openrouter:z-ai/glm-5.2:free';
    return `pollinations:${POLLINATIONS_MODEL}`;
  }
  return '';
}
const OPENROUTER_TIMEOUT_MS = 60_000;
const OPENROUTER_MODELES = [
  'z-ai/glm-5.2:free',
  'google/gemma-4-31b-it:free',
  'qwen/qwen3.8-27b:free',
  'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free',
  'nvidia/nemotron-3-ultra-550b-a55b:free',
];
let openrouterTour = 0;
function headersOpenRouter(): Record<string, string> {
  return {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${OPENROUTER_KEY}`,
    'HTTP-Referer': 'https://athena-cyber1.github.io/Athena/',
    'X-Title': 'Athena',
  };
}
// v1.2 (anti-bâclage, item 14) : délai d'appel LOCAL configurable — les CPU
// lents/quantifiés dépassent 55 s sans recompiler :
// ATHENA_LOCAL_TIMEOUT_MS=120000. (Le streaming + délai d'inactivité reste
// l'alternative si un serveur local ne répond qu'en JSON lent.)
const LOCAL_TIMEOUT_MS = (() => {
  const n = Number(Bun.env.ATHENA_LOCAL_TIMEOUT_MS);
  return Number.isFinite(n) && n > 0 ? Math.min(n, 600_000) : 55_000;
})();

// ---- HUD modèles (v2.2.0) ---------------------------------------------------
type ModeleInfo = { id: string; name: string; provider: string; active: boolean; local: boolean; up: boolean };

// Endpoints locaux OpenAI-compatible (best-effort, détectés au démarrage +
// rafraîchissement manuel). AUCUN timeout long : si absent → ignoré.
const LOCAUX: Record<string, string> = {
  ollama: 'http://127.0.0.1:11434',      // /api/tags (natif) + /v1 (compatible)
  lmstudio: 'http://127.0.0.1:1234',     // /v1/models
  llamacpp: 'http://127.0.0.1:8080',     // /v1/models
};
const SCAN_LOCAL_TIMEOUT_MS = 1_500;
const SCAN_LOCAL_PERIODE_MS = 60_000;   // ré-scan auto au plus toutes les 60 s

// Catalogue pollinations (cache 10 min — la liste évolue lentement).
const CATALOGUE_TTL_MS = 10 * 60_000;
let cataloguePollinations: { ids: string[]; ts: number } = { ids: [], ts: 0 };
const MODELES_POLLINATIONS_MAX = 8;

// Locaux détectés : genre → ts de détection (up = présent).
const locauxDetectes: Map<string, { base: string; ts: number }> = new Map();

// ---- Registre providers (ordre = priorité de cascade) ----------------------
type KindProvider = 'pollinations' | 'zai' | 'nvidia' | 'openrouter';
type Provider = {
  id: string;
  kind: KindProvider;
  model?: string;
  bucket: string;   // quota partagé (un 429 skip les autres du même bucket/tour)
  timeout_ms: number;
};
const PROVIDERS: Provider[] = [
  // v20261004 : nvidia D'ABORD — pollinations est passé en 402/503 quasi
  // permanent et ouvrait le circuit du côté sidecar.
  // v20261004b : pas de `model` fixe ici → appelNvidia fait TOURNER
  // NVIDIA_MODELES (auto) ; un modèle choisi dans le HUD passe par modeleDirect
  // et n'atteint jamais cette branche.
  ...(NVIDIA_KEY ? [{ id: 'nvidia-diffusion', kind: 'nvidia' as KindProvider, bucket: 'nvidia', timeout_ms: NVIDIA_TIMEOUT_MS }] : []),
  ...(OPENROUTER_KEY ? [{ id: 'openrouter', kind: 'openrouter' as KindProvider, bucket: 'openrouter', timeout_ms: OPENROUTER_TIMEOUT_MS }] : []),
  { id: 'pollinations', kind: 'pollinations', model: POLLINATIONS_MODEL, bucket: 'pollinations', timeout_ms: POLLINATIONS_TIMEOUT_MS },
  { id: 'zai-principal', kind: 'zai', bucket: 'zai', timeout_ms: ZAI_TIMEOUT_MS },                       // modèle par défaut du token
  { id: 'zai-alternatif', kind: 'zai', model: 'glm-4.5-air', bucket: 'zai', timeout_ms: ZAI_TIMEOUT_MS }, // secours (autre chemin modèle)
];

// ---- Types ------------------------------------------------------------------
type Role = 'system' | 'user' | 'assistant';
type Message = { role: Role; content: string };

// Codes d'erreur STABLES (le sidecar les utilise pour sa télémétrie, jamais
// pour l'affichage utilisateur — il a ses propres libellés neutres).
const CODE = {
  RATE_LIMITED: 'RATE_LIMITED',
  TIMEOUT: 'TIMEOUT',
  UPSTREAM_ERREUR: 'UPSTREAM_ERREUR',
  CIRCUIT_OUVERT: 'CIRCUIT_OUVERT',
  QUEUE_SATUREE: 'QUEUE_SATUREE',
  REQUETE_INVALIDE: 'REQUETE_INVALIDE',
  CACHE_SERVI: 'CACHE_SERVI',
  AUCUN_PROVIDER: 'AUCUN_PROVIDER',
} as const;

// Phrases neutres OBLIGATOIRES (jamais de status/corps/provider dedans).
const MESSAGES_NEUTRES: Record<string, string> = {
  [CODE.RATE_LIMITED]: 'Le modèle de langue est momentanément saturé.',
  [CODE.TIMEOUT]: 'Le modèle de langue a mis trop de temps à répondre.',
  [CODE.UPSTREAM_ERREUR]: 'Le modèle de langue est momentanément indisponible.',
  [CODE.CIRCUIT_OUVERT]: 'Le modèle de langue est momentanément en pause (surchargé).',
  [CODE.QUEUE_SATUREE]: 'Le modèle de langue reçoit trop de demandes pour le moment.',
  [CODE.REQUETE_INVALIDE]: 'Requête invalide pour le modèle de langue.',
  [CODE.AUCUN_PROVIDER]: 'Le modèle de langue est momentanément indisponible.',
  [CODE.CACHE_SERVI]: '', // jamais utilisé comme erreur
};

// ---- Découverte des modèles (cloud + locaux) -------------------------------
async function chargerCataloguePollinations(force = false): Promise<string[]> {
  const frais = Date.now() - cataloguePollinations.ts < CATALOGUE_TTL_MS;
  if (!force && frais && cataloguePollinations.ids.length > 0) return cataloguePollinations.ids;
  try {
    const r = await fetch(`${POLLINATIONS_BASE}/models`, { signal: AbortSignal.timeout(5_000) });
    if (r.ok) {
      const d = (await r.json()) as { data?: Array<{ id?: string }> };
      const ids = (Array.isArray(d?.data) ? d.data : [])
        .map((m) => (typeof m?.id === 'string' ? m.id : ''))
        .filter((s) => s.length > 0);
      // openai-fast GARANTI (primaire), puis le reste du catalogue, borné.
      const uniques = [POLLINATIONS_MODEL, ...ids.filter((i) => i !== POLLINATIONS_MODEL)];
      cataloguePollinations = { ids: Array.from(new Set(uniques)).slice(0, MODELES_POLLINATIONS_MAX), ts: Date.now() };
    }
  } catch {
    // Catalogue indisponible : on garde l'ancien cache, sinon le primaire seul.
    if (cataloguePollinations.ids.length === 0) {
      cataloguePollinations = { ids: [POLLINATIONS_MODEL], ts: Date.now() };
    }
  }
  return cataloguePollinations.ids;
}

/* v2.3.0 : UN SEUL scan des serveurs locaux (avant : deux fonctions
   séquentielles qui refaisaient les mêmes fetch jusqu'à 4,5 s ×2). Les trois
   sondes partent en parallèle (Promise.all), résultat mis en cache avec TTL,
   et un scan concurrent n'est jamais dupliqué (promesse partagée). */
let itemsLocaux: ModeleInfo[] = [];
let dernierScanLocal = 0;
let scanLocalEnCours: Promise<void> | null = null;

async function scannerLocaux(force = false): Promise<void> {
  if (!force && dernierScanLocal > 0 && Date.now() - dernierScanLocal < SCAN_LOCAL_PERIODE_MS) return;
  if (scanLocalEnCours) return scanLocalEnCours;
  scanLocalEnCours = (async () => {
    const resultats = await Promise.all(
      Object.entries(LOCAUX).map(async ([genre, base]) => {
        try {
          const chemin = genre === 'ollama' ? '/api/tags' : '/v1/models';
          const r = await fetch(`${base}${chemin}`, { signal: AbortSignal.timeout(SCAN_LOCAL_TIMEOUT_MS) });
          if (!r.ok) return { genre, base, noms: [] as string[] };
          const d = (await r.json()) as { models?: Array<{ name?: string }>; data?: Array<{ id?: string }> };
          const noms =
            genre === 'ollama'
              ? (Array.isArray(d?.models) ? d.models : []).map((m) => (typeof m?.name === 'string' ? m.name : ''))
              : (Array.isArray(d?.data) ? d.data : []).map((m) => (typeof m?.id === 'string' ? m.id : ''));
          return { genre, base, noms: noms.filter((n) => n.length > 0) };
        } catch {
          return { genre, base, noms: [] as string[] }; // silencieux : absent = pas de section locale
        }
      }),
    );
    locauxDetectes.clear();
    const sortie: ModeleInfo[] = [];
    const ts = Date.now();
    for (const { genre, base, noms } of resultats) {
      if (noms.length === 0) continue;
      locauxDetectes.set(genre, { base, ts });
      for (const nom of noms) {
        sortie.push({ id: `${genre}:${nom}`, name: nom, provider: genre, active: false, local: true, up: true });
      }
    }
    itemsLocaux = sortie;
    dernierScanLocal = ts;
  })().finally(() => {
    scanLocalEnCours = null;
  });
  return scanLocalEnCours;
}

function listeModeles(): ModeleInfo[] {
  const sortie: ModeleInfo[] = [];
  // Cloud — pollinations (catalogue dynamique, le primaire est "actif")
  const ids = cataloguePollinations.ids.length > 0 ? cataloguePollinations.ids : [POLLINATIONS_MODEL];
  // Lecture SEULE de l'état des circuits (disponible() ne mute jamais).
  const pollUp = circuits.get('pollinations')!.disponible();
  for (const id of ids) {
    sortie.push({
      id: `pollinations:${id}`,
      name: id,
      provider: 'pollinations',
      active: id === POLLINATIONS_MODEL,
      local: false,
      up: pollUp,
    });
  }
  // Cloud — nvidia (proxy Worker CF, v20261004) : TOUT le pool sain (v20261004b)
  // pour que le HUD propose plusieurs modèles réellement honorés.
  const pn = PROVIDERS.find((p) => p.kind === 'nvidia');
  if (pn) {
    const up = circuits.get(pn.id)!.disponible();
    for (const m of NVIDIA_MODELES) {
      sortie.push({
        id: `nvidia:${m}`,
        name: `${m.split('/').pop()} · nvidia`,
        provider: 'nvidia',
        active: false,
        local: false,
        up,
      });
    }
  }
  // Cloud — openrouter (clé serveur ATHENA_OPENROUTER_KEY)
  const por = PROVIDERS.find((p) => p.kind === 'openrouter');
  if (por) {
    const up = circuits.get(por.id)!.disponible();
    for (const m of OPENROUTER_MODELES) {
      sortie.push({
        id: `openrouter:${m}`,
        name: `${m.split('/').pop()} · openrouter`,
        provider: 'openrouter',
        active: false,
        local: false,
        up,
      });
    }
  }
  // Cloud — zai
  for (const p of PROVIDERS) {
    if (p.kind !== 'zai') continue;
    sortie.push({
      id: p.id,
      name: p.model ?? p.id,
      provider: p.id,
      active: false,
      local: false,
      up: circuits.get(p.id)!.disponible(),
    });
  }
  return sortie;
}

async function tousLesModeles(force = false): Promise<ModeleInfo[]> {
  await Promise.all([chargerCataloguePollinations(force), scannerLocaux(force)]);
  return [...listeModeles(), ...itemsLocaux];
}

// ---- Instance SDK (une seule, paresseuse) -----------------------------------
let zaiPromise: ReturnType<typeof ZAI.create> | null = null;
function getZai(): ReturnType<typeof ZAI.create> {
  if (!zaiPromise) zaiPromise = ZAI.create();
  return zaiPromise;
}

// ---- Utilitaires -------------------------------------------------------------
function avecDelai<T>(tache: Promise<T>, delai_ms: number): Promise<T> {
  let minuteur: ReturnType<typeof setTimeout> | undefined;
  const garde = new Promise<never>((_res, rejeter) => {
    minuteur = setTimeout(() => rejeter(new Error(`Timeout après ${delai_ms} ms`)), delai_ms);
  });
  return Promise.race([tache, garde]).finally(() => {
    if (minuteur) clearTimeout(minuteur);
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function delaiBackoff(tentative: number): number {
  const base = Math.min(BACKOFF_BASE_MS * Math.pow(2.4, tentative), BACKOFF_CAP_MS);
  const jitter = 0.7 + Math.random() * 0.6; // ± 30 %
  return Math.round(base * jitter);
}

/* v2.3.0 : respecte Retry-After / X-RateLimit-Reset, plafonné à 30 s. */
function retryAfterMs(headers: Headers): number | undefined {
  const candidats: number[] = [];
  const ra = headers.get('retry-after');
  if (ra) {
    const n = Number(ra);
    if (Number.isFinite(n)) candidats.push(n * 1000);
    else {
      const d = Date.parse(ra);
      if (Number.isFinite(d)) candidats.push(d - Date.now());
    }
  }
  const rst = headers.get('x-ratelimit-reset');
  if (rst) {
    const n = Number(rst);
    if (Number.isFinite(n)) candidats.push(n > 1e12 ? n - Date.now() : n * 1000);
  }
  if (candidats.length === 0) return undefined;
  const ms = Math.min(...candidats);
  return Math.max(0, Math.min(ms, 30_000));
}

function json(donnees: unknown, statut = 200): Response {
  return new Response(JSON.stringify(donnees), {
    status: statut,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
}

function reponseErreur(code: string, statutHttp: number, detailLog: string, chemin: string): Response {
  // Le détail technique reste STRICTEMENT dans les logs du bridge.
  console.error(`[llm-bridge] ${chemin} échec (${code}) : ${detailLog}`);
  return json({ erreur: MESSAGES_NEUTRES[code] ?? 'Le modèle de langue est momentanément indisponible.', code }, statutHttp);
}

/* ---- v2.3.0 : garde d'authentification / origine / corps ---- */
function jetonValide(requete: Request): boolean {
  if (!JETON_BRIDGE) return true; // jeton optionnel si non configuré
  const attendu = Buffer.from(JETON_BRIDGE, 'utf8');
  const candidats: string[] = [];
  const x = String(requete.headers.get('x-athena-token') || '').trim();
  if (x) candidats.push(x);
  const auth = String(requete.headers.get('authorization') || '').trim();
  if (auth) candidats.push(/^bearer\s+/i.test(auth) ? auth.replace(/^bearer\s+/i, '').trim() : auth);
  for (const c of candidats) {
    const recu = Buffer.from(c, 'utf8');
    if (recu.length === attendu.length) {
      try {
        if (timingSafeEqual(recu, attendu)) return true;
      } catch { /* ignore */ }
    }
  }
  return false;
}

function origineRefusee(requete: Request): boolean {
  const origin = requete.headers.get('origin');
  const sfs = (requete.headers.get('sec-fetch-site') || '').trim().toLowerCase();
  if (origin) return !ORIGINES_AUTORISEES.has(origin);
  /* Sans Origin : refuser ce qu'un navigateur cross-site annonce clairement. */
  if (sfs && sfs !== 'same-origin' && sfs !== 'none') return true;
  return false;
}

type LectureJson = { ok: true; valeur: Record<string, unknown> } | { ok: false; statut: number; detail: string };

async function lireJsonLimite(requete: Request, maxOctets: number): Promise<LectureJson> {
  const declare = Number(requete.headers.get('content-length') || 0);
  if (Number.isFinite(declare) && declare > maxOctets) {
    return { ok: false, statut: 413, detail: `corps trop volumineux (${declare} > ${maxOctets})` };
  }
  const ct = (requete.headers.get('content-type') || '').toLowerCase();
  if (!ct.startsWith('application/json')) {
    return { ok: false, statut: 415, detail: 'Content-Type application/json obligatoire' };
  }
  let brut: ArrayBuffer;
  try {
    brut = await requete.arrayBuffer();
  } catch {
    return { ok: false, statut: 400, detail: 'corps illisible' };
  }
  if (brut.byteLength > maxOctets) {
    return { ok: false, statut: 413, detail: `corps trop volumineux (${brut.byteLength} > ${maxOctets})` };
  }
  try {
    const valeur = JSON.parse(new TextDecoder().decode(brut)) as unknown;
    if (!valeur || typeof valeur !== 'object' || Array.isArray(valeur)) {
      return { ok: false, statut: 400, detail: 'objet JSON attendu' };
    }
    return { ok: true, valeur: valeur as Record<string, unknown> };
  } catch {
    return { ok: false, statut: 400, detail: 'corps JSON illisible' };
  }
}

function estMessageValide(m: unknown): m is Message {
  if (!m || typeof m !== 'object') return false;
  const msg = m as Record<string, unknown>;
  return (
    (msg.role === 'system' || msg.role === 'user' || msg.role === 'assistant') &&
    typeof msg.content === 'string'
  );
}

/* v2.3.0 : validation stricte — renvoie un motif de refus ou null. */
function validerMessages(messages: unknown): string | null {
  if (!Array.isArray(messages)) return 'messages doit être un tableau';
  if (messages.length < 1 || messages.length > MESSAGES_MAX) return `messages : 1 à ${MESSAGES_MAX} éléments`;
  let total = 0;
  for (const m of messages) {
    if (!estMessageValide(m)) return 'message invalide (role/contenu)';
    if (m.content.length > CONTENU_MSG_MAX) return 'contenu de message trop long';
    total += m.content.length;
  }
  if (total > CONTENU_TOTAL_MAX) return 'contenu total des messages trop long';
  return null;
}

const RE_MODELE_CLOUD = /^(auto|zai-principal|zai-alternatif|pollinations:[A-Za-z0-9._:\/-]{1,120}|nvidia:[A-Za-z0-9._:\/-]{1,120}|(ollama|lmstudio|llamacpp):[A-Za-z0-9._:\/-]{1,160})$/;
function modeleValide(m: unknown): boolean {
  if (m === undefined || m === null || m === '') return true;
  if (typeof m !== 'string') return false;
  const v = m.trim();
  if (v.length === 0 || v.length > MODELE_MAX_CAR) return false;
  return RE_MODELE_CLOUD.test(v);
}

function cleCache(modele: string, messages: Message[], temperature: number, max_tokens: number, effort: string = ''): string {
  // v2.3.0 : le MODÈLE (direct ou 'auto') fait partie de la clé — deux modèles
  // différents (ou direct vs auto) ne partagent JAMAIS la même réponse.
  // L'effort aussi (déjà en v2.2).
  return JSON.stringify([modele, messages, temperature, max_tokens, effort]);
}

// ---- Limiteur de concurrence (sémaphore FIFO + espacement) --------------------
class Limiteur {
  private enVol = 0;
  private file: Array<() => void> = [];
  private dernierDepart = 0;

  /* v2.3.0 : réservation ATOMIQUE du slot — enVol est incrémenté AVANT tout
     await (ou le slot est transféré directement par relacher()). L'attente
     d'espacement se fait DANS le slot et est bornée par le budget restant
     (budgetRestantMs). */
  async acquerir(budgetRestantMs?: number): Promise<boolean> {
    const budget = budgetRestantMs === undefined ? Number.POSITIVE_INFINITY : Math.max(0, budgetRestantMs);
    const echeance = Date.now() + Math.min(QUEUE_TIMEOUT_MS, budget);
    if (this.enVol < CONCURRENCE_MAX) {
      this.enVol += 1;
    } else {
      const delai = echeance - Date.now();
      if (delai <= 0) return false;
      const place = await new Promise<boolean>((resoudre) => {
        let fini = false;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const entree = () => {
          if (fini) return;
          fini = true;
          if (timer) clearTimeout(timer);
          resoudre(true);
        };
        this.file.push(entree);
        timer = setTimeout(() => {
          if (fini) return;
          fini = true;
          const idx = this.file.indexOf(entree);
          if (idx >= 0) this.file.splice(idx, 1);
          resoudre(false);
        }, delai);
      });
      if (!place) return false;
      /* slot transféré par relacher() : enVol compte déjà ce slot */
    }
    // Espacement minimum entre départs (anti-rafale), dans le slot.
    const reste = this.dernierDepart + ESPACEMENT_MIN_MS - Date.now();
    if (reste > 0) {
      const marge = echeance - Date.now();
      if (marge <= 0 || reste > marge) {
        this.relacher();
        return false;
      }
      await sleep(reste);
    }
    this.dernierDepart = Date.now();
    return true;
  }

  relacher(): void {
    const suivant = this.file.shift();
    if (suivant) {
      suivant(); // transfert direct du slot : enVol inchangé
      return;
    }
    this.enVol = Math.max(0, this.enVol - 1);
  }
}
const limiteur = new Limiteur();

// ---- Circuit-breaker PAR PROVIDER ----------------------------------------------
class Circuit {
  etat: 'FERME' | 'OUVERT' | 'DEMI_OUVERT' = 'FERME';
  echecsConsecutifs = 0;
  echecs429Consecutifs = 0;
  ouvertDepuis = 0;
  sondeEnCours = false;

  /* --- LECTURE SEULE (télémétrie, /sante, /statut, /modeles) : ne mute
     JAMAIS l'état, même quand la pause est écoulée. --- */
  etatLecture(): 'FERME' | 'OUVERT' | 'DEMI_OUVERT' {
    if (this.etat === 'OUVERT' && Date.now() - this.ouvertDepuis >= CIRCUIT_OUVERT_MS) return 'DEMI_OUVERT';
    return this.etat;
  }

  disponible(): boolean {
    if (this.etat === 'FERME') return true;
    if (this.etat === 'OUVERT') return Date.now() - this.ouvertDepuis >= CIRCUIT_OUVERT_MS;
    return !this.sondeEnCours; // DEMI_OUVERT : sonde unique
  }

  /* --- CHEMINS D'APPEL uniquement : transitions d'état + sonde unique --- */
  tenterSonde(): boolean {
    if (this.etat === 'FERME') return true;
    if (this.etat === 'OUVERT') {
      if (Date.now() - this.ouvertDepuis >= CIRCUIT_OUVERT_MS) {
        this.etat = 'DEMI_OUVERT';
        this.sondeEnCours = true; // une seule sonde à la fois
        return true;
      }
      return false;
    }
    if (this.sondeEnCours) return false;
    this.sondeEnCours = true;
    return true;
  }

  /* Relâche une sonde réservée mais finalement non appelée (file saturée,
     budget épuisé) sans pénaliser le provider. */
  annulerSonde(): void {
    this.sondeEnCours = false;
  }

  succes(): void {
    this.echecsConsecutifs = 0;
    this.echecs429Consecutifs = 0;
    this.sondeEnCours = false;
    this.etat = 'FERME';
  }

  echec(est429 = false): void {
    this.echecsConsecutifs += 1;
    if (est429) this.echecs429Consecutifs += 1;
    else this.echecs429Consecutifs = 0;
    this.sondeEnCours = false;
    if (this.etat === 'DEMI_OUVERT' || this.echecsConsecutifs >= SEUIL_CIRCUIT || this.echecs429Consecutifs >= SEUIL_429) {
      this.etat = 'OUVERT';
      this.ouvertDepuis = Date.now();
      console.warn(`[llm-bridge] circuit OUVERT pour un provider (${this.echecsConsecutifs} échecs, ${this.echecs429Consecutifs} 429 consécutifs, ré-essai dans ${CIRCUIT_OUVERT_MS / 1000}s)`);
    }
  }
}
const circuits: Map<string, Circuit> = new Map();
for (const p of PROVIDERS) circuits.set(p.id, new Circuit());
/* Circuit dédié /search (zai.web_search) : indépendant de la cascade chat. */
const circuitSearch = new Circuit();
const statsSearch = { ok: 0, erreurs: 0, dernier_statut: 'jamais_appelé', dernier_ts: 0 };
/* ZAI exige un fichier .z-ai-config (projet / home / /etc) : sans lui, chaque
   appel échoue en 1 ms. Détecté une fois puis re-vérifié toutes les 30 s pour
   ne pas gaspiller des tours de cascade sur un provider structurellement mort. */
let zaiConfigOk: boolean | null = null;
let zaiConfigTs = 0;
function zaiDisponible(): boolean {
  const maintenant = Date.now();
  if (zaiConfigOk !== null && maintenant - zaiConfigTs < 30_000) return zaiConfigOk;
  const candidats = [join(process.cwd(), '.z-ai-config'), join(homedir(), '.z-ai-config'), '/etc/.z-ai-config'];
  zaiConfigOk = candidats.some((p) => {
    try {
      return existsSync(p);
    } catch {
      return false;
    }
  });
  zaiConfigTs = maintenant;
  return zaiConfigOk;
}
/* v2.3.0 : toutes ces lectures sont SANS effet de bord (disponible() /
   etatLecture() ne mutent jamais le circuit). */
function providerStructurel(p: Provider): boolean {
  if (p.kind === 'zai') return zaiDisponible();
  if (p.kind === 'nvidia') return Boolean(NVIDIA_KEY);
  if (p.kind === 'openrouter') return Boolean(OPENROUTER_KEY);
  return true;
}
function unProviderActif(): boolean {
  return PROVIDERS.some((p) => providerStructurel(p) && circuits.get(p.id)!.disponible());
}
/* Disponibilité STRUCTURELLE (au moins un provider utilisable existe, circuit
   ouvert ou non). Exposée séparément dans /sante et /statut. */
function peutServir(): boolean {
  return PROVIDERS.some((p) => providerStructurel(p));
}
/* llm_disponible (lu par engine.py qui court-circuite si false) : true
   seulement si un provider est structurellement disponible ET qu'au moins un
   circuit est fermé / demi-ouvert (donc une sonde peut aboutir). */
function llmDisponible(): boolean {
  return peutServir() && unProviderActif();
}
/* Temps avant la prochaine sonde d'un circuit ouvert (0 s'il en reste un
   disponible). Sert à ATTENDRE la réouverture plutôt que de refuser d'un
   bloc « tous les providers en pause ». */
function attendreProchaineSonde(): number {
  let min = 0;
  for (const p of PROVIDERS) {
    if (!providerStructurel(p)) continue;
    const c = circuits.get(p.id)!;
    if (c.etatLecture() !== 'OUVERT') return 0;
    const reste = c.ouvertDepuis + CIRCUIT_OUVERT_MS - Date.now();
    if (reste <= 0) return 0;
    if (min === 0 || reste < min) min = reste;
  }
  return min;
}

// ---- Télémétrie par provider + globale ----------------------------------------
type StatsProvider = {
  ok: number;
  erreurs: number;
  dernier_statut: string; // 'ok' | code d'erreur
  dernier_ts: number;
};
const statsParProvider: Map<string, StatsProvider> = new Map();
for (const p of PROVIDERS) {
  statsParProvider.set(p.id, { ok: 0, erreurs: 0, dernier_statut: 'jamais_appelé', dernier_ts: 0 });
}

function noterSucces(provider: string): void {
  circuits.get(provider)?.succes();
  const s = statsParProvider.get(provider);
  if (s) {
    s.ok += 1;
    s.dernier_statut = 'ok';
    s.dernier_ts = Date.now();
  }
}

function noterEchec(provider: string, code: string): void {
  /* v2.3.0 : les 429 consécutifs comptent aussi (SEUIL_429) et peuvent ouvrir
     le circuit ; un succès remet les deux compteurs à zéro. */
  circuits.get(provider)?.echec(code === CODE.RATE_LIMITED);
  const s = statsParProvider.get(provider);
  if (s) {
    s.erreurs += 1;
    s.dernier_statut = code;
    s.dernier_ts = Date.now();
  }
}

const compteurs = {
  complete_ok: 0,
  complete_rate_limited: 0,
  complete_timeout: 0,
  complete_erreur: 0,
  complete_circuit_ouvert: 0,
  complete_cache_servi: 0,
  retries_effectues: 0,
  search_ok: 0,
  search_echec: 0,
  dernier_succes_ts: 0 as number,
  derniere_erreur_ts: 0 as number,
  derniere_erreur_code: '' as string,
  dernier_provider_succes: '' as string,
  // P0 (audit fainéant) : effort de raisonnement reçu sur /complete.
  // `dernier_effort` = DERNIER effort réellement TRANSMIS (non écrasé par les
  // appels internes sans effort, ex. le juge déterministe 0.1/520) ;
  // `dernier_effort_appel` = effort du TOUT dernier appel (brut, '' si absent).
  dernier_effort: '' as string,
  dernier_effort_appel: '' as string,
};

// ---- Appel provider POLLINATIONS (une tentative) --------------------------------
async function appelPollinations(
  messages: Message[],
  temperature: number,
  max_tokens: number,
  timeout_ms: number,
  modele: string = POLLINATIONS_MODEL,
): Promise<{ ok: true; texte: string; fin: string | null } | { ok: false; code: string; detail: string; retry_after_ms?: number }> {
  try {
    const reponse = await fetch(`${POLLINATIONS_BASE}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: modele, messages, max_tokens }),
      signal: AbortSignal.timeout(Math.max(500, Math.floor(timeout_ms))),
    });
    if (reponse.status === 429) {
      return { ok: false, code: CODE.RATE_LIMITED, detail: 'pollinations : rate-limit', retry_after_ms: retryAfterMs(reponse.headers) };
    }
    if (!reponse.ok) {
      return { ok: false, code: CODE.UPSTREAM_ERREUR, detail: `pollinations : statut ${reponse.status}` };
    }
    const data = (await reponse.json()) as {
      choices?: Array<{ message?: { content?: string }; finish_reason?: string }>;
    };
    const texte = data?.choices?.[0]?.message?.content ?? '';
    // v1.2 (anti-bâclage, item 9) : motif de fin remonté (length = tronquée).
    const fin = data?.choices?.[0]?.finish_reason ?? null;
    if (typeof texte !== 'string' || texte.trim().length === 0) {
      return { ok: false, code: CODE.UPSTREAM_ERREUR, detail: 'pollinations : réponse vide' };
    }
    return { ok: true, texte, fin };
  } catch (e: unknown) {
    const brut = e instanceof Error ? e.message : String(e);
    if (/abort|timeout/i.test(brut)) {
      return { ok: false, code: CODE.TIMEOUT, detail: `pollinations : timeout ${timeout_ms} ms` };
    }
    return { ok: false, code: CODE.UPSTREAM_ERREUR, detail: `pollinations : ${brut.slice(0, 200)}` };
  }
}

/* Le catalogue pollinations porte plusieurs modèles : un 502 « par modèle »
   ne doit pas couler la requête. On essaie le primaire puis 2 modèles du
   catalogue (les 429/timeout restent reportés : changer de modèle n'aide
   pas au quota). */
async function appelPollinationsAvecModeles(
  messages: Message[],
  temperature: number,
  max_tokens: number,
  timeout_ms: number,
): Promise<{ ok: true; texte: string; fin: string | null } | { ok: false; code: string; detail: string; retry_after_ms?: number }> {
  const catalogue = await chargerCataloguePollinations();
  const essais = Array.from(new Set([POLLINATIONS_MODEL, ...catalogue])).slice(0, 3);
  let dernier: { ok: false; code: string; detail: string; retry_after_ms?: number } = {
    ok: false,
    code: CODE.UPSTREAM_ERREUR,
    detail: 'pollinations : aucun modele tentable',
  };
  for (const modele of essais) {
    const r = await appelPollinations(messages, temperature, max_tokens, timeout_ms, modele);
    if (r.ok) return r;
    if (r.code === CODE.RATE_LIMITED || r.code === CODE.TIMEOUT) return r;
    dernier = r;
  }
  return dernier;
}

// ---- Appel provider ZAI (une tentative) ------------------------------------------
// ---- v20261004 — Appel NVIDIA via le proxy Worker (OpenAI-compatible) ---------
async function appelNvidia(
  provider: Provider,
  messages: Message[],
  temperature: number,
  max_tokens: number,
  effort: string | null = null,
  timeoutBorneMs?: number,
  tools?: unknown[],
  tool_choice?: unknown,
  signalExt?: AbortSignal,
): Promise<{ ok: true; texte: string; fin: string | null; model: string; tool_calls?: unknown[] } | { ok: false; code: string; detail: string; retry_after_ms?: number }> {
  if (!NVIDIA_KEY) {
    return { ok: false, code: CODE.UPSTREAM_ERREUR, detail: `${provider.id} : clé NVIDIA absente` };
  }
  /* v20261004b : modèle imposé (modeleDirect) ou ROTATION entre les modèles
     sains — l'auto ne renvoie plus « tout le temps diffusiongemma ». */
  const modele = provider.model ?? NVIDIA_MODELES[nvidiaTour++ % NVIDIA_MODELES.length];
  // P0 (audit fainéant) : effort du HUD (low/medium/high/xhigh/max) →
  // reasoning_effort NVIDIA. Valeur absente/invalide → jamais envoyée
  // (on garde le défaut du modèle). Clé métier = reasoning_effort.
  const effortValide = effort && ['low', 'medium', 'high', 'xhigh', 'max'].includes(effort) ? effort : null;
  // v20261005 : effort long → attente amont à la hauteur (TTFB raisonné
  // 40-46 s mesuré, borne shim 150 s en max) ; effort bas : 45 s inchangé.
  const timeoutBase = effortValide && EFFORTS_LONGS.has(effortValide)
    ? Math.max(provider.timeout_ms, TIMEOUT_EFFORT_LONG_MS)
    : provider.timeout_ms;
  const timeoutMs = timeoutBorneMs !== undefined ? Math.max(500, Math.min(timeoutBase, timeoutBorneMs)) : timeoutBase;
  // v20261005 : certains modèles NVIDIA renvoient 400 sur reasoning_effort —
  // jamais envoyé pour eux (voir NVIDIA_SANS_EFFORT).
  const envoieEffort = Boolean(effortValide) && !NVIDIA_SANS_EFFORT.has(modele);
  try {
    const reponse = await fetch(`${NVIDIA_BASE}/chat/completions`, {
      method: 'POST',
      headers: headersNvidia(),
      body: JSON.stringify({
        model: modele,
        messages,
        max_tokens: Math.min(max_tokens, 32_768),
        stream: false,
        ...(envoieEffort ? { reasoning_effort: effortValide } : {}),
        ...(Array.isArray(tools) && tools.length > 0 ? { tools } : {}),
        ...(tool_choice !== undefined ? { tool_choice } : {}),
      }),
      signal: signalAvecDelai(timeoutMs, signalExt),
    });
    if (!reponse.ok) {
      const code = reponse.status === 429 ? CODE.RATE_LIMITED
        : reponse.status >= 500 || reponse.status === 524 ? CODE.TIMEOUT
        : CODE.UPSTREAM_ERREUR;
      console.error(`[llm-bridge] nvidia(${modele}) HTTP ${reponse.status} effort=${effortValide ?? '-'}`);
      return {
        ok: false,
        code,
        detail: `${provider.id}(${modele}) : HTTP ${reponse.status}`,
        ...(reponse.status === 429 ? { retry_after_ms: retryAfterMs(reponse.headers) } : {}),
      };
    }
    const data = (await reponse.json()) as {
      choices?: Array<{ message?: { content?: string; tool_calls?: unknown[] }; finish_reason?: string }>;
    };
    const msg = data?.choices?.[0]?.message;
    const texte = msg?.content ?? '';
    const tool_calls = Array.isArray(msg?.tool_calls) && msg.tool_calls.length > 0 ? msg.tool_calls : undefined;
    const fin = data?.choices?.[0]?.finish_reason ?? null;
    if ((typeof texte !== 'string' || texte.trim().length === 0) && !tool_calls) {
      return { ok: false, code: CODE.UPSTREAM_ERREUR, detail: `${provider.id}(${modele}) : réponse vide` };
    }
    return { ok: true, texte: typeof texte === 'string' ? texte : '', fin, model: modele, ...(tool_calls ? { tool_calls } : {}) };
  } catch (e: unknown) {
    const brut = e instanceof Error ? e.message : String(e);
    if (/abort|timeout/i.test(brut)) {
      console.error(`[llm-bridge] nvidia(${modele}) timeout/abort : ${brut.slice(0, 160)}`);
      return { ok: false, code: CODE.TIMEOUT, detail: `${provider.id}(${modele}) : timeout ${timeoutMs} ms` };
    }
    console.error(`[llm-bridge] nvidia(${modele}) erreur : ${brut.slice(0, 200)}`);
    return { ok: false, code: CODE.UPSTREAM_ERREUR, detail: `${provider.id}(${modele}) : ${brut.slice(0, 200)}` };
  }
}

async function appelOpenRouter(
  provider: Provider,
  messages: Message[],
  temperature: number,
  max_tokens: number,
  effort: string | null = null,
  timeoutBorneMs?: number,
  tools?: unknown[],
  tool_choice?: unknown,
  signalExt?: AbortSignal,
): Promise<{ ok: true; texte: string; fin: string | null; model: string; tool_calls?: unknown[] } | { ok: false; code: string; detail: string; retry_after_ms?: number }> {
  if (!OPENROUTER_KEY) {
    return { ok: false, code: CODE.UPSTREAM_ERREUR, detail: `${provider.id} : clé OpenRouter absente` };
  }
  const modele = provider.model ?? OPENROUTER_MODELES[openrouterTour++ % OPENROUTER_MODELES.length];
  const effortValide = effort && ['low', 'medium', 'high', 'xhigh', 'max'].includes(effort) ? effort : null;
  const timeoutBase = effortValide && EFFORTS_LONGS.has(effortValide)
    ? Math.max(provider.timeout_ms, TIMEOUT_EFFORT_LONG_MS)
    : provider.timeout_ms;
  const timeoutMs = timeoutBorneMs !== undefined ? Math.max(500, Math.min(timeoutBase, timeoutBorneMs)) : timeoutBase;
  try {
    const reponse = await fetch(`${OPENROUTER_BASE}/chat/completions`, {
      method: 'POST',
      headers: headersOpenRouter(),
      body: JSON.stringify({
        model: modele,
        messages,
        max_tokens: Math.min(max_tokens, 32_768),
        stream: false,
        ...(effortValide ? { reasoning: { effort: effortValide === 'xhigh' ? 'high' : effortValide } } : {}),
        ...(Array.isArray(tools) && tools.length > 0 ? { tools } : {}),
        ...(tool_choice !== undefined ? { tool_choice } : {}),
      }),
      signal: signalAvecDelai(timeoutMs, signalExt),
    });
    if (!reponse.ok) {
      const code = reponse.status === 429 ? CODE.RATE_LIMITED
        : reponse.status >= 500 || reponse.status === 524 ? CODE.TIMEOUT
        : CODE.UPSTREAM_ERREUR;
      console.error(`[llm-bridge] openrouter(${modele}) HTTP ${reponse.status} effort=${effortValide ?? '-'}`);
      return {
        ok: false,
        code,
        detail: `${provider.id}(${modele}) : HTTP ${reponse.status}`,
        ...(reponse.status === 429 ? { retry_after_ms: retryAfterMs(reponse.headers) } : {}),
      };
    }
    const data = (await reponse.json()) as {
      model?: string;
      choices?: Array<{ message?: { content?: string; reasoning?: string; tool_calls?: unknown[] }; finish_reason?: string }>;
    };
    const msg = data?.choices?.[0]?.message;
    const texte = (msg?.content && msg.content.trim().length > 0 ? msg.content : msg?.reasoning) ?? '';
    const tool_calls = Array.isArray(msg?.tool_calls) && msg.tool_calls.length > 0 ? msg.tool_calls : undefined;
    const fin = data?.choices?.[0]?.finish_reason ?? null;
    if ((typeof texte !== 'string' || texte.trim().length === 0) && !tool_calls) {
      return { ok: false, code: CODE.UPSTREAM_ERREUR, detail: `${provider.id}(${modele}) : réponse vide` };
    }
    return { ok: true, texte: typeof texte === 'string' ? texte : '', fin, model: data?.model || modele, ...(tool_calls ? { tool_calls } : {}) };
  } catch (e: unknown) {
    const brut = e instanceof Error ? e.message : String(e);
    if (/abort|timeout/i.test(brut)) {
      return { ok: false, code: CODE.TIMEOUT, detail: `${provider.id}(${modele}) : timeout ${timeoutMs} ms` };
    }
    return { ok: false, code: CODE.UPSTREAM_ERREUR, detail: `${provider.id}(${modele}) : ${brut.slice(0, 200)}` };
  }
}

async function appelZai(
  provider: Provider,
  messages: Message[],
  temperature: number,
  max_tokens: number,
  timeoutBorneMs?: number,
): Promise<{ ok: true; texte: string; fin: string | null } | { ok: false; code: string; detail: string }> {
  try {
    const zai = await getZai();
    const timeoutMs = timeoutBorneMs !== undefined
      ? Math.max(500, Math.min(provider.timeout_ms, timeoutBorneMs))
      : provider.timeout_ms;
    const completion = await avecDelai(
      zai.chat.completions.create({
        messages: messages as unknown as Parameters<typeof zai.chat.completions.create>[0]['messages'],
        max_tokens,
        thinking: { type: 'disabled' },
        ...(provider.model ? { model: provider.model } : {}),
      } as Parameters<typeof zai.chat.completions.create>[0]),
      timeoutMs,
    );
    const texte: string = completion?.choices?.[0]?.message?.content ?? '';
    const fin = (completion?.choices?.[0] as { finish_reason?: string } | undefined)?.finish_reason ?? null;
    if (typeof texte !== 'string' || texte.trim().length === 0) {
      return { ok: false, code: CODE.UPSTREAM_ERREUR, detail: `${provider.id} : réponse SDK vide ou invalide` };
    }
    return { ok: true, texte, fin };
  } catch (e: unknown) {
    const brut = e instanceof Error ? e.message : String(e);
    if (/status 429/i.test(brut) || /too many requests/i.test(brut)) {
      return { ok: false, code: CODE.RATE_LIMITED, detail: `${provider.id} : rate-limit upstream` };
    }
    if (/timeout/i.test(brut)) {
      return { ok: false, code: CODE.TIMEOUT, detail: `${provider.id} : timeout ${provider.timeout_ms} ms` };
    }
    return { ok: false, code: CODE.UPSTREAM_ERREUR, detail: `${provider.id} : ${brut.slice(0, 200)}` };
  }
}

// ---- Appel serveur LOCAL OpenAI-compatible (une tentative) -----------------------
async function appelLocal(
  base: string,
  modele: string,
  messages: Message[],
  temperature: number,
  max_tokens: number,
  timeoutBorneMs?: number,
): Promise<{ ok: true; texte: string; fin: string | null } | { ok: false; code: string; detail: string }> {
  // Le nom de modèle local est "genre:nom" → l'API locale attend juste "nom".
  const nomLocal = modele.slice(modele.indexOf(':') + 1);
  const timeoutMs = timeoutBorneMs !== undefined
    ? Math.max(500, Math.min(LOCAL_TIMEOUT_MS, timeoutBorneMs))
    : LOCAL_TIMEOUT_MS;
  try {
    const reponse = await fetch(`${base}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: nomLocal, messages, max_tokens }),
      signal: AbortSignal.timeout(timeoutMs), // borné par le budget global
    });
    if (!reponse.ok) {
      return { ok: false, code: CODE.UPSTREAM_ERREUR, detail: 'serveur local : réponse non valide' };
    }
    const data = (await reponse.json()) as { choices?: Array<{ message?: { content?: string }; finish_reason?: string }> };
    const texte = data?.choices?.[0]?.message?.content ?? '';
    const fin = data?.choices?.[0]?.finish_reason ?? null;
    if (typeof texte !== 'string' || texte.trim().length === 0) {
      return { ok: false, code: CODE.UPSTREAM_ERREUR, detail: 'serveur local : réponse vide' };
    }
    return { ok: true, texte, fin };
  } catch (e: unknown) {
    const brut = e instanceof Error ? e.message : String(e);
    if (/abort|timeout/i.test(brut)) {
      return { ok: false, code: CODE.TIMEOUT, detail: 'serveur local : timeout' };
    }
    return { ok: false, code: CODE.UPSTREAM_ERREUR, detail: `serveur local : ${brut.slice(0, 160)}` };
  }
}

// ---- Modèle CHOISI (HUD) → route directe ----------------------------------------
// Retourne ok+provider, ou ok:false → l'appelant retombe sur la cascade avec
// le drapeau repli (AUCUNE erreur visible côté utilisateur, N4).
type ResultatDirect =
  | { ok: true; texte: string; provider: string; fin: string | null; tool_calls?: unknown[] }
  | { ok: false; code: string; detail: string; retry_after_ms?: number };

async function modeleDirect(
  model: string,
  messages: Message[],
  temperature: number,
  max_tokens: number,
  effort: string | null,
  echeance: number,
  tools?: unknown[],
  tool_choice?: unknown,
  signalExt?: AbortSignal,
): Promise<ResultatDirect> {
  const restant = () => echeance - Date.now();
  if (restant() <= 0) return { ok: false, code: CODE.TIMEOUT, detail: 'budget global dépassé avant modèle direct' };

  /* v2.3.0 : le modèle direct passe par le MÊME limiteur de concurrence
     (slot réservé atomiquement, attente bornée par le budget) et par le
     circuit-breaker (sonde unique en DEMI_OUVERT). */
  const avecCircuit = async (
    circuitId: string | null,
    appeler: () => Promise<{ ok: true; texte: string; fin: string | null; provider: string } | { ok: false; code: string; detail: string; retry_after_ms?: number }>,
  ): Promise<ResultatDirect> => {
    const circuit = circuitId ? circuits.get(circuitId) : undefined;
    if (circuit) {
      if (!circuit.disponible() || !circuit.tenterSonde()) {
        return { ok: false, code: CODE.CIRCUIT_OUVERT, detail: `${model} en pause` };
      }
    }
    if (restant() <= 0) {
      circuit?.annulerSonde();
      return { ok: false, code: CODE.TIMEOUT, detail: 'budget global dépassé avant limiteur' };
    }
    const slot = await limiteur.acquerir(restant());
    if (!slot) {
      circuit?.annulerSonde();
      return restant() <= 0
        ? { ok: false, code: CODE.TIMEOUT, detail: 'budget global dépassé dans le limiteur' }
        : { ok: false, code: CODE.QUEUE_SATUREE, detail: 'file de concurrence saturée' };
    }
    try {
      const r = await appeler();
      if (r.ok) {
        if (circuitId) noterSucces(circuitId);
        return r;
      }
      if (circuitId) noterEchec(circuitId, r.code);
      return r;
    } finally {
      limiteur.relacher();
    }
  };

  if (model.startsWith('pollinations:')) {
    const nomModele = model.slice('pollinations:'.length);
    return avecCircuit('pollinations', async () => {
      const t = Math.min(POLLINATIONS_TIMEOUT_MS, Math.max(500, restant()));
      const r = await appelPollinations(messages, temperature, max_tokens, t, nomModele);
      return r.ok ? { ...r, provider: 'pollinations' } : r;
    });
  }
  if (model.startsWith('nvidia:')) {
    const p = PROVIDERS.find((x) => x.kind === 'nvidia');
    if (!p) return { ok: false, code: CODE.CIRCUIT_OUVERT, detail: `${model} : provider nvidia absent (clé ?)` };
    const nom = model.slice('nvidia:'.length) || p.model || NVIDIA_MODELE;
    // Choix périmé (kimi/glm/gemma : 524 côté Worker) : échec HONNÊTE immédiat,
    // jamais 45 s d'attente pour finir en cascade sur un autre modèle.
    if (NVIDIA_MORTS.has(nom)) {
      return { ok: false, code: CODE.UPSTREAM_ERREUR, detail: `${nom} : modèle indisponible (audit 2026-10-04)` };
    }
    return avecCircuit(p.id, async () => {
      const t = Math.min(TIMEOUT_EFFORT_LONG_MS, Math.max(500, restant()));
      const r = await appelNvidia({ ...p, model: nom }, messages, temperature, max_tokens, effort, t, tools, tool_choice, signalExt);
      return r.ok ? { ...r, provider: p.id } : r;
    });
  }
  if (model.startsWith('openrouter:')) {
    const p = PROVIDERS.find((x) => x.kind === 'openrouter');
    if (!p) return { ok: false, code: CODE.CIRCUIT_OUVERT, detail: `${model} : provider openrouter absent (ATHENA_OPENROUTER_KEY ?)` };
    const nom = model.slice('openrouter:'.length) || OPENROUTER_MODELES[0];
    return avecCircuit(p.id, async () => {
      const t = Math.min(TIMEOUT_EFFORT_LONG_MS, Math.max(500, restant()));
      const r = await appelOpenRouter({ ...p, model: nom }, messages, temperature, max_tokens, effort, t, tools, tool_choice, signalExt);
      return r.ok ? { ...r, provider: p.id } : r;
    });
  }
  if (model === 'zai-principal' || model === 'zai-alternatif') {
    const p = PROVIDERS.find((x) => x.id === model);
    if (!p) return { ok: false, code: CODE.AUCUN_PROVIDER, detail: `${model} inconnu` };
    if (!zaiDisponible()) return { ok: false, code: CODE.AUCUN_PROVIDER, detail: 'zai non configuré' };
    return avecCircuit(p.id, async () => {
      const r = await appelZai(p, messages, temperature, max_tokens, Math.max(500, restant()));
      return r.ok ? { ...r, provider: p.id } : r;
    });
  }
  const idx = model.indexOf(':');
  if (idx > 0) {
    const genre = model.slice(0, idx);
    const base = locauxDetectes.get(genre)?.base ?? (itemsLocaux.some((m) => m.id === model) ? LOCAUX[genre] : undefined);
    if (base) {
      return avecCircuit(null, async () => {
        const r = await appelLocal(base, model, messages, temperature, max_tokens, Math.max(500, restant()));
        return r.ok ? { ...r, provider: genre } : r;
      });
    }
  }
  return { ok: false, code: CODE.REQUETE_INVALIDE, detail: `modèle choisi inconnu (${model.length} car.)` };
}

// ---- Cascade multi-provider avec retries ------------------------------------------
type Resultat = { ok: true; texte: string; provider: string; duree_ms: number; fin: string | null; model: string | null; tool_calls?: unknown[] } | { ok: false; code: string; detail: string };

async function cascadeComplete(
  messages: Message[],
  temperature: number,
  max_tokens: number,
  effort: string | null = null,
  echeanceParam?: number,
  tools?: unknown[],
  tool_choice?: unknown,
  signalExt?: AbortSignal,
): Promise<Resultat> {
  const debut = Date.now();
  const budgetTotal = effort && EFFORTS_LONGS.has(effort)
    ? Math.max(BUDGET_TOTAL_MS, BUDGET_EFFORT_LONG_MS)
    : BUDGET_TOTAL_MS;
  const echeance = echeanceParam !== undefined ? echeanceParam : debut + budgetTotal;
  let dernierCode = CODE.AUCUN_PROVIDER;
  let dernierDetail = 'aucun provider disponible';
  /* v2.3.0 : buckets = Map<bucket, timestampFinDeBlocage>. On ne remet PLUS
     tous les buckets à zéro à chaque tour : un Retry-After (plafonné) ou un
     backoff bloque le bucket jusqu'à son échéance réelle. */
  const bucketsRates = new Map<string, number>();

  for (let tour = 0; tour < RETRIES_MAX; tour++) {
    if (signalExt?.aborted) {
      return { ok: false, code: CODE.TIMEOUT, detail: 'requête annulée (hedge/abort)' };
    }
    if (Date.now() >= echeance) {
      return { ok: false, code: CODE.TIMEOUT, detail: `budget global dépassé (tour ${tour})` };
    }
    if (tour > 0) {
      compteurs.retries_effectues += 1;
      const pause = Math.min(delaiBackoff(tour - 1), Math.max(0, echeance - Date.now()));
      if (pause > 0) await sleep(pause);
      if (Date.now() >= echeance) {
        return { ok: false, code: CODE.TIMEOUT, detail: `budget global dépassé avant tour ${tour + 1}` };
      }
    }

    let tenteQuelqueChose = false;
    let prochainReveil = Number.POSITIVE_INFINITY;
    for (const provider of PROVIDERS) {
      if (!providerStructurel(provider)) continue;
      // Bucket en quarantaine (429 + Retry-After / backoff) → skip.
      const bloqueJusqua = bucketsRates.get(provider.bucket);
      if (bloqueJusqua !== undefined && Date.now() < bloqueJusqua) {
        prochainReveil = Math.min(prochainReveil, bloqueJusqua);
        continue;
      }
      const circuit = circuits.get(provider.id)!;
      // Provider en pause (circuit ouvert) → skip, on note son réveil.
      if (!circuit.disponible()) {
        prochainReveil = Math.min(prochainReveil, circuit.ouvertDepuis + CIRCUIT_OUVERT_MS);
        continue;
      }
      // Réservation de sonde (en DEMI_OUVERT : une seule à la fois).
      if (!circuit.tenterSonde()) continue;
      if (Date.now() >= echeance) {
        circuit.annulerSonde();
        break;
      }
      tenteQuelqueChose = true;
      const acquisition = await limiteur.acquerir(echeance - Date.now());
      if (!acquisition) {
        circuit.annulerSonde();
        return Date.now() >= echeance
          ? { ok: false, code: CODE.TIMEOUT, detail: 'budget global dépassé dans le limiteur' }
          : { ok: false, code: CODE.QUEUE_SATUREE, detail: 'file de concurrence saturée' };
      }
      try {
        const reste = echeance - Date.now();
        if (reste <= 0) {
          circuit.annulerSonde();
          return { ok: false, code: CODE.TIMEOUT, detail: `budget global dépassé avant appel (tour ${tour})` };
        }
        const timeout = Math.max(500, Math.min(provider.timeout_ms, reste));
        const tAppel = performance.now();
        const resultat =
          provider.kind === 'pollinations'
            ? await appelPollinationsAvecModeles(messages, temperature, max_tokens, timeout)
            : provider.kind === 'nvidia'
              ? await appelNvidia(provider, messages, temperature, max_tokens, effort, timeout, tools, tool_choice, signalExt)
              : provider.kind === 'openrouter'
                ? await appelOpenRouter(provider, messages, temperature, max_tokens, effort, timeout, tools, tool_choice, signalExt)
                : await appelZai(provider, messages, temperature, max_tokens, timeout);
        noterLatence(provider.id, Math.round(performance.now() - tAppel), resultat.ok);
        if (resultat.ok) {
          noterSucces(provider.id);
          // v20261004b : le modèle RÉELLEMENT servi (rotation nvidia) remonte
          // dans la réponse → le badge « via … » dit la vérité.
          const modeleReel = (resultat as { model?: string }).model ?? provider.model ?? null;
          const tool_calls = (resultat as { tool_calls?: unknown[] }).tool_calls;
          return { ok: true, texte: resultat.texte, provider: provider.id, duree_ms: Date.now() - debut, fin: resultat.fin, model: modeleReel, ...(tool_calls ? { tool_calls } : {}) };
        }
        dernierCode = resultat.code;
        dernierDetail = resultat.detail;
        noterEchec(provider.id, resultat.code);
        if (resultat.code === CODE.RATE_LIMITED) {
          const ra = (resultat as { retry_after_ms?: number }).retry_after_ms;
          const attente = typeof ra === 'number' && Number.isFinite(ra)
            ? Math.max(250, Math.min(ra, 30_000))
            : Math.max(250, Math.min(delaiBackoff(tour), 2000));
          bucketsRates.set(provider.bucket, Date.now() + attente);
        }
        // sinon : provider suivant de la cascade (failover immédiat)
      } finally {
        limiteur.relacher();
      }
    }

    if (!tenteQuelqueChose) {
      const reste = echeance - Date.now();
      if (prochainReveil !== Number.POSITIVE_INFINITY && reste > 0) {
        const attente = Math.min(Math.max(prochainReveil - Date.now(), 150), 2000, reste);
        if (attente > 0) {
          await sleep(attente);
          continue;
        }
      }
      if (unProviderActif() === false) {
        return { ok: false, code: CODE.CIRCUIT_OUVERT, detail: 'tous les providers en pause' };
      }
      continue;
    }
  }
  return { ok: false, code: dernierCode, detail: dernierDetail };
}

// ---- Cache LRU des dernières bonnes réponses -------------------------------------
// v1.2 (anti-bâclage) : fin/provider/model conservés avec le texte — un
// cache-hit porte les mêmes métadonnées qu'une réponse fraîche.
const cache = new Map<string, { texte: string; fin: string | null; provider: string; model: string | null; ts: number }>();

function cacheGet(cle: string): { texte: string; fin: string | null; provider: string; model: string | null } | null {
  const entree = cache.get(cle);
  if (!entree) return null;
  if (Date.now() - entree.ts > CACHE_TTL_MS) {
    cache.delete(cle);
    return null;
  }
  /* v2.3.0 : vrai LRU — un hit rafraîchit la récence (delete + set). */
  cache.delete(cle);
  cache.set(cle, entree);
  return { texte: entree.texte, fin: entree.fin, provider: entree.provider, model: entree.model };
}

function cachePut(cle: string, texte: string, fin: string | null, provider: string, model: string | null): void {
  if (cache.has(cle)) cache.delete(cle);
  cache.set(cle, { texte, fin, provider, model, ts: Date.now() });
  while (cache.size > CACHE_TAILLE) {
    const plusAncienne = cache.keys().next().value;
    if (plusAncienne === undefined) break;
    cache.delete(plusAncienne);
  }
}

// ---- v20261224 : streaming, façade OpenAI, capacités, coalescence ---------
type ParamsCompletion = {
  msgs: Message[];
  temperature: number;
  max_tokens: number;
  modeleChoisi: string;
  effort: string | null;
  noCache: boolean;
  route?: RouteIntention | null;
  hedge?: boolean;
  tools?: unknown[];
  tool_choice?: unknown;
};

type ResultatFlux =
  | { ok: true; texte: string; fin: string | null; provider: string; model: string | null; repli: boolean; usage?: Record<string, unknown>; tool_calls?: unknown[] }
  | { ok: false; code: string; detail: string; partiel?: string };

function signalAvecDelai(ms: number, externe?: AbortSignal | null): AbortSignal {
  const ctrl = new AbortController();
  const minuteur = setTimeout(() => ctrl.abort(new Error(`timeout ${ms} ms`)), Math.max(200, ms));
  try { (minuteur as unknown as { unref?: () => void }).unref?.(); } catch { /* ignore */ }
  if (externe) {
    if (externe.aborted) ctrl.abort(externe.reason);
    else externe.addEventListener("abort", () => ctrl.abort(externe.reason), { once: true });
  }
  return ctrl.signal;
}

/** Lit une réponse OpenAI-compatible (SSE ou JSON) avec idle timeout par chunk et accumulation des tool_calls. */
async function lireReponseOpenAI(
  reponse: Response,
  onToken: (texte: string) => void,
  idleTimeoutMs: number = 90_000,
): Promise<{ texte: string; fin: string | null; usage?: Record<string, unknown>; tool_calls?: unknown[] }> {
  const ctype = reponse.headers.get("content-type") || "";
  if (ctype.includes("application/json")) {
    const data = (await reponse.json()) as {
      choices?: Array<{ message?: { content?: string; tool_calls?: unknown[] }; finish_reason?: string }>;
      usage?: Record<string, unknown>;
    };
    const msg = data?.choices?.[0]?.message;
    const texte = msg?.content ?? "";
    const tc = Array.isArray(msg?.tool_calls) && msg.tool_calls.length > 0 ? msg.tool_calls : undefined;
    if (typeof texte === "string" && texte) onToken(texte);
    return { texte, fin: data?.choices?.[0]?.finish_reason ?? null, usage: data?.usage, ...(tc ? { tool_calls: tc } : {}) };
  }
  const reader = reponse.body?.getReader();
  if (!reader) return { texte: "", fin: null };
  const dec = new TextDecoder();
  let tampon = "";
  let texte = "";
  let fin: string | null = null;
  let usage: Record<string, unknown> | undefined;
  const tcMap = new Map<number, { id: string; type: string; function: { name: string; arguments: string } }>();
  const lireAvecIdle = async () => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        reader.read(),
        new Promise<never>((_, rejeter) => {
          timer = setTimeout(() => {
            try { void reader.cancel(); } catch {}
            rejeter(new Error(`Timeout d'inactivité SSE (${idleTimeoutMs} ms)`));
          }, idleTimeoutMs);
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  };
  for (;;) {
    const { done, value } = await lireAvecIdle();
    if (done) break;
    tampon += dec.decode(value, { stream: true });
    let idx: number;
    while ((idx = tampon.indexOf("\n")) >= 0) {
      const ligne = tampon.slice(0, idx).trim();
      tampon = tampon.slice(idx + 1);
      if (!ligne.startsWith("data:")) continue;
      const brut = ligne.slice(5).trim();
      if (!brut || brut === "[DONE]") continue;
      try {
        const ev = JSON.parse(brut) as {
          choices?: Array<{
            delta?: { content?: string; tool_calls?: Array<{ index?: number; id?: string; type?: string; function?: { name?: string; arguments?: string } }> };
            message?: { content?: string };
            finish_reason?: string;
          }>;
          usage?: Record<string, unknown>;
        };
        const ch = ev?.choices?.[0];
        const delta = ch?.delta?.content ?? ch?.message?.content ?? "";
        if (typeof delta === "string" && delta) {
          texte += delta;
          onToken(delta);
        }
        if (Array.isArray(ch?.delta?.tool_calls)) {
          for (const dtc of ch.delta.tool_calls) {
            const k = typeof dtc.index === "number" ? dtc.index : tcMap.size;
            let cur = tcMap.get(k);
            if (!cur) {
              cur = { id: dtc.id || `call_${k}`, type: dtc.type || "function", function: { name: "", arguments: "" } };
              tcMap.set(k, cur);
            }
            if (dtc.id) cur.id = dtc.id;
            if (dtc.function?.name) cur.function.name += dtc.function.name;
            if (dtc.function?.arguments) cur.function.arguments += dtc.function.arguments;
          }
        }
        if (ch?.finish_reason) fin = ch.finish_reason;
        if (ev?.usage) usage = ev.usage;
      } catch {
        /* ligne partielle/keep-alive */
      }
    }
  }
  const tool_calls = tcMap.size > 0 ? Array.from(tcMap.values()) : undefined;
  return { texte, fin, usage, ...(tool_calls ? { tool_calls } : {}) };
}

async function appelNvidiaStream(
  provider: Provider,
  messages: Message[],
  temperature: number,
  max_tokens: number,
  effort: string | null,
  signalExt: AbortSignal | undefined,
  onToken: (texte: string) => void,
): Promise<{ ok: true; texte: string; fin: string | null; model: string; usage?: Record<string, unknown> } | { ok: false; code: string; detail: string }> {
  if (!NVIDIA_KEY) return { ok: false, code: CODE.UPSTREAM_ERREUR, detail: `${provider.id} : clé NVIDIA absente` };
  const modele = provider.model ?? NVIDIA_MODELES[nvidiaTour++ % NVIDIA_MODELES.length];
  if (NVIDIA_MORTS.has(modele)) return { ok: false, code: CODE.UPSTREAM_ERREUR, detail: `${modele} : modèle indisponible` };
  const effortValide = effort && ["low", "medium", "high", "xhigh", "max"].includes(effort) ? effort : null;
  const timeoutBase = effortValide && EFFORTS_LONGS.has(effortValide)
    ? Math.max(provider.timeout_ms, TIMEOUT_EFFORT_LONG_MS)
    : provider.timeout_ms;
  const envoieEffort = Boolean(effortValide) && !NVIDIA_SANS_EFFORT.has(modele);
  try {
    const reponse = await fetch(`${NVIDIA_BASE}/chat/completions`, {
      method: "POST",
      headers: headersNvidia(),
      body: JSON.stringify({
        model: modele,
        messages,
        max_tokens: Math.min(max_tokens, 32_768),
        stream: true,
        ...(envoieEffort ? { reasoning_effort: effortValide } : {}),
      }),
      signal: signalAvecDelai(Math.max(timeoutBase, 300_000), signalExt),
    });
    if (!reponse.ok) {
      const code = reponse.status === 429 ? CODE.RATE_LIMITED
        : reponse.status >= 500 || reponse.status === 524 ? CODE.TIMEOUT
        : CODE.UPSTREAM_ERREUR;
      return { ok: false, code, detail: `${provider.id}(${modele}) : HTTP ${reponse.status}` };
    }
    const lu = await lireReponseOpenAI(reponse, onToken, Math.max(timeoutBase, 90_000));
    if (!lu.texte.trim()) return { ok: false, code: CODE.UPSTREAM_ERREUR, detail: `${provider.id}(${modele}) : réponse vide` };
    return { ok: true, texte: lu.texte, fin: lu.fin, model: modele, usage: lu.usage };
  } catch (e: unknown) {
    const brut = e instanceof Error ? e.message : String(e);
    if (/abort|timeout/i.test(brut)) return { ok: false, code: CODE.TIMEOUT, detail: `${provider.id}(${modele}) : timeout` };
    return { ok: false, code: CODE.UPSTREAM_ERREUR, detail: `${provider.id}(${modele}) : ${brut.slice(0, 160)}` };
  }
}

async function appelOpenRouterStream(
  provider: Provider,
  messages: Message[],
  temperature: number,
  max_tokens: number,
  effort: string | null,
  signalExt: AbortSignal | undefined,
  onToken: (texte: string) => void,
): Promise<{ ok: true; texte: string; fin: string | null; model: string; usage?: Record<string, unknown> } | { ok: false; code: string; detail: string }> {
  if (!OPENROUTER_KEY) return { ok: false, code: CODE.UPSTREAM_ERREUR, detail: `${provider.id} : clé OpenRouter absente` };
  const modele = provider.model ?? OPENROUTER_MODELES[openrouterTour++ % OPENROUTER_MODELES.length];
  const effortValide = effort && ["low", "medium", "high", "xhigh", "max"].includes(effort) ? effort : null;
  const timeoutBase = effortValide && EFFORTS_LONGS.has(effortValide)
    ? Math.max(provider.timeout_ms, TIMEOUT_EFFORT_LONG_MS)
    : provider.timeout_ms;
  try {
    const reponse = await fetch(`${OPENROUTER_BASE}/chat/completions`, {
      method: "POST",
      headers: headersOpenRouter(),
      body: JSON.stringify({
        model: modele,
        messages,
        max_tokens: Math.min(max_tokens, 32_768),
        stream: true,
        ...(effortValide ? { reasoning: { effort: effortValide === "xhigh" ? "high" : effortValide } } : {}),
      }),
      signal: signalAvecDelai(Math.max(timeoutBase, 300_000), signalExt),
    });
    if (!reponse.ok) {
      const code = reponse.status === 429 ? CODE.RATE_LIMITED
        : reponse.status >= 500 || reponse.status === 524 ? CODE.TIMEOUT
        : CODE.UPSTREAM_ERREUR;
      return { ok: false, code, detail: `${provider.id}(${modele}) : HTTP ${reponse.status}` };
    }
    const lu = await lireReponseOpenAI(reponse, onToken, Math.max(timeoutBase, 90_000));
    if (!lu.texte.trim()) return { ok: false, code: CODE.UPSTREAM_ERREUR, detail: `${provider.id}(${modele}) : réponse vide` };
    return { ok: true, texte: lu.texte, fin: lu.fin, model: modele, usage: lu.usage };
  } catch (e: unknown) {
    const brut = e instanceof Error ? e.message : String(e);
    if (/abort|timeout/i.test(brut)) return { ok: false, code: CODE.TIMEOUT, detail: `${provider.id}(${modele}) : timeout` };
    return { ok: false, code: CODE.UPSTREAM_ERREUR, detail: `${provider.id}(${modele}) : ${brut.slice(0, 160)}` };
  }
}

async function appelPollinationsStream(
  messages: Message[],
  temperature: number,
  max_tokens: number,
  modele: string,
  signalExt: AbortSignal | undefined,
  onToken: (texte: string) => void,
): Promise<{ ok: true; texte: string; fin: string | null; usage?: Record<string, unknown> } | { ok: false; code: string; detail: string }> {
  try {
    const reponse = await fetch(`${POLLINATIONS_BASE}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: modele, messages, max_tokens, stream: true }),
      signal: signalAvecDelai(Math.max(POLLINATIONS_TIMEOUT_MS, 180_000), signalExt),
    });
    if (reponse.status === 429) return { ok: false, code: CODE.RATE_LIMITED, detail: "pollinations : rate-limit" };
    if (!reponse.ok) return { ok: false, code: CODE.UPSTREAM_ERREUR, detail: `pollinations : HTTP ${reponse.status}` };
    const lu = await lireReponseOpenAI(reponse, onToken, 60_000);
    if (!lu.texte.trim()) return { ok: false, code: CODE.UPSTREAM_ERREUR, detail: "pollinations : réponse vide" };
    return { ok: true, texte: lu.texte, fin: lu.fin, usage: lu.usage };
  } catch (e: unknown) {
    const brut = e instanceof Error ? e.message : String(e);
    if (/abort|timeout/i.test(brut)) return { ok: false, code: CODE.TIMEOUT, detail: "pollinations : timeout" };
    return { ok: false, code: CODE.UPSTREAM_ERREUR, detail: `pollinations : ${brut.slice(0, 160)}` };
  }
}

/** Complétion streaming : NDJSON (moteur Python) ou chunks OpenAI. */
function creerFluxCompletion(
  params: ParamsCompletion,
  requete: Request,
  format: "ndjson" | "openai",
): Response {
  const enc = new TextEncoder();
  const idChat = `chatcmpl-${Date.now().toString(36)}`;
  const debut = performance.now();
  const flux = new ReadableStream<Uint8Array>({
    async start(ctrl) {
      const emitNdjson = (obj: Record<string, unknown>) => {
        try { ctrl.enqueue(enc.encode(JSON.stringify(obj) + "\n")); } catch { /* fermé */ }
      };
      const emitOpenAI = (delta: string, fin: string | null, modele: string) => {
        const chunk = {
          id: idChat,
          object: "chat.completion.chunk",
          created: Math.floor(Date.now() / 1000),
          model: modele,
          choices: [{ index: 0, delta: delta ? { content: delta } : {}, finish_reason: fin }],
        };
        try { ctrl.enqueue(enc.encode(`data: ${JSON.stringify(chunk)}\n\n`)); } catch { /* fermé */ }
      };
      let emit: (texte: string) => void;
      if (format === "ndjson") {
        emit = (texte: string) => emitNdjson({ type: "token", texte });
      } else {
        let modeleAffiche = params.modeleChoisi && params.modeleChoisi !== "auto" ? params.modeleChoisi : "athena";
        emit = (texte: string) => emitOpenAI(texte, null, modeleAffiche);
      }
      const echeance = Date.now() + (params.effort && EFFORTS_LONGS.has(params.effort)
        ? Math.max(BUDGET_TOTAL_MS, BUDGET_EFFORT_LONG_MS)
        : BUDGET_TOTAL_MS);
      const signalExt = requete.signal;
      let texteAcc = "";
      const onToken = (t: string) => {
        if (!t) return;
        texteAcc += t;
        emit(t);
      };
      const echec = (code: string, detail: string) => {
        if (format === "ndjson") emitNdjson({ type: "erreur", code, erreur: MESSAGES_NEUTRES[code] || MESSAGES_NEUTRES[CODE.UPSTREAM_ERREUR], detail });
        else {
          try { ctrl.enqueue(enc.encode(`data: ${JSON.stringify({ error: { message: MESSAGES_NEUTRES[code] || MESSAGES_NEUTRES[CODE.UPSTREAM_ERREUR], code } })}\n\n`)); ctrl.enqueue(enc.encode("data: [DONE]\n\n")); } catch { /* fermé */ }
        }
      };
      const finaliser = (res: Extract<ResultatFlux, { ok: true }>, modele: string) => {
        const duree = Math.round(performance.now() - debut);
        noterLatence(res.provider, duree, true);
        if (CASSETTE_MODE === 'record') {
          const cleS = cleCache(params.modeleChoisi || (params.route ? `route:${params.route}` : 'auto'), params.msgs, params.temperature, params.max_tokens, params.effort ?? '');
          sauverCassette(cleS, { texte: res.texte, fin: res.fin, provider: res.provider, model: modele });
        }
        if (format === "ndjson") {
          emitNdjson({
            type: "final",
            texte: res.texte,
            fin: res.fin,
            provider: res.provider,
            model: modele,
            repli: res.repli,
            duree_ms: duree,
            ...(res.usage ? { usage: res.usage } : {}),
            ...(res.tool_calls ? { tool_calls: res.tool_calls } : {}),
          });
        } else {
          emitOpenAI("", res.fin, modele);
          try { ctrl.enqueue(enc.encode("data: [DONE]\n\n")); } catch { /* fermé */ }
        }
      };
      try {
        if (CASSETTE_MODE === 'replay') {
          const cleS = cleCache(params.modeleChoisi || (params.route ? `route:${params.route}` : 'auto'), params.msgs, params.temperature, params.max_tokens, params.effort ?? '');
          const hit = cassetteData.get(cleS);
          if (hit) {
            if (hit.texte) onToken(hit.texte);
            finaliser({ ok: true, texte: hit.texte, fin: hit.fin, provider: hit.provider, model: hit.model, repli: false }, hit.model || 'athena');
            return;
          }
          echec(CODE.AUCUN_PROVIDER, `cassette replay stream absente (${cleS})`);
          return;
        }
        const modele = params.modeleChoisi;
        let texteEmisAvant = false;
        // 1) Modèle choisi (route directe streaming si possible).
        if (modele && modele !== "auto" && modeleValide(modele)) {
          const avant = texteAcc.length;
          if (modele.startsWith("nvidia:")) {
            const p = PROVIDERS.find((x) => x.kind === "nvidia");
            const nom = modele.slice("nvidia:".length) || p?.model || NVIDIA_MODELE;
            if (p) {
              const r = await appelNvidiaStream({ ...p, model: nom }, params.msgs, params.temperature, params.max_tokens, params.effort, signalExt, onToken);
              if (r.ok) {
                noterSucces(p.id);
                finaliser({ ok: true, texte: r.texte, fin: r.fin, provider: p.id, model: nom, repli: false, usage: r.usage }, nom);
                return;
              }
              noterEchec(p.id, r.code);
            }
          } else if (modele.startsWith("openrouter:")) {
            const p = PROVIDERS.find((x) => x.kind === "openrouter");
            const nom = modele.slice("openrouter:".length) || OPENROUTER_MODELES[0];
            if (p) {
              const r = await appelOpenRouterStream({ ...p, model: nom }, params.msgs, params.temperature, params.max_tokens, params.effort, signalExt, onToken);
              if (r.ok) {
                noterSucces(p.id);
                finaliser({ ok: true, texte: r.texte, fin: r.fin, provider: p.id, model: nom, repli: false, usage: r.usage }, nom);
                return;
              }
              noterEchec(p.id, r.code);
            }
          } else if (modele.startsWith("pollinations:")) {
            const nom = modele.slice("pollinations:".length);
            const r = await appelPollinationsStream(params.msgs, params.temperature, params.max_tokens, nom, signalExt, onToken);
            if (r.ok) {
              finaliser({ ok: true, texte: r.texte, fin: r.fin, provider: "pollinations", model: nom, repli: false, usage: r.usage }, nom);
              return;
            }
          } else {
            const d = await modeleDirect(modele, params.msgs, params.temperature, params.max_tokens, params.effort, echeance);
            if (d.ok) {
              if (d.texte) onToken(d.texte);
              finaliser({ ok: true, texte: d.texte, fin: d.fin, provider: d.provider, model: modele, repli: false }, modele);
              return;
            }
          }
          texteEmisAvant = texteAcc.length > avant;
          if (texteEmisAvant) { echec("UPSTREAM_ERREUR", "flux interrompu après émission de jetons"); return; }
        }
        // 2) Cascade streaming (le premier provider qui produit des jetons gagne).
        for (const provider of PROVIDERS) {
          if (!providerStructurel(provider)) continue;
          const circuit = circuits.get(provider.id)!;
          if (!circuit.disponible() || !circuit.tenterSonde()) continue;
          if (Date.now() >= echeance) break;
          const avant = texteAcc.length;
          let res: ResultatFlux | null = null;
          if (provider.kind === "nvidia") {
            const r = await appelNvidiaStream(provider, params.msgs, params.temperature, params.max_tokens, params.effort, signalExt, onToken);
            if (r.ok) res = { ok: true, texte: r.texte, fin: r.fin, provider: provider.id, model: r.model, repli: Boolean(modele && modele !== "auto"), usage: r.usage };
            else res = { ok: false, code: r.code, detail: r.detail };
          } else if (provider.kind === "openrouter") {
            const r = await appelOpenRouterStream(provider, params.msgs, params.temperature, params.max_tokens, params.effort, signalExt, onToken);
            if (r.ok) res = { ok: true, texte: r.texte, fin: r.fin, provider: provider.id, model: r.model, repli: Boolean(modele && modele !== "auto"), usage: r.usage };
            else res = { ok: false, code: r.code, detail: r.detail };
          } else if (provider.kind === "pollinations") {
            const catalogue = await chargerCataloguePollinations();
            const essaiModele = provider.model || POLLINATIONS_MODEL;
            const r = await appelPollinationsStream(params.msgs, params.temperature, params.max_tokens, essaiModele, signalExt, onToken);
            if (r.ok) res = { ok: true, texte: r.texte, fin: r.fin, provider: "pollinations", model: essaiModele, repli: Boolean(modele && modele !== "auto"), usage: r.usage };
            else res = { ok: false, code: r.code, detail: r.detail };
            void catalogue;
          } else {
            const r = await appelZai(provider, params.msgs, params.temperature, params.max_tokens, Math.max(500, echeance - Date.now()));
            if (r.ok) {
              if (r.texte) onToken(r.texte);
              res = { ok: true, texte: r.texte, fin: r.fin, provider: provider.id, model: provider.model ?? null, repli: Boolean(modele && modele !== "auto") };
            } else res = { ok: false, code: r.code, detail: r.detail };
          }
          if (res.ok) {
            noterSucces(provider.id);
            finaliser(res, res.model || provider.model || "athena");
            return;
          }
          circuit.annulerSonde?.();
          noterEchec(provider.id, res.code);
          if (texteAcc.length > avant) {
            // Des jetons sont déjà partis : on termine proprement en marquant
            // la troncature (`fin: "length"` en OpenAI, `partiel: true` en NDJSON)
            // afin que le moteur de complétion sache reprendre la suite.
            if (format === "ndjson") {
              emitNdjson({ type: "final", texte: texteAcc, fin: "length", provider: provider.id, model: provider.model ?? null, repli: Boolean(modele && modele !== "auto"), partiel: true, duree_ms: Math.round(performance.now() - debut) });
            } else {
              emitOpenAI("", "length", provider.model || "athena");
              try { ctrl.enqueue(enc.encode("data: [DONE]\n\n")); } catch { /* fermé */ }
            }
            return;
          }
        }
        echec(CODE.AUCUN_PROVIDER, "aucun provider n'a répondu en streaming");
      } catch (e: unknown) {
        const brut = e instanceof Error ? e.message : String(e);
        if (/abort/i.test(brut) && requete.signal.aborted) return;
        echec(CODE.UPSTREAM_ERREUR, brut.slice(0, 200));
      } finally {
        try { ctrl.close(); } catch { /* fermé */ }
      }
    },
    cancel() {
      /* la requête amont est annulée via requete.signal */
    },
  });
  const headers: Record<string, string> = format === "ndjson"
    ? { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-store", "X-Accel-Buffering": "no" }
    : { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache, no-store", "X-Accel-Buffering": "no" };
  return new Response(flux, { status: 200, headers });
}

function capacitesProvider(id: string): Record<string, unknown> {
  if (id.startsWith("nvidia:")) return { stream: true, tools: true, json: true, vision: id.includes("vision") };
  if (id.startsWith("openrouter:")) return { stream: true, tools: true, json: true, vision: false };
  if (id.startsWith("pollinations:")) return { stream: true, tools: false, json: true, vision: false };
  if (id.startsWith("zai-")) return { stream: false, tools: false, json: false, vision: false };
  if (id.startsWith("ollama:") || id.startsWith("lmstudio:") || id.startsWith("llamacpp:")) {
    return { stream: false, tools: false, json: true, vision: false, local: true };
  }
  return { stream: false, tools: false, json: true, vision: false };
}

async function executerCompletion(params: ParamsCompletion): Promise<
  | { ok: true; texte: string; provider: string; model: string | null; fin: string | null; repli: boolean; duree_ms: number; usage?: Record<string, unknown>; tool_calls?: unknown[] }
  | { ok: false; code: string; detail: string }
> {
  const echeance = Date.now() + (params.effort && EFFORTS_LONGS.has(params.effort)
    ? Math.max(BUDGET_TOTAL_MS, BUDGET_EFFORT_LONG_MS)
    : BUDGET_TOTAL_MS);
  const depart = Date.now();
  const modeleEffectif = (params.modeleChoisi && params.modeleChoisi !== "auto")
    ? params.modeleChoisi
    : resoudreModeleParIntention(params.route ?? null);
  const activerHedge = (params.hedge === true || params.route === "fast") && !params.tools;
  if (modeleEffectif && modeleEffectif !== "auto") {
    const t0 = performance.now();
    if (activerHedge) {
      const ctrlPrim = new AbortController();
      const ctrlSec = new AbortController();
      const pPrimaire = modeleDirect(modeleEffectif, params.msgs, params.temperature, params.max_tokens, params.effort, echeance, params.tools, params.tool_choice, ctrlPrim.signal);
      const hedge = await new Promise<
        | { gagnant: 'primaire'; r: ResultatDirect }
        | { gagnant: 'secondaire'; r: Resultat }
      >((resolve) => {
        let fini = false;
        const timer = setTimeout(() => {
          if (fini) return;
          hedgeStats.lances += 1;
          void cascadeComplete(params.msgs, params.temperature, params.max_tokens, params.effort, echeance, undefined, undefined, ctrlSec.signal).then((rSec) => {
            if (!fini && rSec.ok) {
              fini = true;
              ctrlPrim.abort(new Error('hedge_perdu'));
              hedgeStats.gagnes += 1;
              resolve({ gagnant: 'secondaire', r: rSec });
            }
          });
        }, HEDGE_DELAI_MS);
        void pPrimaire.then((rPrim) => {
          clearTimeout(timer);
          if (!fini) {
            fini = true;
            ctrlSec.abort(new Error('primaire_gagne'));
            resolve({ gagnant: 'primaire', r: rPrim });
          }
        });
      });
      if (hedge.gagnant === 'secondaire' && hedge.r.ok) {
        return { ok: true, texte: hedge.r.texte, provider: hedge.r.provider, model: hedge.r.model, fin: hedge.r.fin, repli: true, duree_ms: Date.now() - depart };
      }
      if (hedge.gagnant === 'primaire' && hedge.r.ok) {
        noterLatence(hedge.r.provider, Math.round(performance.now() - t0), true);
        return { ok: true, texte: hedge.r.texte, provider: hedge.r.provider, model: modeleEffectif, fin: hedge.r.fin, repli: false, duree_ms: Date.now() - depart, ...(hedge.r.tool_calls ? { tool_calls: hedge.r.tool_calls } : {}) };
      }
    } else {
      const direct = await modeleDirect(modeleEffectif, params.msgs, params.temperature, params.max_tokens, params.effort, echeance, params.tools, params.tool_choice);
      if (direct.ok) {
        noterLatence(direct.provider, Math.round(performance.now() - t0), true);
        return { ok: true, texte: direct.texte, provider: direct.provider, model: modeleEffectif, fin: direct.fin, repli: false, duree_ms: Date.now() - depart, ...(direct.tool_calls ? { tool_calls: direct.tool_calls } : {}) };
      }
    }
    console.error(`[llm-bridge] /complete modèle choisi indisponible → cascade`);
    const r = await cascadeComplete(params.msgs, params.temperature, params.max_tokens, params.effort, echeance, params.tools, params.tool_choice);
    if (r.ok) return { ok: true, texte: r.texte, provider: r.provider, model: r.model, fin: r.fin, repli: true, duree_ms: r.duree_ms, ...(r.tool_calls ? { tool_calls: r.tool_calls } : {}) };
    return { ok: false, code: r.code, detail: r.detail };
  }
  const r = await cascadeComplete(params.msgs, params.temperature, params.max_tokens, params.effort, echeance, params.tools, params.tool_choice);
  if (r.ok) return { ok: true, texte: r.texte, provider: r.provider, model: r.model, fin: r.fin, repli: false, duree_ms: r.duree_ms, ...(r.tool_calls ? { tool_calls: r.tool_calls } : {}) };
  return { ok: false, code: r.code, detail: r.detail };
}

/** Coalescence des requêtes /complete identiques en vol (même clé de cache). */
const enVol = new Map<string, Promise<{ statut: number; resultat: Awaited<ReturnType<typeof executerCompletion>> }>>();

// ---- Serveur ---------------------------------------------------------------------------
const serveur = Bun.serve({
  /* v2.3.0 (sécurité) : loopback uniquement — jamais exposé sur le LAN. */
  hostname: HOSTNAME,
  port: PORT,
  async fetch(requete): Promise<Response> {
    const debut = performance.now();
    const url = new URL(requete.url);
    const chemin = url.pathname;
    let statut = 500;

    try {
      /* v2.3.0 : garde d'ORIGINE puis JETON avant tout traitement. */
      if (origineRefusee(requete)) {
        statut = 403;
        return reponseErreur('ORIGINE_REFUSEE', statut, `origine refusée (${requete.headers.get('origin') || 'sec-fetch-site'})`, chemin);
      }
      if (!jetonValide(requete)) {
        statut = 401;
        return json({ erreur: 'Jeton requis (x-athena-token ou Authorization: Bearer)', code: 'JETON_REQUIS' }, statut);
      }

      // ---------- GET /sante ----------
      if (requete.method === 'GET' && chemin === '/sante') {
        statut = 200;
        return json({
          ok: true,
          service: 'llm-bridge',
          version: VERSION,
          /* v2.3.0 : lecture SANS mutation des circuits ; llm_disponible n'est
             true que si un provider structurel est dispo ET un circuit
             fermé/demi-ouvert (engine.py court-circuite sur false). */
          llm_disponible: llmDisponible(),
          structurel_disponible: peutServir(),
          providers: PROVIDERS.map((p) => {
            const s = statsParProvider.get(p.id)!;
            const c = circuits.get(p.id)!;
            return { name: p.id, etat: c.etatLecture(), up: c.disponible(), last_status: s.dernier_statut };
          }),
        }, statut);
      }

      // ---------- GET /statut (télémétrie) ----------
      if (requete.method === 'GET' && chemin === '/statut') {
        statut = 200;
        return json({
          service: 'llm-bridge',
          version: VERSION,
          circuit: {
            global_dispo: unProviderActif(),
            llm_disponible: llmDisponible(),
            structurel_disponible: peutServir(),
            par_provider: Object.fromEntries(
              PROVIDERS.map((p) => {
                const c = circuits.get(p.id)!;
                const etatLu = c.etatLecture();
                return [p.id, {
                  etat: etatLu,
                  echecs_consecutifs: c.echecsConsecutifs,
                  echecs_429_consecutifs: c.echecs429Consecutifs,
                  ouvert_depuis_ts: etatLu === 'OUVERT' ? c.ouvertDepuis : null,
                  seuil: SEUIL_CIRCUIT,
                  seuil_429: SEUIL_429,
                  pause_ms: CIRCUIT_OUVERT_MS,
                }];
              }),
            ),
          },
          search: {
            etat: circuitSearch.etatLecture(),
            stats: statsSearch,
          },
          compteurs,
          cache: { entrees: cache.size, taille_max: CACHE_TAILLE, ttl_ms: CACHE_TTL_MS },
          providers: PROVIDERS.map((p) => {
            const s = statsParProvider.get(p.id)!;
            const c = circuits.get(p.id)!;
            return {
              name: p.id,
              kind: p.kind,
              model: p.model ?? (p.kind === 'nvidia' ? '(rotation)' : '(défaut)'),
              etat: c.etatLecture(),
              up: c.disponible(),
              last_status: s.dernier_statut,
              ok: s.ok,
              erreurs: s.erreurs,
              dernier_ts: s.dernier_ts,
            };
          }),
          // v2.2.0 (HUD) : liste des modèles cloud (+ locaux déjà scannés).
          // Best-effort : jamais bloquant, jamais une erreur visible.
          models: [...listeModeles(), ...itemsLocaux],
          dispo: unProviderActif(),
          llm_disponible: llmDisponible(),
          structurel_disponible: peutServir(),
        }, statut);
      }

      // ---------- GET /metrics (observabilité EWMA / cache / cassette) ----------
      if (requete.method === 'GET' && chemin === '/metrics') {
        statut = 200;
        const totalRequetes = compteurs.complete_ok + compteurs.complete_cache_servi;
        const cacheHitRatio = totalRequetes > 0 ? Number((compteurs.complete_cache_servi / totalRequetes).toFixed(4)) : 0;
        return json({
          service: 'llm-bridge',
          version: VERSION,
          cassette: { mode: CASSETTE_MODE || 'off', entrees: cassetteData.size },
          hedge: { delai_ms: HEDGE_DELAI_MS, ...hedgeStats },
          cache: { entrees: cache.size, taille_max: CACHE_TAILLE, hit_ratio: cacheHitRatio },
          ewma: Object.fromEntries(
            Array.from(ewmaParProvider.entries()).map(([id, m]) => [
              id,
              {
                latence_ms: m.latence_ms,
                appels: m.n,
                taux_succes: m.n > 0 ? Number((m.succes / m.n).toFixed(4)) : 1,
              },
            ]),
          ),
          compteurs,
        }, statut);
      }

      // ---------- GET /modeles + POST /modeles (v2.2.0 HUD) ----------
      if (chemin === '/modeles' && (requete.method === 'GET' || requete.method === 'POST')) {
        const rafraichir = requete.method === 'POST';
        statut = 200;
        const models = await tousLesModeles(rafraichir);
        const enrichis = models.map((m) => {
          const id = String((m as Record<string, unknown>).id ?? '');
          return { ...m, capabilities: capacitesProvider(id) };
        });
        const corps = JSON.stringify({ models: enrichis, rafraichi: rafraichir });
        const etag = `"${Bun.hash(corps).toString(36)}"`;
        if (requete.headers.get('if-none-match') === etag) {
          statut = 304;
          return new Response(null, { status: 304, headers: { ETag: etag, 'Cache-Control': 'no-cache' } });
        }
        return new Response(corps, {
          status: 200,
          headers: { 'Content-Type': 'application/json; charset=utf-8', ETag: etag, 'Cache-Control': 'no-cache' },
        });
      }

      // ---------- POST /complete ----------
      if (requete.method === 'POST' && chemin === '/complete') {
        const lecture = await lireJsonLimite(requete, CORPS_MAX_OCTETS);
        if (!lecture.ok) {
          statut = lecture.statut;
          return reponseErreur(CODE.REQUETE_INVALIDE, statut, lecture.detail, chemin);
        }
        const corps = lecture.valeur;

        /* v2.3.0 : validation STRICTE (bornes messages, température, max_tokens,
           modèle). */
        const erreurMessages = validerMessages(corps.messages);
        if (erreurMessages) {
          statut = 400;
          return reponseErreur(CODE.REQUETE_INVALIDE, statut, erreurMessages, chemin);
        }
        if (corps.temperature !== undefined && (typeof corps.temperature !== 'number' || !Number.isFinite(corps.temperature) || corps.temperature < 0 || corps.temperature > 2)) {
          statut = 400;
          return reponseErreur(CODE.REQUETE_INVALIDE, statut, 'temperature invalide (0..2)', chemin);
        }
        if (corps.max_tokens !== undefined && (typeof corps.max_tokens !== 'number' || !Number.isInteger(corps.max_tokens) || corps.max_tokens < 1 || corps.max_tokens > 32_768)) {
          statut = 400;
          return reponseErreur(CODE.REQUETE_INVALIDE, statut, 'max_tokens invalide (1..32768)', chemin);
        }
        if (!modeleValide(corps.model)) {
          statut = 400;
          return reponseErreur(CODE.REQUETE_INVALIDE, statut, 'model invalide', chemin);
        }
        const temperature = typeof corps.temperature === 'number' ? corps.temperature : 0.6;
        const max_tokens = typeof corps.max_tokens === 'number' ? corps.max_tokens : 8192;
        const modeleChoisi = typeof corps.model === 'string' ? corps.model.trim() : '';
        const effort =
          typeof corps.effort === 'string' && ['low', 'medium', 'high', 'xhigh', 'max'].includes(corps.effort)
            ? corps.effort
            : null;
        const noCache = corps.no_cache === true;
        const route: RouteIntention | null =
          typeof corps.route === 'string' && ROUTES_INTENTION.has(corps.route as RouteIntention)
            ? (corps.route as RouteIntention)
            : null;
        const tools = Array.isArray(corps.tools) ? corps.tools.slice(0, 32) : undefined;
        const tool_choice = corps.tool_choice;
        const hedge = corps.hedge === true;
        compteurs.dernier_effort = effort && effort.length ? effort : compteurs.dernier_effort;
        compteurs.dernier_effort_appel = effort ?? '';
        const msgs = corps.messages as Message[];
        const params: ParamsCompletion = { msgs, temperature, max_tokens, modeleChoisi, effort, noCache, route, hedge, tools, tool_choice };

        const cleModele = modeleChoisi && modeleChoisi !== 'auto' ? modeleChoisi : (route ? `route:${route}` : 'auto');
        const cle = cleCache(cleModele, msgs, temperature, max_tokens, effort ?? '');
        if (CASSETTE_MODE === 'replay') {
          const hit = cassetteData.get(cle);
          if (hit) {
            statut = 200;
            return json({
              texte: hit.texte,
              duree_ms: 0,
              provider: hit.provider,
              model: hit.model,
              repli: false,
              fin: hit.fin,
              cassette: 'replay',
              ...(hit.tool_calls ? { tool_calls: hit.tool_calls } : {}),
            }, statut);
          }
          statut = 404;
          return reponseErreur(CODE.AUCUN_PROVIDER, statut, `cassette replay absente (${cle})`, chemin);
        }
        if (!noCache && !tools) {
          const enCache = cacheGet(cle);
          if (enCache !== null) {
            compteurs.complete_cache_servi += 1;
            statut = 200;
            return json({ texte: enCache.texte, duree_ms: Math.round(performance.now() - debut), code: CODE.CACHE_SERVI, provider: enCache.provider, model: enCache.model, repli: false, fin: enCache.fin }, statut);
          }
        }

        // Coalescence : deux requêtes identiques simultanées = un seul appel LLM.
        const cleVol = noCache ? `${cle}:nc` : cle;
        let tache = enVol.get(cleVol);
        if (!tache) {
          tache = (async () => {
            const resultat = await executerCompletion(params);
            let statutRes = 200;
            if (!resultat.ok) {
              statutRes = resultat.code === CODE.RATE_LIMITED || resultat.code === CODE.CIRCUIT_OUVERT || resultat.code === CODE.QUEUE_SATUREE
                ? 503 : resultat.code === CODE.TIMEOUT ? 504 : 502;
            }
            return { statut: statutRes, resultat };
          })();
          enVol.set(cleVol, tache);
          void tache.then(
            () => { if (enVol.get(cleVol) === tache) enVol.delete(cleVol); },
            () => { if (enVol.get(cleVol) === tache) enVol.delete(cleVol); },
          );
        }
        const { statut: statutRes, resultat } = await tache;

        if (resultat.ok) {
          compteurs.complete_ok += 1;
          compteurs.dernier_succes_ts = Date.now();
          compteurs.dernier_provider_succes = resultat.provider;
          if (!noCache && !tools) cachePut(cle, resultat.texte, resultat.fin, resultat.provider, resultat.model);
          sauverCassette(cle, { texte: resultat.texte, fin: resultat.fin, provider: resultat.provider, model: resultat.model, ...(resultat.tool_calls ? { tool_calls: resultat.tool_calls } : {}) });
          statut = 200;
          return json({
            texte: resultat.texte,
            duree_ms: resultat.duree_ms,
            provider: resultat.provider,
            model: resultat.model,
            repli: resultat.repli,
            fin: resultat.fin,
            ...(resultat.usage ? { usage: resultat.usage } : {}),
            ...(resultat.tool_calls ? { tool_calls: resultat.tool_calls } : {}),
          }, statut);
        }

        compteurs.derniere_erreur_ts = Date.now();
        compteurs.derniere_erreur_code = resultat.code;
        if (resultat.code === CODE.RATE_LIMITED) {
          compteurs.complete_rate_limited += 1;
          statut = 503;
        } else if (resultat.code === CODE.TIMEOUT) {
          compteurs.complete_timeout += 1;
          statut = 504;
        } else if (resultat.code === CODE.QUEUE_SATUREE) {
          compteurs.complete_rate_limited += 1;
          statut = 503;
        } else if (resultat.code === CODE.CIRCUIT_OUVERT) {
          compteurs.complete_circuit_ouvert += 1;
          statut = 503;
        } else {
          compteurs.complete_erreur += 1;
          statut = 502;
        }
        return reponseErreur(resultat.code, statutRes || statut, resultat.detail, chemin);
      }

      // ---------- POST /complete/stream (NDJSON de jetons) ----------
      if (requete.method === 'POST' && chemin === '/complete/stream') {
        const lecture = await lireJsonLimite(requete, CORPS_MAX_OCTETS);
        if (!lecture.ok) {
          statut = lecture.statut;
          return reponseErreur(CODE.REQUETE_INVALIDE, statut, lecture.detail, chemin);
        }
        const corps = lecture.valeur;
        const erreurMessages = validerMessages(corps.messages);
        if (erreurMessages) {
          statut = 400;
          return reponseErreur(CODE.REQUETE_INVALIDE, statut, erreurMessages, chemin);
        }
        if (corps.temperature !== undefined && (typeof corps.temperature !== 'number' || !Number.isFinite(corps.temperature) || corps.temperature < 0 || corps.temperature > 2)) {
          statut = 400;
          return reponseErreur(CODE.REQUETE_INVALIDE, statut, 'temperature invalide (0..2)', chemin);
        }
        if (corps.max_tokens !== undefined && (typeof corps.max_tokens !== 'number' || !Number.isInteger(corps.max_tokens) || corps.max_tokens < 1 || corps.max_tokens > 32_768)) {
          statut = 400;
          return reponseErreur(CODE.REQUETE_INVALIDE, statut, 'max_tokens invalide (1..32768)', chemin);
        }
        if (!modeleValide(corps.model)) {
          statut = 400;
          return reponseErreur(CODE.REQUETE_INVALIDE, statut, 'model invalide', chemin);
        }
        const routeStream: RouteIntention | null =
          typeof corps.route === 'string' && ROUTES_INTENTION.has(corps.route as RouteIntention)
            ? (corps.route as RouteIntention)
            : null;
        const modeleBrut = typeof corps.model === 'string' ? corps.model.trim() : '';
        const params: ParamsCompletion = {
          msgs: corps.messages as Message[],
          temperature: typeof corps.temperature === 'number' ? corps.temperature : 0.6,
          max_tokens: typeof corps.max_tokens === 'number' ? corps.max_tokens : 8192,
          modeleChoisi: modeleBrut && modeleBrut !== 'auto' ? modeleBrut : resoudreModeleParIntention(routeStream),
          effort: typeof corps.effort === 'string' && ['low', 'medium', 'high', 'xhigh', 'max'].includes(corps.effort) ? corps.effort : null,
          noCache: corps.no_cache === true,
          route: routeStream,
        };
        compteurs.complete_ok += 1;
        compteurs.dernier_succes_ts = Date.now();
        statut = 200;
        return creerFluxCompletion(params, requete, 'ndjson');
      }

      // ---------- POST /v1/chat/completions (façade OpenAI-compatible) ----------
      if (requete.method === 'POST' && chemin === '/v1/chat/completions') {
        const lecture = await lireJsonLimite(requete, CORPS_MAX_OCTETS);
        if (!lecture.ok) {
          return json({ error: { message: lecture.detail, code: 'REQUETE_INVALIDE' } }, lecture.statut);
        }
        const corps = lecture.valeur;
        const bruts = Array.isArray(corps.messages) ? corps.messages : null;
        if (!bruts) return json({ error: { message: 'messages requis', code: 'REQUETE_INVALIDE' } }, 400);
        const msgsOpenAI: Message[] = [];
        for (const m of bruts) {
          if (!m || typeof m !== 'object') return json({ error: { message: 'message invalide', code: 'REQUETE_INVALIDE' } }, 400);
          const role = (m as Record<string, unknown>).role;
          const contenuBrut = (m as Record<string, unknown>).content;
          let contenu = '';
          if (typeof contenuBrut === 'string') contenu = contenuBrut;
          else if (Array.isArray(contenuBrut)) {
            contenu = contenuBrut.map((x) => (x && typeof x === 'object' && typeof (x as Record<string, unknown>).text === 'string' ? (x as Record<string, unknown>).text : '')).join('');
          } else return json({ error: { message: 'content invalide', code: 'REQUETE_INVALIDE' } }, 400);
          if (role !== 'system' && role !== 'user' && role !== 'assistant') {
            return json({ error: { message: 'role invalide', code: 'REQUETE_INVALIDE' } }, 400);
          }
          msgsOpenAI.push({ role, content: contenu });
        }
        const erreurMessages = validerMessages(msgsOpenAI);
        if (erreurMessages) return json({ error: { message: erreurMessages, code: 'REQUETE_INVALIDE' } }, 400);
        const modeleDemande = typeof corps.model === 'string' ? corps.model.trim() : '';
        const modeleChoisi = modeleDemande && modeleDemande !== 'auto' && modeleValide(modeleDemande) ? modeleDemande : 'auto';
        const temperature = typeof corps.temperature === 'number' && Number.isFinite(corps.temperature) && corps.temperature >= 0 && corps.temperature <= 2 ? corps.temperature : 0.6;
        const maxBrut = typeof corps.max_tokens === 'number' ? corps.max_tokens : (typeof corps.max_completion_tokens === 'number' ? corps.max_completion_tokens : 8192);
        const max_tokens = Math.min(32_768, Math.max(1, Math.floor(Number.isFinite(maxBrut) ? maxBrut : 8192)));
        const effort = typeof corps.reasoning_effort === 'string' && ['low', 'medium', 'high', 'xhigh', 'max'].includes(corps.reasoning_effort) ? corps.reasoning_effort : null;
        const toolsOpenAI = Array.isArray(corps.tools) ? corps.tools.slice(0, 32) : undefined;
        const toolChoiceOpenAI = corps.tool_choice;
        const params: ParamsCompletion = { msgs: msgsOpenAI, temperature, max_tokens, modeleChoisi, effort, noCache: true, tools: toolsOpenAI, tool_choice: toolChoiceOpenAI };
        if (corps.stream === true) {
          statut = 200;
          return creerFluxCompletion(params, requete, 'openai');
        }
        const res = await executerCompletion(params);
        if (!res.ok) {
          const codeHttp = res.code === CODE.RATE_LIMITED || res.code === CODE.QUEUE_SATUREE || res.code === CODE.CIRCUIT_OUVERT ? 429 : res.code === CODE.TIMEOUT ? 504 : 502;
          return json({ error: { message: MESSAGES_NEUTRES[res.code] || MESSAGES_NEUTRES[CODE.UPSTREAM_ERREUR], code: res.code } }, codeHttp);
        }
        statut = 200;
        return json({
          id: `chatcmpl-${Date.now().toString(36)}`,
          object: 'chat.completion',
          created: Math.floor(Date.now() / 1000),
          model: res.model || modeleChoisi || 'athena',
          choices: [{
            index: 0,
            message: {
              role: 'assistant',
              content: res.texte,
              ...(res.tool_calls ? { tool_calls: res.tool_calls } : {}),
            },
            finish_reason: res.fin,
          }],
          usage: res.usage || null,
        }, statut);
      }

      // ---------- POST /search ----------
      if (requete.method === 'POST' && chemin === '/search') {
        const lecture = await lireJsonLimite(requete, CORPS_MAX_OCTETS);
        if (!lecture.ok) {
          statut = lecture.statut;
          return reponseErreur(CODE.REQUETE_INVALIDE, statut, lecture.detail, chemin);
        }
        const corps = lecture.valeur;

        const query = corps.query;
        if (typeof query !== 'string' || query.trim().length === 0 || query.length > 4000) {
          statut = 400;
          return reponseErreur(CODE.REQUETE_INVALIDE, statut, 'query invalide', chemin);
        }
        const num =
          typeof corps.num === 'number' && Number.isFinite(corps.num) && corps.num > 0
            ? Math.min(Math.floor(corps.num), 20)
            : 6;

        /* v2.3.0 : /search vérifie zaiDisponible(), a son PROPRE circuit et
           ses stats dédiées, un timeout court (10 s) et un budget total 12 s
           (avant : 2 × 30 s bloquants, hors circuit, sans vérif de config). */
        if (!zaiDisponible()) {
          statsSearch.erreurs += 1;
          statsSearch.dernier_statut = 'zai_indisponible';
          statsSearch.dernier_ts = Date.now();
          compteurs.search_echec += 1;
          compteurs.derniere_erreur_ts = Date.now();
          compteurs.derniere_erreur_code = 'RECHERCHE_INDISPONIBLE';
          statut = 503;
          return reponseErreur('RECHERCHE_INDISPONIBLE', statut, 'zai non configuré (.z-ai-config absent)', chemin);
        }
        const echeanceSearch = Date.now() + 12_000;
        let dernierDetail = 'inconnu';
        let okRecherche = false;
        let resultatsBruts: Array<Record<string, unknown>> = [];
        for (let tentative = 0; tentative < 2; tentative++) {
          if (Date.now() >= echeanceSearch) break;
          if (tentative > 0) {
            const pause = Math.min(delaiBackoff(0), Math.max(0, echeanceSearch - Date.now()));
            if (pause > 0) await sleep(pause);
          }
          if (!circuitSearch.disponible() || !circuitSearch.tenterSonde()) {
            dernierDetail = 'circuit recherche ouvert';
            break;
          }
          const slot = await limiteur.acquerir(echeanceSearch - Date.now());
          if (!slot) {
            circuitSearch.annulerSonde();
            dernierDetail = 'file saturée ou budget dépassé';
            break;
          }
          try {
            const reste = echeanceSearch - Date.now();
            if (reste <= 0) {
              circuitSearch.annulerSonde();
              dernierDetail = 'budget recherche dépassé';
              break;
            }
            const zai = await getZai();
            const resultats = await avecDelai(
              zai.functions.invoke('web_search', { query, num }) as Promise<
                Array<Record<string, unknown>>
              >,
              Math.min(10_000, reste),
            );
            resultatsBruts = Array.isArray(resultats) ? resultats : [];
            okRecherche = true;
            circuitSearch.succes();
            statsSearch.ok += 1;
            statsSearch.dernier_statut = 'ok';
            statsSearch.dernier_ts = Date.now();
            break;
          } catch (e: unknown) {
            dernierDetail = e instanceof Error ? e.message : String(e);
            circuitSearch.echec(false);
            statsSearch.erreurs += 1;
            statsSearch.dernier_statut = 'erreur';
            statsSearch.dernier_ts = Date.now();
          } finally {
            limiteur.relacher();
          }
        }
        if (okRecherche) {
          const liste = resultatsBruts.map((r) => ({
            titre: typeof r?.name === 'string' ? r.name : '',
            url: typeof r?.url === 'string' ? r.url : '',
            extrait: typeof r?.snippet === 'string' ? r.snippet : '',
          }));
          compteurs.search_ok += 1;
          compteurs.dernier_succes_ts = Date.now();
          statut = 200;
          return json({ resultats: liste }, statut);
        }
        compteurs.search_echec += 1;
        compteurs.derniere_erreur_ts = Date.now();
        compteurs.derniere_erreur_code = 'RECHERCHE_INDISPONIBLE';
        statut = 503;
        return reponseErreur('RECHERCHE_INDISPONIBLE', statut, dernierDetail.slice(0, 300), chemin);
      }

      // ---------- Aucun autre endpoint ----------
      statut = 404;
      return json(
        { erreur: 'Endpoint inconnu (routes : GET /sante, GET /statut, GET|POST /modeles, POST /complete, POST /complete/stream, POST /v1/chat/completions, POST /search)' },
        statut,
      );
    } catch (e: unknown) {
      // Filet : même ici, AUCUNE chaîne brute ne part vers le client.
      statut = 502;
      const brut = e instanceof Error ? e.message : String(e);
      console.error(`[llm-bridge] erreur inattendue ${chemin} : ${brut}`);
      return reponseErreur(CODE.UPSTREAM_ERREUR, statut, brut.slice(0, 300), chemin);
    } finally {
      const duree = Math.round(performance.now() - debut);
      console.log(`[llm-bridge] ${requete.method} ${chemin} -> ${statut} (${duree} ms)`);
    }
  },
});

console.log(`[llm-bridge] écoute sur http://127.0.0.1:${serveur.port} (v${VERSION}, cascade: pollinations→zai→zai-alt, HUD modèles, résilience: retry+limiteur+circuit/provider+cache)`);

// Arrêt propre (SIGINT / SIGTERM) : ferme l'écoute HTTP proprement.
function arretPropre(sig: string) {
  console.log(`[llm-bridge] arrêt propre (${sig})…`);
  try { serveur.stop(false); } catch { /* ignore */ }
  setTimeout(() => process.exit(0), 250);
}
process.on('SIGINT', () => arretPropre('SIGINT'));
process.on('SIGTERM', () => arretPropre('SIGTERM'));

// v2.2.0 (HUD) : découverte en arrière-plan au démarrage (catalogue cloud +
// scan locaux) — best-effort, jamais bloquant, silencieux si absent.
setTimeout(() => {
  tousLesModeles(true).catch(() => {
    /* silencieux : le HUD restera sur « auto » si rien n'est découvert */
  });
}, 1_500);
