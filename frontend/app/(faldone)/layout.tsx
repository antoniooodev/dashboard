import type { Metadata, Viewport } from "next";
import { headers } from "next/headers";
import "@fontsource-variable/archivo/standard.css";
import "./faldone.css";
import { themeScript } from "../theme";

export const metadata: Metadata = {
  title: "Forma · Settimana",
  description: "La settimana del workspace, divisa per progetto",
};
export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#ffffff" },
    { media: "(prefers-color-scheme: dark)", color: "#1a1a1a" },
  ],
};

/**
 * Root layout of the Faldone screens. It is separate from the (forma) layout
 * so the two style sheets never load on the same page.
 */
export default async function FaldoneLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  return (
    <html lang="it" suppressHydrationWarning>
      <head>
        <script
          nonce={nonce}
          dangerouslySetInnerHTML={{ __html: themeScript }}
        />
      </head>
      <body>{children}</body>
    </html>
  );
}
