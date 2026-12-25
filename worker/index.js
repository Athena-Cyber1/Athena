/* ============================================================
   Athéna — proxy CORS « providers » (Cloudflare Worker).

   Pourquoi : deux amonts refusent le navigateur —
   - api.tokenrouter.com renvoie 403 à TOUTE requête portant un
     Origin navigateur (blocage openresty côté serveur) ;
   - integrate.api.nvidia.com ne renvoie AUCUN en-tête CORS (ni
     Access-Control-Allow-Origin) hors sa propre origine :
     le fetch navigateur échoue en « Failed to fetch ».
   Ce Worker relaie côté serveur (sans Origin) et rejoute les
   en-têtes CORS nécessaires au navigateur de la Pages.

   Routage par préfixe de chemin (un amont = un monture) :
     /nvidia/v1/… → https://integrate.api.nvidia.com/v1/…
     /v1/…        → https://api.tokenrouter.com/v1/…   (rétrocompatible)

   Déploiement :
     cd worker && npx wrangler deploy
   ou : coller index.js dans Cloudflare Dashboard → Workers →
        Create Worker → Deploy, puis copier l'URL
        https://<nom>.<compte>.workers.dev

   Puis renseigner cette URL dans docs/keys.js :
     tokenrouter_proxy : "https://<url>/v1"
     nvidia_proxy      : "https://<url>/nvidia/v1"

   Sécurité (2026-12, audit S5) :
   - AUCUNE clé dans le dépôt ni dans le navigateur. Les secrets vivent
     dans le Worker :
       npx wrangler secret put NVIDIA_KEY        (clé nvapi-…)
       npx wrangler secret put TOKENROUTER_KEY   (clé sk-…)
       npx wrangler secret put PROXY_KEY         (optionnel : accès
         serveur-à-serveur sans Origin via x-athena-proxy-key)
   - Origin OBLIGATOIRE et sur liste blanche (Pages + localhost:3000) ;
     sans Origin, seule une requête portant x-athena-proxy-key == PROXY_KEY
     (si configuré) passe ;
   - allowlist stricte chemins/méthodes (GET /…/models, POST /…/chat/completions) ;
   - timeout amont 60 s, corps limité à 2 Mo (Content-Length) ;
   - rate-limit best-effort en mémoire par IP (30 req/min → 429) ;
   - aucune clé serveur injectée si le client fournit déjà Authorization ;
   - logs minimalistes, sans secret.
     ============================================================ */

const ROUTES = [
  { mount: '/nvidia', upstream: 'https://integrate.api.nvidia.com', secret: 'NVIDIA_KEY' },
  { mount: '', upstream: 'https://api.tokenrouter.com', secret: 'TOKENROUTER_KEY' }, // rétrocompat : /v1/…
];
/* Liste blanche EXPLICITE des origines navigateur autorisées. */
const ORIGINES_AUTORISEES = [
  'https://athena-cyber1.github.io',
  'http://localhost:3000',
  'http://127.0.0.1:3000',
];
/* Allowlist stricte chemins + méthodes (tout le reste → 404/405). */
const CHEMINS_AUTORISES = [
  { methode: 'GET', chemin: '/v1/models', route: 1 },
  { methode: 'POST', chemin: '/v1/chat/completions', route: 1 },
  { methode: 'GET', chemin: '/nvidia/v1/models', route: 0 },
  { methode: 'POST', chemin: '/nvidia/v1/chat/completions', route: 0 },
];
const TAILLE_CORPS_MAX = 2 * 1024 * 1024; // 2 Mo (compté sur le flux réel)
const TIMEOUT_GET_MS = 30_000;
const TIMEOUT_POST_MS = 300_000;         // 5 min pour le streaming raisonneur long
const RATE_LIMITE_MAX = 30;              // requêtes / minute / IP
const RATE_FENETRE_MS = 60_000;

