import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { PAGES_INDEX_HTML } from "@/lib/pages-index-html";

/**
 * Proxy Next 16 (ex-middleware.ts) :
 *  - en-têtes de sécurité sur toutes les réponses (dont CSP) ;
 *  - GET / sert docs/index.html octet à octet (parité 100 % GitHub Pages).
 */

/* v1.3.8 (sécurité) : CSP raisonnable. `unsafe-inline` reste requis par
   l'hydratation Next et les styles inline du shell ; `unsafe-eval` n'est
   ajouté qu'hors production (outils de dev Next). connect-src liste
   explicitement les providers LLM directs + le Worker + le relais local. */
const CSP = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net${process.env.NODE_ENV === "production" ? " 'wasm-unsafe-eval'" : " 'unsafe-eval' 'wasm-unsafe-eval'"}`,
  "worker-src 'self' blob:",
  "connect-src 'self' ipc: http://ipc.localhost https://ipc.localhost http://127.0.0.1:3020 http://localhost:3020 http://127.0.0.1:11434 http://localhost:11434 http://127.0.0.1:1234 http://localhost:1234 https://r.jina.ai https://cdn.jsdelivr.net https://api.openai.com https://api.groq.com https://openrouter.ai https://api.deepseek.com https://api.mistral.ai https://api.together.xyz https://generativelanguage.googleapis.com https://api.cerebras.ai https://api.studio.nebius.ai https://api.x.ai https://api.tokenrouter.com https://text.pollinations.ai https://athena.amineelbekkai8.workers.dev https://integrate.api.nvidia.com",
  "img-src 'self' data: blob: https:",
  "media-src 'self' data: blob:",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' data: https://fonts.gstatic.com",
  "frame-src 'self' blob: data:",
  "object-src 'self' blob: data:",
  "base-uri 'self'",
  "form-action 'self'",
].join("; ");

export default function proxy(request: NextRequest) {
  const url = request.nextUrl;

  if (request.method === "GET" && (url.pathname === "/" || url.pathname === "/index.html")) {
    return new NextResponse(PAGES_INDEX_HTML, {
      status: 200,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Content-Security-Policy": CSP,
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "strict-origin-when-cross-origin",
        "X-Frame-Options": "SAMEORIGIN",
        "Permissions-Policy": "camera=(), microphone=()",
        "Cache-Control": "no-cache",
      },
    });
  }

  const res = NextResponse.next();
  res.headers.set("Content-Security-Policy", CSP);
  res.headers.set("X-Content-Type-Options", "nosniff");
  res.headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  res.headers.set("X-Frame-Options", "SAMEORIGIN");
  res.headers.set("Permissions-Policy", "camera=(), microphone=()");
  return res;
}

export const config = {
  matcher: "/((?!_next/static|_next/image|favicon.ico).*)",
};
