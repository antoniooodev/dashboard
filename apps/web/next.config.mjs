const backend = process.env.CORE_API_ORIGIN || "http://127.0.0.1:4311";
const chat = process.env.CHAT_API_ORIGIN;
export default {
  agentRules: false,
  devIndicators: false,
  poweredByHeader: false,
  async rewrites() {
    return [
      { source: "/api/v1/:path*", destination: backend + "/api/v1/:path*" },
      ...(chat
        ? [
            {
              source: "/api/chat/v1/:path*",
              destination: chat + "/api/chat/v1/:path*",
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
    ];
  },
};
