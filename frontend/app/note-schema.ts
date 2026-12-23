// The front end and the back end each keep a copy of this file, so neither
// build reaches into the other. tests/note-schema.test.mjs keeps them equal.
import { Schema, type NodeSpec } from "prosemirror-model";
import { schema as basic } from "prosemirror-schema-basic";
import { addListNodes } from "prosemirror-schema-list";
import { tableNodes } from "prosemirror-tables";

export function validNoteLink(value: unknown): value is string {
  if (
    typeof value !== "string" ||
    value.length > 2048 ||
    !/^https?:\/\//i.test(value) ||
    /[\s<>"\\\uD800-\uDFFF]/u.test(value)
  )
    return false;
  try {
    const url = new URL(value);
    return (
      !!url.hostname &&
      !url.username &&
      !url.password &&
      [...value].every((c) => c.charCodeAt(0) >= 32 && c.charCodeAt(0) !== 127)
    );
  } catch {
    return false;
  }
}
const checklist: NodeSpec = {
  group: "block",
  content: "inline*",
  attrs: { checked: { default: false, validate: "boolean" } },
  parseDOM: [
    {
      tag: "p[data-check]",
      priority: 60,
      getAttrs: (node) => ({
        checked: node.getAttribute("data-check") === "true",
      }),
    },
  ],
  toDOM: (node) => ["p", { "data-check": String(node.attrs.checked) }, 0],
};
const nodes = addListNodes(
  basic.spec.nodes.remove("image").remove("horizontal_rule"),
  "paragraph block*",
  "block",
).append({
  checklist,
  ...tableNodes({
    tableGroup: "block",
    cellContent: "paragraph",
    cellAttributes: {},
  }),
});
export const noteSchema = new Schema({
  nodes,
  marks: {
    link: {
      attrs: {
        href: {
          validate(value: unknown) {
            if (!validNoteLink(value)) throw new RangeError("Invalid link");
          },
        },
      },
      inclusive: false,
      parseDOM: [
        {
          tag: "a[href]",
          getAttrs: (el) =>
            validNoteLink(el.getAttribute("href"))
              ? { href: el.getAttribute("href") }
              : false,
        },
      ],
      toDOM: (mark) => [
        "a",
        { href: mark.attrs.href, rel: "noreferrer noopener" },
        0,
      ],
    },
  },
});
