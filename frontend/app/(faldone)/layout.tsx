import type { Metadata, Viewport } from "next";
import { cookies, headers } from "next/headers";
import "@fontsource-variable/archivo/standard.css";
import "./faldone.css";
import "./styles/parts.css";
import "./styles/windows.css";
import "./styles/board.css";
import "./styles/tasks.css";
import "./styles/projects.css";
import "./styles/agenda.css";
import "./styles/documents.css";
import "./styles/desk.css";
import "./styles/reader.css";
import "./styles/notes.css";
import "./styles/expenses.css";
import "./styles/numbers.css";
import "./styles/warehouse.css";
import "./styles/messages.css";
import "./styles/chat-window.css";
import "./styles/meetings.css";
import "./styles/calls.css";
import "./styles/notifications.css";
import "./styles/search.css";
import "./styles/administration.css";
import "./styles/profile.css";
import "./styles/platform.css";
import "./styles/entry.css";
import { isLanguage, languageCookie, mainLanguage } from "../languages";
import { TextProvider } from "../text-provider";
import { themeScript } from "../theme";
import { Tints } from "./art";
import { VaultProvider } from "./cassaforte/frame";
import { ChatWindowProvider } from "./messaggi/chat-window";
import { CallProvider } from "./room/call";

export const metadata: Metadata = {
  title: "Forma",
  description: "The board, messages and work of your workspace",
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
  const wanted = (await cookies()).get(languageCookie)?.value;
  const language = isLanguage(wanted) ? wanted : mainLanguage;
  return (
    <html lang={language} suppressHydrationWarning>
      <head>
        <script
          nonce={nonce}
          dangerouslySetInnerHTML={{ __html: themeScript }}
        />
      </head>
      <body>
        <Tints />
        <TextProvider language={language}>
          <CallProvider>
            <VaultProvider>
              <ChatWindowProvider>{children}</ChatWindowProvider>
            </VaultProvider>
          </CallProvider>
        </TextProvider>
      </body>
    </html>
  );
}
