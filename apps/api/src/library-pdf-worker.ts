import { parentPort, workerData } from "node:worker_threads";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";

const maxLength = 32768;
const task = getDocument({
  data: workerData,
  disableFontFace: true,
  useSystemFonts: false,
  useWorkerFetch: false,
  useWasm: false,
  enableXfa: false,
  stopAtErrors: true,
  verbosity: 0,
});
try {
  const document = await task.promise;
  let text = "";
  for (let i = 1; i <= Math.min(document.numPages, 20); i++) {
    const page = await document.getPage(i);
    const { items } = await page.getTextContent();
    for (const item of items) {
      if ("str" in item) text += item.str + " ";
      if (text.length >= maxLength) break;
    }
    page.cleanup();
    if (text.length >= maxLength) break;
  }
  parentPort?.postMessage(
    text
      .slice(0, maxLength)
      .replace(/[\uD800-\uDBFF]$/u, "")
      .replaceAll("\0", "")
      .trim() || null,
  );
} catch {
  parentPort?.postMessage(null);
} finally {
  await task.destroy();
}
