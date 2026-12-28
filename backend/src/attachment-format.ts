import { BadRequestException } from "@nestjs/common";
import { crc32 } from "node:zlib";
import { officeKind, validOffice, type OfficeKind } from "./office-archive.js";
import { readZip } from "./zip-archive.js";

const officeTypes: Record<OfficeKind, string> = {
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};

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

/** Walks the segments of a JPEG up to its picture data, then checks the end. */
function validJpeg(bytes: Buffer) {
  if (bytes.length < 4 || bytes.readUInt16BE(0) !== 0xffd8) return false;
  let offset = 2,
    sized = false;
  while (offset + 4 <= bytes.length) {
    if (bytes[offset] !== 0xff) return false;
    const marker = bytes[offset + 1];
    if (marker === 0xff) {
      offset++;
      continue;
    }
    const size = bytes.readUInt16BE(offset + 2);
    if (size < 2 || offset + 2 + size > bytes.length) return false;
    // Frame headers, without the tables that share their range of markers.
    if (
      marker >= 0xc0 &&
      marker <= 0xcf &&
      ![0xc4, 0xc8, 0xcc].includes(marker)
    ) {
      if (size < 8) return false;
      const height = bytes.readUInt16BE(offset + 5),
        width = bytes.readUInt16BE(offset + 7);
      if (!width || !height || width * height > 67108864) return false;
      sized = true;
    }
    if (marker === 0xda)
      return (
        sized && bytes.lastIndexOf("\xff\xd9", undefined, "latin1") > offset
      );
    offset += 2 + size;
  }
  return false;
}

function validPdf(bytes: Buffer) {
  if (!/^%PDF-(?:1\.[0-7]|2\.0)[\r\n]/.test(bytes.toString("latin1", 0, 9)))
    return false;
  const tailStart = Math.max(0, bytes.length - 1024);
  const trailer =
    /(?:^|[\r\n])startxref[ \t]*[\r\n]+(\d{1,8})[ \t]*[\r\n]+%%EOF[ \t\f\r\n]*$/.exec(
      bytes.toString("latin1", tailStart),
    );
  if (!trailer) return false;
  const reference = Number(trailer[1]);
  return reference >= 9 && reference < tailStart + trailer.index;
}

export function isLibraryText(filename: string) {
  return /\.(txt|md|csv)$/i.test(filename);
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
  if (/\.jpe?g$/.test(name)) {
    if (validJpeg(bytes)) return "image/jpeg";
    throw new BadRequestException("Invalid JPEG file");
  }
  if (library && name.endsWith(".zip")) {
    if (readZip(bytes)) return "application/zip";
    throw new BadRequestException("Invalid archive");
  }
  const office = officeKind(name);
  if (office) {
    if (validOffice(office, bytes)) return officeTypes[office];
    throw new BadRequestException("Invalid Office file");
  }
  if (
    (/\.(txt|csv)$/.test(name) || (library && isLibraryText(name))) &&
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
