import { proxyAgentGet } from "@/lib/proxy-route";

export async function GET(req: Request) {
  return proxyAgentGet(req, {
    chemin: "/read",
    exigeChemin: true,
    timeoutMs: 15_000,
  });
}
