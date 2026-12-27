import type { PDFFont, PDFPage } from "@cantoo/pdf-lib";
import { readMarkdown } from "../documenti/markdown.ts";

const page = { width: 595, height: 842, side: 64, top: 70, bottom: 70 };
const width = page.width - page.side * 2;

/**
 * Sets a note on A4 pages. The standard fonts of PDF hold western European
 * letters only, so `lost` counts the characters that became a question mark.
 */
export async function notePdf(title: string, markdown: string) {
  const { PDFDocument, StandardFonts, rgb } = await import("@cantoo/pdf-lib");
  const document = await PDFDocument.create();
  const plain = await document.embedFont(StandardFonts.Helvetica);
  const bold = await document.embedFont(StandardFonts.HelveticaBold);
  const fixed = await document.embedFont(StandardFonts.Courier);
  const known = new Set(plain.getCharacterSet());
  const ink = rgb(0.09, 0.09, 0.11);
  const pale = rgb(0.78, 0.78, 0.76);
  let lost = 0;
  let sheet!: PDFPage;
  let top = 0;
  const turn = () => {
    sheet = document.addPage([page.width, page.height]);
    top = page.height - page.top;
  };
  const room = (height: number) => {
    if (top - height < page.bottom) turn();
  };
  const clean = (text: string) =>
    [...text.replace(/\t/g, "  ").normalize("NFC")]
      .map((letter) => {
        if (letter === "\n" || known.has(letter.codePointAt(0)!)) return letter;
        // Joins and variants of emoji take no room of their own.
        if (/[\p{Mn}\p{Cf}]/u.test(letter)) return "";
        lost++;
        return "?";
      })
      .join("");
  /** Breaks a text into lines, and a word that is longer than one line. */
  function lines(text: string, font: PDFFont, size: number, space: number) {
    const fits = (line: string) => font.widthOfTextAtSize(line, size) <= space;
    return clean(text)
      .split("\n")
      .flatMap((part) => {
        const done: string[] = [];
        let line = "";
        for (const word of part.split(" ")) {
          const next = line ? line + " " + word : word;
          if (fits(next)) {
            line = next;
            continue;
          }
          if (line) done.push(line);
          line = "";
          for (const letter of word) {
            if (!fits(line + letter)) {
              done.push(line);
              line = "";
            }
            line += letter;
          }
        }
        return [...done, line];
      });
  }
  function write(
    text: string,
    { font = plain, size = 11, left = 0, mark = "" } = {},
  ) {
    const step = size * 1.45;
    lines(text, font, size, width - left).forEach((line, index) => {
      room(step);
      top -= step;
      const y = top + step * 0.28;
      if (mark && !index)
        sheet.drawText(mark, {
          x: page.side + left - 16,
          y,
          size,
          font,
          color: ink,
        });
      sheet.drawText(line, { x: page.side + left, y, size, font, color: ink });
    });
  }
  function table(rows: string[][]) {
    const columns = Math.max(...rows.map((row) => row.length));
    const wide = width / columns;
    rows.forEach((row, index) => {
      const font = index ? plain : bold;
      const cells = Array.from({ length: columns }, (_, column) =>
        lines(row[column] ?? "", font, 10, wide - 14),
      );
      const height = Math.max(...cells.map((cell) => cell.length)) * 14 + 10;
      room(height);
      top -= height;
      cells.forEach((cell, column) => {
        const x = page.side + column * wide;
        sheet.drawRectangle({
          x,
          y: top,
          width: wide,
          height,
          borderWidth: 0.7,
          borderColor: pale,
        });
        cell.forEach((line, at) =>
          sheet.drawText(line, {
            x: x + 7,
            y: top + height - 16 - at * 14,
            size: 10,
            font,
            color: ink,
          }),
        );
      });
    });
  }
  turn();
  document.setTitle(title);
  write(title, { font: bold, size: 22 });
  for (const block of readMarkdown(markdown, Infinity)) {
    top -= block.kind === "heading" ? 14 : 9;
    if (block.kind === "heading") {
      // A title does not stay alone at the foot of a page.
      room(60);
      write(block.text, { font: bold, size: block.level < 3 ? 15 : 12.5 });
    } else if (block.kind === "table") table(block.rows);
    else if (block.kind === "list")
      block.items.forEach((item, index) =>
        write(item, { left: 20, mark: block.ordered ? `${index + 1}.` : "•" }),
      );
    else if (block.kind === "checks")
      for (const { done, text } of block.items) {
        room(16);
        const y = top - 13;
        write(text, { left: 20 });
        sheet.drawRectangle({
          x: page.side + 2,
          y: Math.max(y, top + 3),
          width: 9,
          height: 9,
          borderWidth: 1,
          borderColor: ink,
          ...(done ? { color: ink } : {}),
        });
      }
    else if (block.kind === "quote") write(block.text, { left: 18 });
    else if (block.kind === "code") write(block.text, { font: fixed, size: 9 });
    else write(block.text);
  }
  return { bytes: await document.save(), lost };
}
