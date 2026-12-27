import type { Worker } from "tesseract.js";
import type { Language } from "../../languages";
import type { PagePicture } from "./engine";

/** The names that the recognition gives to the languages of Forma. */
export const scanLanguages: Record<Language, string> = {
  en: "eng",
  it: "ita",
  es: "spa",
  fr: "fra",
  de: "deu",
};
export interface ReadPage {
  page: number;
  text: string;
  /** A page that holds the words alone, unseen, where the picture has them. */
  layer: Uint8Array;
}

/**
 * Reads the words of pictures in this browser. The engine and its languages
 * come from our own origin, and the document goes nowhere.
 */
export async function recognize(
  pictures: PagePicture[],
  languages: Language[],
  step: (done: number) => void,
  signal: AbortSignal,
): Promise<ReadPage[]> {
  const { createWorker, OEM } = await import("tesseract.js");
  const read: ReadPage[] = [];
  let worker: Worker | undefined;
  const stop = () => void worker?.terminate();
  signal.addEventListener("abort", stop);
  try {
    worker = await createWorker(
      languages.map((language) => scanLanguages[language]),
      OEM.LSTM_ONLY,
      {
        workerPath: "/ocr/worker.min.js",
        corePath: "/ocr",
        langPath: "/ocr",
        workerBlobURL: false,
      },
      // The languages come without lists of words of their own.
      { user_words_suffix: "", user_patterns_suffix: "" } as object,
    );
    for (const { page, draw } of pictures) {
      signal.throwIfAborted();
      const { data } = await worker.recognize(
        await draw(),
        { pdfTextOnly: true },
        { text: true, pdf: true },
      );
      read.push({
        page,
        text: data.text.trim(),
        layer: Uint8Array.from(data.pdf ?? []),
      });
      step(read.length);
    }
    signal.throwIfAborted();
    return read;
  } finally {
    signal.removeEventListener("abort", stop);
    await worker?.terminate();
  }
}

/** Lays the words that were read over the pages they come from. */
export async function withWords(bytes: Uint8Array, pages: ReadPage[]) {
  const { PDFDocument, degrees } = await import("@cantoo/pdf-lib");
  const document = await PDFDocument.load(bytes, { updateMetadata: false });
  for (const { page: index, text, layer } of pages) {
    if (!text || !layer.length) continue;
    const page = document.getPage(index);
    const [words] = await document.embedPdf(layer);
    const { x, y, width, height } = page.getCropBox();
    // The words were read upright, and the page may be stored on its side.
    const turn = ((page.getRotation().angle % 360) + 360) % 360;
    const aside = turn % 180 !== 0;
    page.drawPage(words, {
      x: x + (turn === 90 || turn === 180 ? width : 0),
      y: y + (turn === 180 || turn === 270 ? height : 0),
      width: aside ? height : width,
      height: aside ? width : height,
      rotate: degrees(turn),
    });
  }
  return document.save();
}

/** Sets a picture on a page, so that it can be written on and signed. */
export async function pictureToPdf(bytes: Uint8Array, filename: string) {
  const { PDFDocument } = await import("@cantoo/pdf-lib");
  const document = await PDFDocument.create();
  const picture = /\.png$/i.test(filename)
    ? await document.embedPng(bytes)
    : await document.embedJpg(bytes);
  // As long as a sheet of paper, whatever the camera made.
  const scale = 842 / Math.max(picture.width, picture.height);
  const size = { width: picture.width * scale, height: picture.height * scale };
  document
    .addPage([size.width, size.height])
    .drawImage(picture, { x: 0, y: 0, ...size });
  return document.save();
}
