import { proxyAgentGet } from "@/lib/proxy-route";

export async function GET(req: Request) {
  return proxyAgentGet(req, {
    chemin: "/list",
    exigeChemin: true,
    timeoutMs: 15_000,
  });
}
