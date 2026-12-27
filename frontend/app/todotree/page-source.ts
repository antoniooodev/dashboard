/**
 * Builds the page of the board from the published file of ToDoTree. The file
 * stays as it is: the parts of the dashboard enter at three known places, and
 * the page fails to build when a new version has moved one of them.
 */
export interface Parts {
  page: string;
  before: string;
  bridge: string;
  style: string;
  font: string;
}

const opening = "(() => {\n'use strict';\nif (window.__todotreeSignIn) return;";
const startup =
  "/* =====================================================================\n   STARTUP\n";
const closing = "\n})();\n</script>";

function replaceOnce(text: string, from: string, to: string) {
  const parts = text.split(from);
  if (parts.length !== 2)
    throw new Error(`ToDoTree changed around: ${from.trim().slice(0, 40)}`);
  return parts.join(to);
}

export function boardPage(
  { page, before, bridge, style, font }: Parts,
  nonce: string,
) {
  let html = replaceOnce(
    page,
    opening,
    "window.startToDoTree = () => {\n'use strict';",
  );
  html = replaceOnce(html, startup, bridge + "\n" + startup);
  html = replaceOnce(html, closing, "\n};\n</script>");
  html = html.replaceAll("<script>", `<script nonce="${nonce}">`);
  const face = `@font-face{font-family:"Archivo Variable";font-weight:100 900;src:url(data:font/woff2;base64,${font}) format("woff2")}`;
  // The last head and body: strings of the script mention others.
  const head = html.indexOf("</head>");
  if (head < 0) throw new Error("ToDoTree has no head.");
  return (
    html.slice(0, head) +
    `<style>${face}\n${style}</style><script nonce="${nonce}">${before}</script>` +
    html.slice(head)
  );
}
