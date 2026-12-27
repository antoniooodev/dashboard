import { NextResponse, type NextRequest } from "next/server";

/**
 * Sends a per-request Content Security Policy with each page. Next.js reads
 * the nonce from the request header and applies it to its own scripts; the
 * root layout applies it to the theme script.
 *
 * - Scripts run only with the nonce. 'strict-dynamic' lets the trusted
 *   bundles load their chunks, and 'wasm-unsafe-eval' lets the meeting
 *   background blur compile its WebAssembly. Development adds 'unsafe-eval'
 *   for React debugging.
 * - Styles allow inline attributes because components set computed sizes.
 * - Network access stays on the dashboard origin, including the meeting
 *   signal and chat streams over WebSocket.
 */
export async function proxy(request: NextRequest) {
  const origin = process.env.PUBLIC_ORIGIN
    ? new URL(process.env.PUBLIC_ORIGIN)
    : null;
  if (origin && process.env.CUSTOM_DOMAIN_ROUTING === "1") {
    const host = request.headers.get("host")?.toLowerCase();
    if (host !== origin.host) {
      const unavailable = () =>
        new NextResponse(null, {
          status: 404,
          headers: { "Cache-Control": "no-store" },
        });
      if (
        !host ||
        !/^[a-z0-9.-]{3,253}$/.test(host) ||
        request.nextUrl.pathname !== "/" ||
        !["GET", "HEAD"].includes(request.method)
      )
        return unavailable();
      const backend = process.env.CORE_API_ORIGIN || "http://127.0.0.1:4311";
      try {
        const response = await fetch(
          new URL(
            "/api/v1/workspace-entry/" + encodeURIComponent(host),
            backend,
          ),
          {
            cache: "no-store",
            redirect: "error",
            signal: AbortSignal.timeout(2000),
          },
        );
        if (!response.ok) return unavailable();
        const { workspace_id } = await response.json();
        if (
          typeof workspace_id !== "string" ||
          !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(workspace_id)
        )
          return unavailable();
        const destination = new URL("/", origin.origin);
        destination.searchParams.set("w", workspace_id);
        // Keep the canonical URL absolute even when Next's configured listen host matches it.
        const entry =
          '<!doctype html><html lang="en"><meta charset="utf-8"><title>Forma</title>' +
          '<main><h1>Forma</h1><a href="' +
          destination.href +
          '">Open workspace</a></main></html>';
        return new NextResponse(request.method === "HEAD" ? null : entry, {
          headers: {
            "Content-Type": "text/html; charset=utf-8",
            "Content-Security-Policy":
              "default-src 'none'; base-uri 'none'; frame-ancestors 'none'",
            "Cache-Control": "no-store",
            "Referrer-Policy": "no-referrer",
            Refresh: "0; url=" + destination.href,
          },
        });
      } catch {
        return unavailable();
      }
    }
  }
  const nonce = Buffer.from(crypto.randomUUID()).toString("base64");
  const secure = origin?.protocol === "https:";
  const host = origin?.host ?? request.headers.get("host") ?? "";
  const socket = (secure ? "wss://" : "ws://") + host;
  const development = process.env.NODE_ENV === "development";
  const vault = process.env.PERSONAL_VAULT_PREVIEW_ORIGIN;
  const policy = [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic' 'wasm-unsafe-eval'${development ? " 'unsafe-eval'" : ""}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' blob: data:",
    "font-src 'self'",
    `connect-src 'self' ${socket}`,
    "media-src 'self' blob:",
    "worker-src 'self' blob:",
    // The Vault stays on its own origin and shows inside this page.
    // WebKit also checks here the encrypted copy that its frame downloads.
    vault ? `frame-src 'self' blob: ${vault}` : "frame-src 'self' blob:",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    ...(secure ? ["upgrade-insecure-requests"] : []),
  ].join("; ");
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("x-nonce", nonce);
  requestHeaders.set("Content-Security-Policy", policy);
  const response = NextResponse.next({ request: { headers: requestHeaders } });
  response.headers.set("Content-Security-Policy", policy);
  return response;
}

export const config = {
  matcher: [
    "/",
    {
      source:
        "/((?!api/|internal/|mediapipe/|ocr/|todotree|art/|examples/|_next/static|_next/image|favicon.ico).*)",
      missing: [
        { type: "header", key: "next-router-prefetch" },
        { type: "header", key: "purpose", value: "prefetch" },
      ],
    },
  ],
};