async function lireCorpsBorne(request, maxOctets) {
  const declare = Number(request.headers.get('content-length') || 0);
  if (Number.isFinite(declare) && declare > maxOctets) {
    return { ok: false, statut: 413 };
  }
  if (!request.body) return { ok: true, corps: new Uint8Array(0) };
  const lecteur = request.body.getReader();
  const morceaux = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await lecteur.read();
      if (done) break;
      if (value && value.byteLength > 0) {
        total += value.byteLength;
        if (total > maxOctets) {
          try { await lecteur.cancel(); } catch (_) {}
          return { ok: false, statut: 413 };
        }
        morceaux.push(value);
      }
    }
  } catch (_) {
    return { ok: false, statut: 400 };
  }
  const out = new Uint8Array(total);
  let pos = 0;
  for (const m of morceaux) { out.set(m, pos); pos += m.byteLength; }
  return { ok: true, corps: out };
}

function origineAutorisee(origine) {
  return ORIGINES_AUTORISEES.includes(origine);
}

/* Accès serveur-à-serveur sans Origin : uniquement si PROXY_KEY est défini
   ET le header x-athena-proxy-key correspond (comparaison à temps constant). */
function cleProxyValide(request, env) {
  const attendu = env && env.PROXY_KEY ? String(env.PROXY_KEY) : '';
  if (!attendu) return false;
  const fourni = String(request.headers.get('x-athena-proxy-key') || '');
  if (fourni.length !== attendu.length) return false;
  let diff = 0;
  for (let i = 0; i < attendu.length; i++) diff |= fourni.charCodeAt(i) ^ attendu.charCodeAt(i);
  return diff === 0;
}

/* Rate-limit best-effort en mémoire (par isolate) par IP cliente.
   Map<ip, {debut, n}> ; purge paresseuse pour borner la mémoire. */
const compteursIp = new Map();
function rateLimite(ip) {
  const maintenant = Date.now();
  if (compteursIp.size > 5000) {
    for (const [cle, v] of compteursIp) {
      if (maintenant - v.debut > RATE_FENETRE_MS) compteursIp.delete(cle);
    }
  }
  let c = compteursIp.get(ip);
  if (!c || maintenant - c.debut >= RATE_FENETRE_MS) {
    c = { debut: maintenant, n: 0 };
    compteursIp.set(ip, c);
  }
  c.n += 1;
  if (c.n > RATE_LIMITE_MAX) {
    const reste = Math.max(1, Math.ceil((c.debut + RATE_FENETRE_MS - maintenant) / 1000));
    return { autorise: false, retryAfter: reste };
  }
  return { autorise: true, retryAfter: 0 };
}

const CORS = {
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'authorization, content-type, accept, x-athena-proxy-key',
  'Access-Control-Max-Age': '86400',
};

function corsHeaders(origine, extra) {
  const h = new Headers(CORS);
  /* Jamais '*' : on REFLETE l'origine autorisée (sinon le navigateur
     lit la valeur littérale et la refuse). */
  h.set('Access-Control-Allow-Origin', origine || '');
  h.set('Vary', 'Origin');
  if (extra) for (const [k, v] of Object.entries(extra)) h.set(k, v);
  return h;
}

function cheminAutorise(pathname, methode) {
  for (const c of CHEMINS_AUTORISES) {
    if (c.chemin === pathname) {
      if (c.methode === methode) return { ok: true, route: ROUTES[c.route] };
      return { ok: false, statut: 405 };
    }
  }
  return { ok: false, statut: 404 };
}

