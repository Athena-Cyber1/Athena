import { garderOrigine, reponseRefus } from "@/lib/secu";

/**
 * /api/modeles — Route Next.js légère (en mode navigateur/desktop, la découverte
 * dynamique live des modèles par clé API est assurée par `docs/provider-discovery.js`
 * et `docs/api-shim.js` sans dépendre de l'ancien sidecar Python :3010).
 */
export async function GET(req: Request) {
  const garde = garderOrigine(req);
  if (!garde.ok) return reponseRefus(garde.raison ?? "origine non autorisée");
  return Response.json(
    { dispo: true, modeles: [] },
    { headers: { "Cache-Control": "no-store" } }
  );
}

export async function POST(req: Request) {
  const garde = garderOrigine(req);
  if (!garde.ok) return reponseRefus(garde.raison ?? "origine non autorisée");
  return Response.json(
    { dispo: true, modeles: [] },
    { headers: { "Cache-Control": "no-store" } }
  );
}
