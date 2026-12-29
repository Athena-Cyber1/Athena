import { proxyAgentPost } from "@/lib/proxy-route";

export async function POST(req: Request) {
  return proxyAgentPost(req, {
    chemin: "/run",
    maxOctets: 64 * 1024,
    timeoutMs: 70_000,
    siInjoignable: () =>
      Response.json(
        { erreur: "Agent local injoignable — démarrez : node mini-services/local-agent/index.js --auto", port: 3020 },
        { status: 503, headers: { "Cache-Control": "no-store" } }
      ),
  });
}
