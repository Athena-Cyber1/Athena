import { proxyAgentPost } from "@/lib/proxy-route";

export async function POST(req: Request) {
  return proxyAgentPost(req, {
    chemin: "/grep",
    maxOctets: 64 * 1024,
    timeoutMs: 20_000,
  });
}
