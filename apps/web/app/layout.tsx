import type { Metadata } from "next";
import "@fontsource-variable/inter/wght.css";
import "./global.css";
export const metadata: Metadata = {
  title: "Forma · Workspace",
  description: "Dashboard operativa del workspace",
};
export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="it">
      <body>{children}</body>
    </html>
  );
}