export default {
  async fetch(request, env) {
    const origine = request.headers.get('Origin') || '';
    const parCle = cleProxyValide(request, env);

    /* 1) Contrôle d'ORIGINE en tête : plus jamais d'accès ouvert sans Origin.
       Sans Origin : refusé sauf clé proxy serveur-à-serveur valide. */
    if (!origine && !parCle) {
      return new Response(
        JSON.stringify({ error: { message: 'origine requise', type: 'origin_required' } }),
        { status: 403, headers: corsHeaders('', { 'Content-Type': 'application/json' }) }
      );
    }
    if (origine && !origineAutorisee(origine)) {
      return new Response(
        JSON.stringify({ error: { message: 'origine non autorisee', type: 'origin_refused' } }),
        { status: 403, headers: corsHeaders('', { 'Content-Type': 'application/json' }) }
      );
    }
    const origineOk = origine && origineAutorisee(origine) ? origine : '';
    const cors = (extra) => corsHeaders(origineOk, extra);

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: cors() });
    }

    /* 2) Rate-limit best-effort par IP (cf-connecting-ip posé par Cloudflare). */
    const ip = request.headers.get('cf-connecting-ip') || 'inconnu';
    const limite = rateLimite(ip);
    if (!limite.autorise) {
      return new Response(
        JSON.stringify({ error: { message: 'trop de requetes', type: 'rate_limited' } }),
        { status: 429, headers: cors({ 'Content-Type': 'application/json', 'Retry-After': String(limite.retryAfter) }) }
      );
    }

    /* 3) Allowlist stricte chemins / méthodes. */
    const url = new URL(request.url);
    const cible = cheminAutorise(url.pathname, request.method);
    if (!cible.ok) {
      const message = cible.statut === 405 ? 'method not allowed' : 'not found';
      return new Response(message, { status: cible.statut, headers: cors() });
    }
    const route = cible.route;

    /* 4) Plafond de corps RÉEL sur le flux (anti-bypass chunked) : 2 Mo max. */
    let corpsBorne = undefined;
    if (request.method === 'POST') {
      const lu = await lireCorpsBorne(request, TAILLE_CORPS_MAX);
      if (!lu.ok) {
        return new Response(
          JSON.stringify({
            error: {
              message: lu.statut === 413 ? 'corps trop volumineux' : 'corps illisible',
              type: lu.statut === 413 ? 'payload_too_large' : 'bad_request',
            },
          }),
          { status: lu.statut, headers: cors({ 'Content-Type': 'application/json' }) }
        );
      }
      corpsBorne = lu.corps;
    }

    // On retire le montage (/nvidia) pour reconstituer le chemin amont (sans query brute).
    const chemin = url.pathname.slice(route.mount.length) || '/';

    // On reconstruit les en-têtes : JAMAIS d'Origin/Referer client
    // (c'est précisément ce que le 403 amont rejette).
    const headers = new Headers();
    const auth = request.headers.get('Authorization');
    if (auth) {
      headers.set('Authorization', auth); // clé client prioritaire : jamais de secret injecté en double
    } else if (env && route.secret && env[route.secret]) {
      headers.set('Authorization', 'Bearer ' + env[route.secret]); // secret serveur
    }
    const ct = request.headers.get('Content-Type');
    if (ct) headers.set('Content-Type', ct);
    // Accept transmis tel quel : indispensable pour le flux SSE
    // (Accept: text/event-stream) demandé par l'UI.
    const accept = request.headers.get('Accept');
    if (accept) headers.set('Accept', accept);

    try {
      const timeoutMs = request.method === 'POST' ? TIMEOUT_POST_MS : TIMEOUT_GET_MS;
      const upstream = await fetch(route.upstream + chemin, {
        method: request.method,
        headers,
        body: request.method === 'POST' ? corpsBorne : undefined,
        redirect: 'manual',
        signal: AbortSignal.timeout(timeoutMs),
      });
      const out = cors();
      const uct = upstream.headers.get('Content-Type');
      if (uct) out.set('Content-Type', uct);
      const rid = upstream.headers.get('x-request-id');
      if (rid) out.set('x-request-id', rid);
      /* En-têtes utiles en cas de redirection manuelle / 429. */
      const loc = upstream.headers.get('Location');
      if (loc) out.set('Location', loc);
      const retry = upstream.headers.get('Retry-After');
      if (retry) out.set('Retry-After', retry);
      // corps passé tel quel (stream) : SSE/NDJSON non cassés
      return new Response(upstream.body, { status: upstream.status, headers: out });
    } catch (e) {
      /* Le détail d'infrastructure (nom d'hôte amont, message réseau) ne
         franchit pas la frontière — il reste dans les logs du Worker. */
      console.error('proxy: echec amont', request.method, url.pathname, String((e && e.name) || 'erreur'));
      return new Response(
        JSON.stringify({ error: { message: 'service indisponible', type: 'proxy_error' } }),
        { status: 502, headers: cors({ 'Content-Type': 'application/json' }) }
      );
    }
  },
};
