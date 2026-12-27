import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { readMarkdown } from "../frontend/app/(faldone)/documenti/markdown.ts";

test("Markdown becomes titles, texts, lists, checks and tables", () => {
  assert.deepEqual(
    readMarkdown(
      [
        "# Piano",
        "Testo **forte** e *lieve*,\ncon [un link](https://example.test) e \\[cliente\\].",
        "- uno\n- due",
        "1. primo\n2) secondo",
        "- [x] fatto\n- [ ] da fare",
        "| A | B |\n| --- | :-: |\n| 1 | 2 \\* |",
        "> citazione",
        "```js\nconst a = 1;\n```",
      ].join("\n\n"),
    ),
    [
      { kind: "heading", level: 1, text: "Piano" },
      { kind: "text", text: "Testo forte e lieve,\ncon un link e [cliente]." },
      { kind: "list", ordered: false, items: ["uno", "due"] },
      { kind: "list", ordered: true, items: ["primo", "secondo"] },
      {
        kind: "checks",
        items: [
          { done: true, text: "fatto" },
          { done: false, text: "da fare" },
        ],
      },
      {
        kind: "table",
        rows: [
          ["A", "B"],
          ["1", "2 *"],
        ],
      },
      { kind: "quote", text: "citazione" },
      { kind: "code", text: "const a = 1;" },
    ],
  );
  assert.deepEqual(readMarkdown(""), []);
  // Names with an underscore inside keep it, and an open block of code ends.
  assert.deepEqual(readMarkdown("nome_del_file\n\n```\nfine"), [
    { kind: "text", text: "nome_del_file" },
    { kind: "code", text: "fine" },
  ]);
});

test("Every language brings the same documents to start from", () => {
  const read = (language) =>
    JSON.parse(
      readFileSync(
        new URL(
          `../frontend/app/(faldone)/documenti/starters/${language}.json`,
          import.meta.url,
        ),
      ),
    );
  const shape = (language) =>
    read(language).map(({ id, name, markdown }) => {
      assert.ok(name && markdown.length < 5000);
      return [id, readMarkdown(markdown).map(({ kind }) => kind)];
    });
  const english = shape("en");
  assert.equal(english.length, 6);
  for (const language of ["it", "es", "fr", "de"])
    assert.deepEqual(shape(language), english, language);
});
