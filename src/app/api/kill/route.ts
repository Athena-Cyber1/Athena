import { proxyAgentPost } from "@/lib/proxy-route";

export async function POST(req: Request) {
  return proxyAgentPost(req, {
    chemin: "/kill",
    timeoutMs: 5_000,
    siInjoignable: () => Response.json({ arrets: 0, agent: false }, { status: 200 }),
  });
}
