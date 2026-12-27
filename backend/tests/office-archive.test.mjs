import assert from "node:assert/strict";
import { test } from "node:test";
import { officeText, validOffice } from "../dist/office-archive.js";
import { archive, officeParts } from "./helpers/synthetic-office.mjs";

test("FILE-01 · Office documents are recognized by what they hold", () => {
  for (const kind of ["docx", "xlsx", "pptx"]) {
    const parts = officeParts[kind]("Trave &amp; bullone");
    const file = archive(parts);
    assert.equal(validOffice(kind, file), true, kind);
    assert.match(officeText(kind, file, 1000), /Trave & bullone/);
    for (const other of ["docx", "xlsx", "pptx"])
      if (other !== kind) assert.equal(validOffice(other, file), false);
    const refused = {
      macros: archive({ ...parts, "word/vbaProject.bin": "x" }),
      "macro type": archive({
        ...parts,
        "[Content_Types].xml": parts["[Content_Types].xml"].replace(
          "openxmlformats",
          "ms-word.document.macroEnabled",
        ),
      }),
      password: archive(parts, { flags: 1 }),
      "a path that leaves the archive": archive({ ...parts, "../x": "x" }),
      "more inside than allowed": archive(parts, { declared: 150 * 1048576 }),
      "a part larger than it declares": archive(parts, { declared: 5 }),
      "a cut end": file.subarray(0, file.length - 30),
      "no types": archive({ "word/document.xml": "x" }),
      "plain text": Buffer.from("PK\x03\x04 not an archive"),
    };
    for (const [name, bytes] of Object.entries(refused))
      assert.equal(validOffice(kind, bytes), false, `${kind}: ${name}`);
  }
});

test("FILE-07 · words that a sheet holds in its cells are found, and numbers are not", () => {
  const file = archive({
    ...officeParts.xlsx("Trave"),
    "xl/worksheets/sheet1.xml":
      '<worksheet><c r="A1"><v>184.5</v></c><c r="B1" t="inlineStr"><is><t>Piastra</t></is></c></worksheet>',
  });
  assert.equal(officeText("xlsx", file, 1000), "Trave Budget Piastra");
});

test("NFR-09 · the words of a document are cut at the limit", () => {
  const file = archive(officeParts.docx("parola ".repeat(5000)));
  assert.ok(officeText("docx", file, 1000).length <= 1000);
  assert.equal(officeText("docx", archive(officeParts.docx("")), 1000), null);
});
