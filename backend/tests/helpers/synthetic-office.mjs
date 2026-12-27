import { crc32, deflateRawSync } from "node:zlib";

/** A ZIP archive of these parts. `flags` marks each entry, as a password does. */
export function archive(parts, { flags = 0, declared } = {}) {
  const files = [];
  const listing = [];
  let offset = 0;
  for (const [name, content] of Object.entries(parts)) {
    const bytes = Buffer.from(content);
    const packed = deflateRawSync(bytes);
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0);
    head.writeUInt16LE(20, 4);
    head.writeUInt16LE(flags, 6);
    head.writeUInt16LE(8, 8);
    head.writeUInt32LE(crc32(bytes), 14);
    head.writeUInt32LE(packed.length, 18);
    head.writeUInt32LE(declared ?? bytes.length, 22);
    head.writeUInt16LE(Buffer.byteLength(name), 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(20, 4);
    head.copy(entry, 6, 4, 28);
    entry.writeUInt32LE(offset, 42);
    files.push(head, Buffer.from(name), packed);
    listing.push(entry, Buffer.from(name));
    offset += 30 + Buffer.byteLength(name) + packed.length;
  }
  const directory = Buffer.concat(listing);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length / 3, 8);
  end.writeUInt16LE(files.length / 3, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...files, directory, end]);
}

const types = {
  docx: "wordprocessingml.document",
  xlsx: "spreadsheetml.sheet",
  pptx: "presentationml.presentation",
};
const contentTypes = (kind) =>
  `<Types><Override ContentType="application/vnd.openxmlformats-officedocument.${types[kind]}.main+xml"/></Types>`;

/** The smallest Office documents that hold these words. */
export const officeParts = {
  docx: (words) => ({
    "[Content_Types].xml": contentTypes("docx"),
    "word/document.xml": `<w:document><w:body><w:p><w:r><w:t>${words}</w:t></w:r></w:p></w:body></w:document>`,
  }),
  xlsx: (words) => ({
    "[Content_Types].xml": contentTypes("xlsx"),
    "xl/workbook.xml":
      '<workbook><sheets><sheet name="Budget" sheetId="1"/></sheets></workbook>',
    "xl/sharedStrings.xml": `<sst><si><t>${words}</t></si></sst>`,
  }),
  pptx: (words) => ({
    "[Content_Types].xml": contentTypes("pptx"),
    "ppt/presentation.xml": "<p:presentation/>",
    "ppt/slides/slide1.xml": `<p:sld><a:p><a:r><a:t>${words}</a:t></a:r></a:p></p:sld>`,
  }),
};
