import { createHash } from "node:crypto";
import { existsSync, realpathSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";

/**
 * Serves the background-blur assets from the app's own origin, so meeting
 * participants' browsers never contact a CDN. The WebAssembly runtime comes
 * from the installed @mediapipe/tasks-vision package (a dependency of
 * @livekit/track-processors). The segmentation model is not published on
 * npm: the server fetches the pinned version once, checks its size and
 * SHA-256 digest and keeps it in memory.
 */
export const runtime = "nodejs";

const runtimeFiles: Record<string, string> = {
  "vision_wasm_internal.js": "text/javascript",
  "vision_wasm_internal.wasm": "application/wasm",
  "vision_wasm_nosimd_internal.js": "text/javascript",
  "vision_wasm_nosimd_internal.wasm": "application/wasm",
};
const model = {
  name: "selfie_segmenter.tflite",
  url: "https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_segmenter/float16/1/selfie_segmenter.tflite",
  sha256: "191ac9529ae506ee0beefa6b2c945a172dab9d07d1e802a290a4e4038226658b",
  size: 249537,
};
let modelBytes: Promise<Buffer> | null = null;

function wasmDirectory() {
  for (let dir = process.cwd(), i = 0; i < 4; i += 1, dir = dirname(dir)) {
    const manifest = join(
      dir,
      "node_modules",
      "@livekit",
      "track-processors",
      "package.json",
    );
    if (!existsSync(manifest)) continue;
    // pnpm keeps a package's dependencies beside it; plain installs hoist
    // them to the root node_modules. Paths are built by hand so the bundler
    // does not try to resolve the package at build time.
    const beside = join(
      dirname(realpathSync(manifest)),
      "..",
      "..",
      "@mediapipe",
      "tasks-vision",
      "wasm",
    );
    if (existsSync(beside)) return beside;
    const hoisted = join(
      dir,
      "node_modules",
      "@mediapipe",
      "tasks-vision",
      "wasm",
    );
    if (existsSync(hoisted)) return hoisted;
  }
  throw new Error("@livekit/track-processors is not installed");
}

async function loadModel() {
  const response = await fetch(model.url);
  if (!response.ok) throw new Error("Model download failed");
  const bytes = Buffer.from(await response.arrayBuffer());
  const digest = createHash("sha256").update(bytes).digest("hex");
  if (bytes.length !== model.size || digest !== model.sha256)
    throw new Error("Model integrity check failed");
  return bytes;
}

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ file: string }> },
) {
  const { file } = await params;
  const headers = {
    "Cache-Control": "public, max-age=86400",
    "X-Content-Type-Options": "nosniff",
  };
  try {
    if (file === model.name) {
      modelBytes ??= loadModel().catch((error) => {
        modelBytes = null;
        throw error;
      });
      return new Response(new Uint8Array(await modelBytes), {
        headers: { ...headers, "Content-Type": "application/octet-stream" },
      });
    }
    const type = runtimeFiles[file];
    if (!type) return new Response("Not found", { status: 404 });
    const bytes = await readFile(join(wasmDirectory(), file));
    return new Response(new Uint8Array(bytes), {
      headers: { ...headers, "Content-Type": type },
    });
  } catch {
    return new Response("Unavailable", { status: 503 });
  }
}
