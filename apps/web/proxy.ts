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
export function proxy(request: NextRequest) {
  const nonce = Buffer.from(crypto.randomUUID()).toString("base64");
  const origin = process.env.PUBLIC_ORIGIN
    ? new URL(process.env.PUBLIC_ORIGIN)
    : null;
  const secure = origin?.protocol === "https:";
  const host = origin?.host ?? request.headers.get("host") ?? "";
  const socket = (secure ? "wss://" : "ws://") + host;
  const development = process.env.NODE_ENV === "development";
  const policy = [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic' 'wasm-unsafe-eval'${development ? " 'unsafe-eval'" : ""}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' blob: data:",
    "font-src 'self'",
    `connect-src 'self' ${socket}`,
    "media-src 'self' blob:",
    "worker-src 'self' blob:",
    "frame-src 'self'",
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
    {
      source:
        "/((?!api/|internal/|mediapipe/|_next/static|_next/image|favicon.ico).*)",
      missing: [
        { type: "header", key: "next-router-prefetch" },
        { type: "header", key: "purpose", value: "prefetch" },
      ],
    },
  ],
};
