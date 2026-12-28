import { readZip, zipContent } from "./zip-archive.js";

/** The part that every file of a kind has, under its fixed name. */
const mainParts = {
  docx: "word/document.xml",
  xlsx: "xl/workbook.xml",
  pptx: "ppt/presentation.xml",
} as const;
export type OfficeKind = keyof typeof mainParts;

/**
 * Checks that a file is the Office document that its name says, without
 * macros, without a password and without more inside than it declares.
 */
export function validOffice(kind: OfficeKind, bytes: Buffer) {
  const entries = readZip(bytes);
  if (!entries) return false;
  const types = entries.find(({ name }) => name === "[Content_Types].xml");
  const listed = types && zipContent(bytes, types)?.toString("utf8");
  return Boolean(
    listed &&
    !/macroEnabled/i.test(listed) &&
    entries.some(({ name }) => name === mainParts[kind]) &&
    !entries.some(({ name }) => /vbaProject\.bin$/i.test(name)),
  );
}

const wordParts: Record<OfficeKind, RegExp> = {
  docx: /^word\/(document|header\d*|footer\d*|footnotes)\.xml$/,
  xlsx: /^xl\/(sharedStrings|workbook|worksheets\/sheet\d+)\.xml$/,
  pptx: /^ppt\/slides\/slide\d+\.xml$/,
};
const letters: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};

/** The words of an Office document, in the order of its parts. */
export function officeText(
  kind: OfficeKind,
  bytes: Buffer,
  limit: number,
): string | null {
  const entries = readZip(bytes);
  if (!entries) return null;
  let text = "";
  for (const entry of entries
    .filter(({ name }) => wordParts[kind].test(name))
    .sort((a, b) => a.name.localeCompare(b.name, "en", { numeric: true }))) {
    let xml = zipContent(bytes, entry)?.toString("utf8");
    if (!xml) continue;
    // Beside its numbers, a sheet may hold words that are in no other part.
    if (entry.name.startsWith("xl/worksheets/"))
      xml = (xml.match(/<is>.*?<\/is>/gs) ?? []).join(" ");
    text +=
      xml
        // Sheets have their names in an attribute.
        .replace(/<sheet [^>]*\bname="([^"]*)"[^>]*>/g, " $1 ")
        // Paragraphs, rows and breaks part the words. Runs do not.
        .replace(/<\/(?:w:p|a:p|si|w:tc)>|<(?:w:tab|w:br|a:br)\b[^>]*>/g, " ")
        .replace(/<[^>]*>/g, "")
        .replace(/&(#x[\da-f]+|#\d+|\w+);/gi, (_, name: string) => {
          if (!name.startsWith("#")) return letters[name] ?? " ";
          const code = /^#x/i.test(name)
            ? parseInt(name.slice(2), 16)
            : Number(name.slice(1));
          return code > 31 && code < 0x110000
            ? String.fromCodePoint(code)
            : " ";
        }) + " ";
    if (text.length >= limit) break;
  }
  return (
    text
      .replaceAll("\0", "")
      .replace(/\s+/g, " ")
      .slice(0, limit)
      .replace(/[\uD800-\uDBFF]$/u, "")
      .trim() || null
  );
}

export const officeKind = (filename: string) =>
  /\.(docx|xlsx|pptx)$/i.exec(filename)?.[1].toLowerCase() as
    OfficeKind | undefined;
