import { readFileSync } from "node:fs";

const { version } = JSON.parse(
  readFileSync(new URL("./package.json", import.meta.url), "utf8"),
);
const backend = process.env.CORE_API_ORIGIN || "http://127.0.0.1:4311";
const chat = process.env.CHAT_API_ORIGIN;
const canonicalHostname =
  process.env.CUSTOM_DOMAIN_ROUTING === "1" && process.env.PUBLIC_ORIGIN
    ? RegExp.escape(new URL(process.env.PUBLIC_ORIGIN).hostname)
    : null;
const canonicalHost = canonicalHostname
  ? { has: [{ type: "host", value: canonicalHostname }] }
  : {};
// Addresses of the pages that Faldone replaced. Saved links still open.
const replaced = {
  "/precedente": "/",
  "/panoramica-piattaforma": "/piattaforma?section=health",
  "/gestione-workspace": "/piattaforma?section=workspaces",
  "/gestione-holding": "/piattaforma?section=holdings",
  "/ruoli-piattaforma": "/piattaforma?section=ownership",
  "/ruoli-workspace": "/piattaforma?section=roles",
  "/audit-piattaforma": "/piattaforma?section=logs",
  "/backup-e-ripristino": "/piattaforma?section=backups",
};
export default {
  agentRules: false,
  // The settings name the version in use.
  env: { FORMA_VERSION: version },
  devIndicators: false,
  poweredByHeader: false,
  experimental: {
    // The pages hold no data of their own, so one copy lasts for the visit.
    staleTimes: { dynamic: 86400, static: 86400 },
    // An archive of 25 MB travels as text. Next cuts longer requests in half.
    proxyClientMaxBodySize: "36mb",
  },
  async rewrites() {
    return [
      {
        source: "/api/v1/:path*",
        destination: backend + "/api/v1/:path*",
        ...canonicalHost,
      },
      ...(chat
        ? [
            {
              source: "/api/chat/v1/:path*",
              destination: chat + "/api/chat/v1/:path*",
              ...canonicalHost,
            },
          ]
        : []),
    ];
  },
  async redirects() {
    return Object.entries(replaced).map(([source, destination]) => ({
      source,
      destination,
      permanent: false,
    }));
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "same-origin" },
          { key: "X-Frame-Options", value: "DENY" },
          // A private workspace has no place in a search engine.
          { key: "X-Robots-Tag", value: "noindex, nofollow, noarchive" },
        ],
      },
      {
        // Only the board shows this page, in its own frame.
        source: "/todotree",
        headers: [{ key: "X-Frame-Options", value: "SAMEORIGIN" }],
      },
      {
        // Pictures keep their names, so a new one may take a day to arrive.
        source: "/art/:path*",
        headers: [
          {
            key: "Cache-Control",
            value: "public, max-age=86400, stale-while-revalidate=2592000",
          },
        ],
      },
      {
        // Core API responses set their own policy headers.
        source: "/:path((?!api/).*)",
        headers: [
          // Browsers ignore this header on plain HTTP development origins.
          {
            key: "Strict-Transport-Security",
            value: "max-age=63072000; includeSubDomains",
          },
          {
            key: "Permissions-Policy",
            value:
              "camera=(self), microphone=(self), display-capture=(self), fullscreen=(self), geolocation=(), payment=(), usb=(), serial=(), hid=(), bluetooth=(), midi=(), browsing-topics=()",
          },
          { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
          { key: "Cross-Origin-Resource-Policy", value: "same-origin" },
          { key: "Origin-Agent-Cluster", value: "?1" },
          { key: "X-Permitted-Cross-Domain-Policies", value: "none" },
        ],
      },
    ];
  },
};
