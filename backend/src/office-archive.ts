import { inflateRawSync } from "node:zlib";

/** The part that every file of a kind has, under its fixed name. */
const mainParts = {
  docx: "word/document.xml",
  xlsx: "xl/workbook.xml",
  pptx: "ppt/presentation.xml",
} as const;
export type OfficeKind = keyof typeof mainParts;

const entryLimit = 5000;
const totalLimit = 200 * 1048576;
const partLimit = 16 * 1048576;

interface Entry {
  name: string;
  method: number;
  packed: number;
  size: number;
  offset: number;
}

/** Reads the directory at the end of a ZIP archive, or returns nothing. */
function directory(bytes: Buffer): Entry[] | null {
  const end = bytes.lastIndexOf("PK\x05\x06", undefined, "latin1");
  if (end < 0 || end + 22 > bytes.length) return null;
  const count = bytes.readUInt16LE(end + 10);
  let at = bytes.readUInt32LE(end + 16);
  if (!count || count > entryLimit) return null;
  const entries: Entry[] = [];
  let total = 0;
  for (let index = 0; index < count; index++) {
    if (at + 46 > end || bytes.readUInt32LE(at) !== 0x02014b50) return null;
    const encrypted = bytes.readUInt16LE(at + 8) & 1;
    const nameLength = bytes.readUInt16LE(at + 28);
    const next =
      at +
      46 +
      nameLength +
      bytes.readUInt16LE(at + 30) +
      bytes.readUInt16LE(at + 32);
    const entry = {
      name: bytes.toString("utf8", at + 46, at + 46 + nameLength),
      method: bytes.readUInt16LE(at + 10),
      packed: bytes.readUInt32LE(at + 20),
      size: bytes.readUInt32LE(at + 24),
      offset: bytes.readUInt32LE(at + 42),
    };
    total += entry.size;
    if (
      encrypted ||
      next > end ||
      total > totalLimit ||
      ![0, 8].includes(entry.method) ||
      entry.name.startsWith("/") ||
      entry.name.split("/").includes("..")
    )
      return null;
    entries.push(entry);
    at = next;
  }
  return entries;
}

function part(bytes: Buffer, entry: Entry): Buffer | null {
  const { offset, packed, size, method } = entry;
  if (
    size > partLimit ||
    offset + 30 > bytes.length ||
    bytes.readUInt32LE(offset) !== 0x04034b50
  )
    return null;
  const start =
    offset +
    30 +
    bytes.readUInt16LE(offset + 26) +
    bytes.readUInt16LE(offset + 28);
  if (start + packed > bytes.length) return null;
  const content = bytes.subarray(start, start + packed);
  try {
    return method === 0
      ? content
      : inflateRawSync(content, { maxOutputLength: Math.max(1, size) });
  } catch {
    return null;
  }
}

/**
 * Checks that a file is the Office document that its name says, without
 * macros, without a password and without more inside than it declares.
 */
export function validOffice(kind: OfficeKind, bytes: Buffer) {
  if (!bytes.subarray(0, 4).equals(Buffer.from("PK\x03\x04", "latin1")))
    return false;
  const entries = directory(bytes);
  if (!entries) return false;
  const types = entries.find(({ name }) => name === "[Content_Types].xml");
  const listed = types && part(bytes, types)?.toString("utf8");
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
  const entries = directory(bytes);
  if (!entries) return null;
  let text = "";
  for (const entry of entries
    .filter(({ name }) => wordParts[kind].test(name))
    .sort((a, b) => a.name.localeCompare(b.name, "en", { numeric: true }))) {
    let xml = part(bytes, entry)?.toString("utf8");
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
