import { Schema, type Node as DocNode, type NodeSpec } from "prosemirror-model";
import { schema as basic } from "prosemirror-schema-basic";
import { addListNodes } from "prosemirror-schema-list";
import { tableNodes } from "prosemirror-tables";
import {
  MarkdownSerializer,
  defaultMarkdownSerializer,
} from "prosemirror-markdown";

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
const markdown = new MarkdownSerializer(
  {
    ...defaultMarkdownSerializer.nodes,
    checklist(state, node) {
      state.write(node.attrs.checked ? "- [x] " : "- [ ] ");
      state.renderInline(node);
      state.closeBlock(node);
    },
    table(state, node) {
      node.forEach((row, _, i) => {
        const cells: string[] = [];
        row.forEach((cell) =>
          cells.push(
            markdown
              .serialize(cell)
              .replaceAll("|", "\\|")
              .replace(/\r?\n/g, " "),
          ),
        );
        state.write("| " + cells.join(" | ") + " |\n");
        if (i === 0)
          state.write("| " + cells.map(() => "---").join(" | ") + " |\n");
      });
      state.closeBlock(node);
    },
  },
  defaultMarkdownSerializer.marks,
  { escapeExtraCharacters: /[<>]/g },
);

export function parseNoteDocument(value: unknown): DocNode {
  let count = 0;
  function inspect(raw: unknown, depth: number) {
    if (
      !raw ||
      typeof raw !== "object" ||
      Array.isArray(raw) ||
      depth > 20 ||
      ++count > 5000
    )
      throw new RangeError("Invalid block document");
    const n = raw as Record<string, unknown>;
    if (typeof n.type !== "string" || !Object.hasOwn(noteSchema.nodes, n.type))
      throw new RangeError("Unknown block");
    if (
      n.type === "text" &&
      (typeof n.text !== "string" || /[\uD800-\uDFFF]/u.test(n.text))
    )
      throw new RangeError("Invalid text");
    if (n.content !== undefined) {
      if (!Array.isArray(n.content)) throw new RangeError("Invalid content");
      for (const child of n.content) inspect(child, depth + 1);
    }
    if (
      n.marks !== undefined &&
      (!Array.isArray(n.marks) ||
        n.marks.length > 1 ||
        n.marks.some(
          (m) => m?.type !== "link" || !validNoteLink(m.attrs?.href),
        ))
    )
      throw new RangeError("Invalid text mark");
  }
  inspect(value, 0);
  const doc = noteSchema.nodeFromJSON(value);
  if (doc.type !== noteSchema.topNodeType)
    throw new RangeError("Expected document");
  doc.check();
  doc.descendants((n) => {
    if (
      n.type.name === "table" &&
      (n.childCount > 100 ||
        n.firstChild!.childCount < 1 ||
        n.firstChild!.childCount > 24 ||
        n.content.content.some(
          (row) => row.childCount !== n.firstChild!.childCount,
        ))
    )
      throw new RangeError("Invalid table");
    if (
      (n.type.name === "table_cell" || n.type.name === "table_header") &&
      (n.attrs.rowspan !== 1 ||
        n.attrs.colspan !== 1 ||
        n.attrs.colwidth !== null)
    )
      throw new RangeError("Invalid cell");
    if (
      n.type.name === "heading" &&
      (!Number.isInteger(n.attrs.level) ||
        n.attrs.level < 1 ||
        n.attrs.level > 6)
    )
      throw new RangeError("Invalid heading");
    if (
      n.type.name === "ordered_list" &&
      (!Number.isSafeInteger(n.attrs.order) ||
        n.attrs.order < 1 ||
        n.attrs.order > 999999)
    )
      throw new RangeError("Invalid list start");
  });
  const serialized = JSON.stringify(doc.toJSON());
  if (
    serialized.length > 90000 ||
    doc.textContent.includes("\u0000") ||
    doc.textBetween(0, doc.content.size, "\n", "\n").length > 50000
  )
    throw new RangeError("Document too large or invalid");
  return doc;
}
export function noteMarkdown(value: unknown) {
  return markdown.serialize(parseNoteDocument(value));
}
