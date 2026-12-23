import { BadRequestException } from "@nestjs/common";
import { crc32 } from "node:zlib";

const pngSignature = Buffer.from("89504e470d0a1a0a", "hex");
function validPng(bytes: Buffer) {
  if (!bytes.subarray(0, 8).equals(pngSignature)) return false;
  let offset = 8,
    imageData = false;
  while (offset + 12 <= bytes.length) {
    const size = bytes.readUInt32BE(offset),
      end = offset + 8 + size;
    if (
      end + 4 > bytes.length ||
      crc32(bytes.subarray(offset + 4, end)) !== bytes.readUInt32BE(end)
    )
      return false;
    const type = bytes.toString("ascii", offset + 4, offset + 8);
    if (offset === 8) {
      if (type !== "IHDR" || size !== 13) return false;
      const width = bytes.readUInt32BE(offset + 8),
        height = bytes.readUInt32BE(offset + 12);
      if (!width || !height || width * height > 16777216) return false;
    } else if (type === "IHDR") return false;
    if (type === "IDAT" && size > 0) imageData = true;
    offset = end + 4;
    if (type === "IEND")
      return size === 0 && imageData && offset === bytes.length;
  }
  return false;
}

function validPdf(bytes: Buffer) {
  if (!/^%PDF-(?:1\.[0-7]|2\.0)[\r\n]/.test(bytes.toString("latin1", 0, 9)))
    return false;
  const tailStart = Math.max(0, bytes.length - 1024);
  const trailer =
    /(?:^|[\r\n])startxref[ \t]*[\r\n]+(\d{1,7})[ \t]*[\r\n]+%%EOF[ \t\f\r\n]*$/.exec(
      bytes.toString("latin1", tailStart),
    );
  if (!trailer) return false;
  const reference = Number(trailer[1]);
  return reference >= 9 && reference < tailStart + trailer.index;
}

export function isLibraryText(filename: string) {
  return /\.(txt|md)$/i.test(filename);
}

export function attachmentContentType(
  filename: string,
  bytes: Buffer,
  library = false,
) {
  const name = filename.toLowerCase();
  if (name.endsWith(".pdf")) {
    if (validPdf(bytes)) return "application/pdf";
    throw new BadRequestException("Invalid PDF file");
  }
  if (name.endsWith(".png")) {
    if (validPng(bytes)) return "image/png";
    throw new BadRequestException("Invalid PNG file");
  }
  if (
    (name.endsWith(".txt") || (library && isLibraryText(name))) &&
    !bytes.includes(0)
  ) {
    try {
      new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      return "text/plain";
    } catch {
      throw new BadRequestException("Expected UTF-8");
    }
  }
  throw new BadRequestException("Unsupported file");
}
