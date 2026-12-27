import type { PDFDocumentLoadingTask, PDFDocumentProxy } from "pdfjs-dist";
import { language, t } from "../../text";

/** Decoders and fonts that some documents need, from our own origin. */
const assets: Record<string, () => URL> = {
  "openjpeg.wasm": () =>
    new URL("pdfjs-dist/wasm/openjpeg.wasm", import.meta.url),
  "jbig2.wasm": () => new URL("pdfjs-dist/wasm/jbig2.wasm", import.meta.url),
  "qcms_bg.wasm": () =>
    new URL("pdfjs-dist/wasm/qcms_bg.wasm", import.meta.url),
  "FoxitDingbats.pfb": () =>
    new URL("pdfjs-dist/standard_fonts/FoxitDingbats.pfb", import.meta.url),
  "FoxitSymbol.pfb": () =>
    new URL("pdfjs-dist/standard_fonts/FoxitSymbol.pfb", import.meta.url),
};
class Assets {
  async fetch({ filename }: { filename: string }) {
    const response = assets[filename] && (await fetch(assets[filename]()));
    if (!response?.ok) throw new Error(`Unavailable: ${filename}`);
    return new Uint8Array(await response.arrayBuffer());
  }
}

/** Opens a PDF without running its scripts. */
export async function openPdf(
  source: { url: string } | { data: Uint8Array },
): Promise<PDFDocumentLoadingTask> {
  const pdf = await import("pdfjs-dist");
  pdf.GlobalWorkerOptions.workerSrc = new URL(
    "pdfjs-dist/build/pdf.worker.min.mjs",
    import.meta.url,
  ).href;
  return pdf.getDocument({
    ...source,
    // Storage verifies the whole object and serves it as an attachment.
    disableRange: true,
    maxImageSize: 40_000_000,
    enableXfa: false,
    BinaryDataFactory: Assets,
  });
}

/** The document with what was written on it. */
export async function writtenPdf(document: PDFDocumentProxy) {
  return document.annotationStorage.size
    ? document.saveDocument()
    : document.getData();
}

/** Names that the engine gives to its own controls, in the words of Forma. */
const names: [
  id: RegExp,
  attribute: string,
  name: (values: { page?: number; description?: string }) => string,
][] = [
  [/^pdfjs-page-landmark$/, "aria-label", ({ page = 0 }) => pageName(page)],
  [/^pdfjs-editor-remove-/, "title", () => t("Remove")],
  [/^pdfjs-free-text2$/, "aria-label", () => t("Text")],
  [/^pdfjs-editor-ink-editor$/, "aria-label", () => t("Drawing")],
  [/^pdfjs-editor-highlight-editor$/, "aria-label", () => t("Highlight")],
  [/^pdfjs-editor-stamp-editor$/, "aria-label", () => t("Picture")],
  [/^pdfjs-editor-signature-editor1$/, "aria-label", () => t("Signature")],
  [/^pdfjs-editor-resizer-/, "aria-label", () => t("Change the size")],
  [/^pdfjs-editor-color-?picker-/, "title", () => t("Color")],
];
const pageName = (page: number) => t("Page {page}", { page });

/** The engine asks for its words here, and never downloads any. */
export class Words {
  #observers = new Set<MutationObserver>();
  getLanguage = () => language();
  getDirection = () => "ltr" as const;
  get = async (ids: string | string[]) => (Array.isArray(ids) ? [] : "");
  translateOnce = async (element: Element) => this.#name(element);
  async translate(root: Element) {
    this.#all(root);
    const observer = new MutationObserver((changes) => {
      for (const { target, addedNodes } of changes) {
        if (target instanceof Element) this.#name(target);
        for (const node of addedNodes)
          if (node instanceof Element) this.#all(node);
      }
    });
    observer.observe(root, {
      childList: true,
      subtree: true,
      attributeFilter: ["data-l10n-id", "data-l10n-args"],
    });
    this.#observers.add(observer);
  }
  async destroy() {
    for (const observer of this.#observers) observer.disconnect();
    this.#observers.clear();
  }
  pause() {}
  resume() {}
  #all(root: Element) {
    this.#name(root);
    for (const element of root.querySelectorAll("[data-l10n-id]"))
      this.#name(element);
  }
  #name(element: Element) {
    const id = element.getAttribute("data-l10n-id");
    const known = id && names.find(([pattern]) => pattern.test(id));
    if (!known) return;
    const [, attribute, words] = known;
    const name = words(
      JSON.parse(element.getAttribute("data-l10n-args") ?? "{}"),
    );
    if (element.getAttribute(attribute) !== name)
      element.setAttribute(attribute, name);
    if (id === "pdfjs-free-text2")
      element.setAttribute("default-content", t("Write here"));
  }
}
