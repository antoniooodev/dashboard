import type { Metadata, Viewport } from "next";
import { headers } from "next/headers";
import "@fontsource-variable/host-grotesk/wght.css";
import "@fontsource/fragment-mono/400.css";
import "../global.css";
import { IslandProvider } from "../island";
import { themeScript } from "../theme";
export const metadata: Metadata = {
  title: "Forma · Workspace",
  description: "Dashboard operativa del workspace",
};
export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f2f2f7" },
    { media: "(prefers-color-scheme: dark)", color: "#0d0d13" },
  ],
};
export default async function Layout({
  children,
}: {
  children: React.ReactNode;
}) {
  // The proxy issues one Content Security Policy nonce per request.
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  return (
    <html lang="it" suppressHydrationWarning>
      <head>
        <script
          nonce={nonce}
          dangerouslySetInnerHTML={{ __html: themeScript }}
        />
      </head>
      <body>
        <IslandProvider>{children}</IslandProvider>
      </body>
    </html>
  );
}
