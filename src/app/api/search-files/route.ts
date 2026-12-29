import { proxyAgentGet } from "@/lib/proxy-route";

export async function GET(req: Request) {
  return proxyAgentGet(req, {
    chemin: "/search-files",
    timeoutMs: 10_000,
  });
}
