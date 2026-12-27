import { existsSync, realpathSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";

/**
 * Serves the text recognition engine and its language data from the app's own
 * origin, out of the installed tesseract.js packages, so a scanned document
 * and the languages it is read in never leave the dashboard.
 */
export const runtime = "nodejs";

const languages = ["deu", "eng", "fra", "ita", "spa"];

/** Built by hand so the bundler does not resolve the packages at build time. */
function moduleDirectory(name: string) {
  for (let dir = process.cwd(), i = 0; i < 4; i += 1, dir = dirname(dir))
    for (const base of [dir, join(dir, "frontend")]) {
      const path = join(base, "node_modules", name);
      if (existsSync(path)) return realpathSync(path);
    }
  throw new Error(`${name} is not installed`);
}

function locate(file: string): [path: string, type: string] | null {
  if (file === "worker.min.js")
    return [
      join(moduleDirectory("tesseract.js"), "dist", file),
      "text/javascript",
    ];
  // pnpm keeps a package's dependencies beside it.
  if (/^tesseract-core(-relaxedsimd|-simd)?-lstm\.wasm\.js$/.test(file)) {
    const beside = join(moduleDirectory("tesseract.js"), "..");
    const core = join(beside, "tesseract.js-core");
    return [
      join(
        existsSync(core) ? core : moduleDirectory("tesseract.js-core"),
        file,
      ),
      "text/javascript",
    ];
  }
  const language = /^([a-z]{3})\.traineddata\.gz$/.exec(file)?.[1];
  if (language && languages.includes(language))
    return [
      join(
        moduleDirectory(`@tesseract.js-data/${language}`),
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
