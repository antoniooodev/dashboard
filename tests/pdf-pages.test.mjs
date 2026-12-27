import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { changePages } from "../frontend/app/(faldone)/pdf/pages.ts";

const { PDFDocument, StandardFonts } = createRequire(
  new URL("../frontend/package.json", import.meta.url),
)("@cantoo/pdf-lib");

/** Pages that tell each other apart by their width. */
async function pdf(...widths) {
  const document = await PDFDocument.create();
  const font = await document.embedFont(StandardFonts.Helvetica);
  for (const width of widths)
    document
      .addPage([width, 800])
      .drawText("Pagina " + width, { x: 20, y: 400, font, size: 12 });
  return document.save();
}
async function widths(bytes) {
  const document = await PDFDocument.load(bytes);
  for (const page of document.getPages())
    assert.ok(page.node.Contents() || page.getWidth() === 0);
  return document.getPages().map((page) => page.getWidth());
}

test("Pages move, leave and join without losing any", async () => {
  const three = await pdf(300, 400, 500);
  assert.deepEqual(
    await widths(await changePages(three, { kind: "move", page: 1, by: 1 })),
    [400, 300, 500],
  );
  assert.deepEqual(
    await widths(await changePages(three, { kind: "move", page: 3, by: -1 })),
    [300, 500, 400],
  );
  assert.deepEqual(
    await widths(await changePages(three, { kind: "remove", page: 2 })),
    [300, 500],
  );
  assert.deepEqual(
    await widths(
      await changePages(three, {
        kind: "add",
        page: 1,
        bytes: await pdf(600, 700),
      }),
    ),
    [300, 600, 700, 400, 500],
  );
});

test("A page turns by quarters, and an empty one follows its size", async () => {
  let bytes = await pdf(300);
  for (const angle of [90, 180, 270, 0]) {
    bytes = await changePages(bytes, { kind: "rotate", page: 1 });
    const document = await PDFDocument.load(bytes);
    assert.equal(document.getPage(0).getRotation().angle, angle);
  }
  const document = await PDFDocument.load(
    await changePages(bytes, { kind: "blank", page: 1 }),
  );
  assert.deepEqual(document.getPage(1).getSize(), { width: 300, height: 800 });
});

test("A page keeps the size that its group gave it", async () => {
  const lines = [
    "%PDF-1.4",
    "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj",
    "2 0 obj\n<< /Type /Pages /Kids [3 0 R 5 0 R] /Count 2 >>\nendobj",
    "3 0 obj\n<< /Type /Pages /Parent 2 0 R /Kids [4 0 R] /Count 1 /MediaBox [0 0 111 222] >>\nendobj",
    "4 0 obj\n<< /Type /Page /Parent 3 0 R >>\nendobj",
    "5 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 333 444] >>\nendobj",
    "trailer\n<< /Size 6 /Root 1 0 R >>\n%%EOF",
  ];
  const moved = await PDFDocument.load(
    await changePages(Buffer.from(lines.join("\n")), {
      kind: "move",
      page: 1,
      by: 1,
    }),
  );
  assert.deepEqual(
    moved.getPages().map((page) => page.getWidth()),
    [333, 111],
  );
});
