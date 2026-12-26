import type { Metadata, Viewport } from "next";
import { headers } from "next/headers";
import "@fontsource-variable/archivo/standard.css";
import "./faldone.css";
import "./styles/parts.css";
import "./styles/week.css";
import "./styles/tasks.css";
import "./styles/projects.css";
import "./styles/agenda.css";
import "./styles/documents.css";
import "./styles/notes.css";
import "./styles/expenses.css";
import "./styles/numbers.css";
import "./styles/warehouse.css";
import "./styles/messages.css";
import "./styles/meetings.css";
import "./styles/search.css";
import "./styles/administration.css";
import "./styles/profile.css";
import "./styles/platform.css";
import "./styles/entry.css";
import { themeScript } from "../theme";
import { Tints } from "./art";
import { CallProvider } from "./room/call";

export const metadata: Metadata = {
  title: "Forma",
  description: "Settimana, messaggi e lavoro del workspace",
};
export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#ebecea" },
    { media: "(prefers-color-scheme: dark)", color: "#111214" },
  ],
};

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
      <body>
        <Tints />
        <CallProvider>{children}</CallProvider>
      </body>
    </html>
  );
}
