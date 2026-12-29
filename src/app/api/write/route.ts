import { proxyAgentPost } from "@/lib/proxy-route";

export async function POST(req: Request) {
  return proxyAgentPost(req, {
    chemin: "/write",
    maxOctets: 3 * 1024 * 1024,
    timeoutMs: 30_000,
    siInjoignable: () =>
      Response.json(
        { erreur: "Agent local injoignable — démarrez : node mini-services/local-agent/index.js", port: 3020 },
        { status: 503, headers: { "Cache-Control": "no-store" } }
      ),
  });
}
