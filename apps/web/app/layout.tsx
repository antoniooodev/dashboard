import type { Metadata, Viewport } from "next";
import { headers } from "next/headers";
import "@fontsource-variable/host-grotesk/wght.css";
import "@fontsource/fragment-mono/400.css";
import "./global.css";
import { IslandProvider } from "./island";
export const metadata: Metadata = {
  title: "Forma · Workspace",
  description: "Dashboard operativa del workspace",
};
export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f3f4f5" },
    { media: "(prefers-color-scheme: dark)", color: "#0b0c0e" },
  ],
};
// Applies the stored or system theme before first paint. The dashboard
// keeps the attribute in sync after hydration.
const themeScript = `try{var t=localStorage.getItem("theme");document.documentElement.dataset.theme=t==="dark"||(!t&&matchMedia("(prefers-color-scheme: dark)").matches)?"dark":"light"}catch(e){}`;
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
