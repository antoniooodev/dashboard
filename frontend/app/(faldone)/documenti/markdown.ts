type Block =
  | { kind: "heading"; level: number; text: string }
  | { kind: "text" | "quote" | "code"; text: string }
  | { kind: "list"; ordered: boolean; items: string[] }
  | { kind: "checks"; items: { done: boolean; text: string }[] }
  | { kind: "table"; rows: string[][] };

/** Moves an escaped sign out of the way of the marks, and back. */
const kept = 0xe000;
const keep = (text: string) =>
  text.replace(/\\([!-/:-@[-`{-~])/g, (_, sign: string) =>
    String.fromCharCode(kept + sign.charCodeAt(0)),
  );
const back = (text: string) =>
  text.replace(/[\ue021-\ue07e]/g, (sign) =>
    String.fromCharCode(sign.charCodeAt(0) - kept),
  );

/** This page shows the shape of a text, so the marks inside its lines go away. */
const plain = (text: string) =>
  back(
    keep(text)
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/(\*\*|__|~~|`)(.+?)\1/g, "$2")
      .replace(/(^|\W)[*_]([^*_]+)[*_](?=\W|$)/g, "$1$2"),
  );

/** Reads the first blocks of a Markdown text, enough to show what it becomes. */
export function readMarkdown(markdown: string, limit = 60): Block[] {
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  const blocks: Block[] = [];
  const bullet = /^\s*[-*+]\s+(.*)$/;
  const number = /^\s*\d+[.)]\s+(.*)$/;
  const check = /^\[([ xX])\]\s*(.*)$/;
  let at = 0;
  const take = (pattern: RegExp) => {
    const found: string[] = [];
    for (let match; (match = pattern.exec(lines[at] ?? "")); at++)
      found.push(match[1]);
    return found;
  };
  while (at < lines.length && blocks.length < limit) {
    const line = lines[at];
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (!line.trim()) at++;
    else if (heading) {
      blocks.push({
        kind: "heading",
        level: heading[1].length,
        text: plain(heading[2]),
      });
      at++;
    } else if (/^\s*```/.test(line)) {
      const end = lines.findIndex(
        (entry, index) => index > at && /^\s*```/.test(entry),
      );
      const last = end < 0 ? lines.length : end;
      blocks.push({ kind: "code", text: lines.slice(at + 1, last).join("\n") });
      at = last + 1;
    } else if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      blocks.push({ kind: "text", text: "—" });
      at++;
    } else if (
      line.includes("|") &&
      /^\s*\|?[\s:|-]+$/.test(lines[at + 1] ?? "")
    ) {
      const rows: string[][] = [];
      for (; (lines[at] ?? "").includes("|"); at++)
        if (rows.length !== 1 || !/^\s*\|?[\s:|-]+$/.test(lines[at]))
          rows.push(
            lines[at]
              .replace(/^\s*\||\|\s*$/g, "")
              .split("|")
              .map((cell) => plain(cell.trim())),
          );
      blocks.push({ kind: "table", rows });
    } else if (bullet.test(line)) {
      const items = take(bullet);
      const checks = items.map((item) => check.exec(item));
      blocks.push(
        checks.every((entry) => entry !== null)
          ? {
              kind: "checks",
              items: checks.map(([, mark, text]) => ({
                done: mark !== " ",
                text: plain(text),
              })),
            }
          : { kind: "list", ordered: false, items: items.map(plain) },
      );
    } else if (number.test(line))
      blocks.push({
        kind: "list",
        ordered: true,
        items: take(number).map(plain),
      });
    else if (/^\s*>/.test(line))
      blocks.push({
        kind: "quote",
        text: plain(take(/^\s*>\s?(.*)$/).join(" ")),
      });
    else {
      const text = [line];
      for (
        at++;
        lines[at]?.trim() &&
        !/^\s*(#{1,6}\s|[-*+]\s|\d+[.)]\s|>|```)/.test(lines[at]);
        at++
      )
        text.push(lines[at]);
      blocks.push({ kind: "text", text: plain(text.join("\n")) });
    }
  }
  return blocks;
}
