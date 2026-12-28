import { Worker } from "node:worker_threads";
import type { PoolClient } from "pg";
import { isLibraryText } from "./attachment-format.js";
import { officeKind, officeText } from "./office-archive.js";

const lengthLimit = 32768;

export function isLibraryIndexable(filename: string) {
  return isLibraryText(filename) || /\.(pdf|docx|xlsx|pptx)$/i.test(filename);
}

function pdfText(bytes: Buffer): Promise<string | null> {
  return new Promise((resolve) => {
    const worker = new Worker(
      new URL("./library-pdf-worker.js", import.meta.url),
      {
        workerData: Uint8Array.from(bytes),
        resourceLimits: {
          maxOldGenerationSizeMb: 64,
          maxYoungGenerationSizeMb: 16,
        },
        stdout: true,
        stderr: true,
      },
    );
    const timer = setTimeout(finish, 4000, null);
    function finish(text: string | null) {
      clearTimeout(timer);
      resolve(text);
      void worker.terminate();
    }
    worker.once("message", finish);
    worker.once("error", () => finish(null));
    worker.once("exit", () => finish(null));
  });
}

/** The words of a file for the search, or nothing for pictures and archives. */
export async function fileText(filename: string, bytes: Buffer) {
  const office = officeKind(filename);
  if (office) return officeText(office, bytes, lengthLimit);
  if (/\.pdf$/i.test(filename)) return pdfText(bytes);
  if (!isLibraryText(filename)) return null;
  return bytes
    .toString("utf8")
    .slice(0, lengthLimit)
    .replace(/[\uD800-\uDBFF]$/u, "");
}

export async function librarySearchText(
  db: PoolClient,
  workspace: string,
  folder: string,
  filename: string,
  bytes: Buffer,
) {
  if (!isLibraryIndexable(filename)) return null;
  const { rows } = await db.query(
    "SELECT 1 FROM storage_folders WHERE workspace_id=$1 AND id=$2 AND classification<>'restricted'",
    [workspace, folder],
  );
  return rows.length ? fileText(filename, bytes) : null;
}
