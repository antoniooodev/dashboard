import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { packagePath } from "../../packages";

/**
 * Serves the text recognition engine and its language data from the app's own
 * origin, out of the installed tesseract.js packages, so a scanned document
 * and the languages it is read in never leave the dashboard.
 */
export const runtime = "nodejs";

const languages = ["deu", "eng", "fra", "ita", "spa"];

function locate(file: string): [path: string, type: string] | null {
  if (file === "worker.min.js")
    return [join(packagePath("tesseract.js"), "dist", file), "text/javascript"];
  // pnpm keeps a package's dependencies beside it.
  if (/^tesseract-core(-relaxedsimd|-simd)?-lstm\.wasm\.js$/.test(file)) {
    const beside = join(packagePath("tesseract.js"), "..");
    const core = join(beside, "tesseract.js-core");
    return [
      join(existsSync(core) ? core : packagePath("tesseract.js-core"), file),
      "text/javascript",
    ];
  }
  const language = /^([a-z]{3})\.traineddata\.gz$/.exec(file)?.[1];
  if (language && languages.includes(language))
    return [
      join(
        packagePath(`@tesseract.js-data/${language}`),
        "4.0.0_best_int",
        file,
      ),
      "application/gzip",
    ];
  return null;
}

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ file: string }> },
) {
  try {
    const found = locate((await params).file);
    if (!found) return new Response("Not found", { status: 404 });
    return new Response(new Uint8Array(await readFile(found[0])), {
      headers: {
        "Cache-Control": "public, max-age=604800",
        "Content-Type": found[1],
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch {
    return new Response("Unavailable", { status: 503 });
  }
}
