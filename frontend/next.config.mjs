const backend = process.env.CORE_API_ORIGIN || "http://127.0.0.1:4311";
const chat = process.env.CHAT_API_ORIGIN;
const canonicalHostname =
  process.env.CUSTOM_DOMAIN_ROUTING === "1" && process.env.PUBLIC_ORIGIN
    ? RegExp.escape(new URL(process.env.PUBLIC_ORIGIN).hostname)
    : null;
const canonicalHost = canonicalHostname
  ? { has: [{ type: "host", value: canonicalHostname }] }
  : {};
export default {
  agentRules: false,
  devIndicators: false,
  poweredByHeader: false,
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
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "same-origin" },
          { key: "X-Frame-Options", value: "DENY" },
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
