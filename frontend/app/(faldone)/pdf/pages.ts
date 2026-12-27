import type { PDFDocument, PDFPage } from "@cantoo/pdf-lib";

export type PageChange =
  | { kind: "rotate" | "remove" | "blank"; page: number }
  | { kind: "move"; page: number; by: 1 | -1 }
  | { kind: "add"; page: number; bytes: Uint8Array };

const inherited = ["Resources", "MediaBox", "CropBox", "Rotate"];

/** Changes the pages, and leaves what they hold as it is. */
export async function changePages(bytes: Uint8Array, change: PageChange) {
  const { PDFDocument, PDFName, degrees } = await import("@cantoo/pdf-lib");
  const document = await PDFDocument.load(bytes, { updateMetadata: false });
  const index = change.page - 1;
  const page = document.getPage(index);
  /** The library forgets a page that it takes out, so this puts it back. */
  function move(document: PDFDocument, page: PDFPage, to: number) {
    // A page may take its size from the group that it leaves.
    for (const name of inherited) {
      const key = PDFName.of(name);
      const value = page.node.getInheritableAttribute(key);
      if (value) page.node.set(key, value);
    }
    document.removePage(index);
    document.context.assign(page.ref, page.node);
    document.insertPage(to, page);
  }
  if (change.kind === "rotate")
    page.setRotation(degrees((page.getRotation().angle + 90) % 360));
  else if (change.kind === "remove") document.removePage(index);
  else if (change.kind === "move") move(document, page, index + change.by);
  else if (change.kind === "blank") {
    const { width, height } = page.getSize();
    document.insertPage(index + 1, [width, height]);
  } else if (change.kind === "add") {
    const other = await PDFDocument.load(change.bytes);
    const added = await document.copyPages(other, other.getPageIndices());
    added.forEach((entry, at) => document.insertPage(index + 1 + at, entry));
  }
  return document.save();
}
