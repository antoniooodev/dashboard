import { crc32, deflateRawSync, inflateRawSync } from "node:zlib";

const entryLimit = 5000;
const totalLimit = 200 * 1048576;
const partLimit = 16 * 1048576;

/** Archives may be larger than the files inside them. */
export const archiveLimit = 25 * 1048576;

export interface ZipEntry {
  name: string;
  method: number;
  packed: number;
  size: number;
  offset: number;
}

/** Reads the directory at the end of a ZIP archive, or returns nothing. */
export function readZip(bytes: Buffer): ZipEntry[] | null {
  if (!bytes.subarray(0, 4).equals(Buffer.from("PK\x03\x04", "latin1")))
    return null;
  const end = bytes.lastIndexOf("PK\x05\x06", undefined, "latin1");
  if (end < 0 || end + 22 > bytes.length) return null;
  const count = bytes.readUInt16LE(end + 10);
  let at = bytes.readUInt32LE(end + 16);
  if (!count || count > entryLimit) return null;
  const entries: ZipEntry[] = [];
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

/** The content of one entry, or nothing when it is damaged or too large. */
export function zipContent(bytes: Buffer, entry: ZipEntry): Buffer | null {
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

/** Two seconds are the finest step of the times inside an archive. */
function dosTime(date: Date) {
  return {
    time:
      (date.getUTCHours() << 11) |
      (date.getUTCMinutes() << 5) |
      (date.getUTCSeconds() >> 1),
    day:
      ((date.getUTCFullYear() - 1980) << 9) |
      ((date.getUTCMonth() + 1) << 5) |
      date.getUTCDate(),
  };
}

/** Packs files under their paths. Names are UTF-8. */
export function writeZip(files: { path: string; bytes: Buffer }[]) {
  const { time, day } = dosTime(new Date());
  const local: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const { path, bytes } of files) {
    const name = Buffer.from(path, "utf8");
    const deflated = deflateRawSync(bytes);
    // Pictures and PDFs are packed already.
    const packed = deflated.length < bytes.length ? deflated : bytes;
    const shared = Buffer.alloc(26);
    shared.writeUInt16LE(20, 0);
    shared.writeUInt16LE(0x0800, 2);
    shared.writeUInt16LE(packed === deflated ? 8 : 0, 4);
    shared.writeUInt16LE(time, 6);
    shared.writeUInt16LE(day, 8);
    shared.writeUInt32LE(crc32(bytes), 10);
    shared.writeUInt32LE(packed.length, 14);
    shared.writeUInt32LE(bytes.length, 18);
    shared.writeUInt16LE(name.length, 22);
    local.push(Buffer.from("PK\x03\x04", "latin1"), shared, name, packed);
    const rest = Buffer.alloc(14);
    rest.writeUInt32LE(offset, 10);
    central.push(
      Buffer.from("PK\x01\x02\x14\x00", "latin1"),
      shared,
      rest,
      name,
    );
    offset += 30 + name.length + packed.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.write("PK\x05\x06", "latin1");
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, directory, end]);
}
