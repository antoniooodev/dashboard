import { readFile } from "node:fs/promises";
import { frontendPath, packagePath } from "../packages";
import { boardPage, type Parts } from "./page-source";

/**
 * Serves ToDoTree, the board of the dashboard. It runs in a frame without an
 * origin and without network: it reaches neither the session nor any service,
 * and receives its trees from the page around it.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

let parts: Promise<Parts> | undefined;
function load() {
  const text = (name: string) =>
    readFile(frontendPath("todotree", name), "utf8");
  return Promise.all([
    text("index.html"),
    text("before.js"),
    text("bridge.js"),
    text("forma.css"),
    readFile(
      packagePath("@fontsource-variable/archivo") +
        "/files/archivo-latin-wght-normal.woff2",
      "base64",
    ),
  ]).then(([page, before, bridge, style, font]) => ({
    page,
    before,
    bridge,
    style,
    font,
  }));
}

export async function GET() {
  const nonce = Buffer.from(crypto.randomUUID()).toString("base64");
  try {
    // Development reads the files again, so that a change shows at once.
    const source =
      process.env.NODE_ENV === "development"
        ? await load()
        : await (parts ??= load());
    return new Response(boardPage(source, nonce), {
      headers: {
        "Cache-Control": "no-store",
        "Content-Type": "text/html; charset=utf-8",
        "Content-Security-Policy": [
          "sandbox allow-scripts allow-downloads allow-modals",
          "default-src 'none'",
          `script-src 'nonce-${nonce}'`,
          "style-src 'unsafe-inline'",
          "img-src data: blob:",
          "font-src data:",
          "connect-src 'none'",
          "base-uri 'none'",
          "form-action 'none'",
          "frame-ancestors 'self'",
        ].join("; "),
        "X-Frame-Options": "SAMEORIGIN",
      },
    });
  } catch {
    parts = undefined;
    return new Response("Unavailable", { status: 503 });
  }
}
