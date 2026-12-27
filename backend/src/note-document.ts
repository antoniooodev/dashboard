import { Schema, type Node as DocNode } from "prosemirror-model";
import { tableNodes } from "prosemirror-tables";
import {
  MarkdownSerializer,
  MarkdownParser,
  defaultMarkdownParser,
  defaultMarkdownSerializer,
} from "prosemirror-markdown";
import { noteSchema, validNoteLink } from "./note-schema.js";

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
  {
    ...defaultMarkdownSerializer.marks,
    strike: {
      open: "~~",
      close: "~~",
      mixable: true,
      expelEnclosingWhitespace: true,
    },
    // Markdown has no sign for these, so their words stay plain.
    underline: { open: "", close: "", mixable: true },
    highlight: { open: "", close: "", mixable: true },
  },
  { escapeExtraCharacters: /[<>]/g },
);

const markNames = Object.keys(noteSchema.marks);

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
        n.marks.length > markNames.length ||
        n.marks.some(
          (mark) =>
            !markNames.includes(mark?.type) ||
            (mark.type === "link" && !validNoteLink(mark.attrs?.href)),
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

type NoteBlock = {
  type: string;
  attrs?: Record<string, unknown>;
  content?: NoteBlock[];
  text?: string;
  marks?: { type: string; attrs?: { href: string } }[];
};

const markdownImport = new MarkdownParser(
  new Schema({
    nodes: defaultMarkdownParser.schema.spec.nodes.append(
      tableNodes({
        tableGroup: "block",
        cellContent: "inline*",
        cellAttributes: {},
      }),
    ),
    marks: defaultMarkdownParser.schema.spec.marks.append({ strike: {} }),
  }),
  defaultMarkdownParser.tokenizer.enable(["table", "strikethrough"]),
  {
    ...defaultMarkdownParser.tokens,
    s: { mark: "strike" },
    table: { block: "table" },
    thead: { ignore: true },
    tbody: { ignore: true },
    tr: { block: "table_row" },
    th: { block: "table_header" },
    td: { block: "table_cell" },
  },
);

function markdownBlock(node: DocNode): NoteBlock[] {
  const type = node.type.name;
  if (node.isText || type === "image") {
    const text = node.text ?? String(node.attrs.alt ?? "");
    if (!text) return [];
    const marks = node.marks.flatMap(({ type: { name }, attrs }) => {
      if (name !== "link") return [{ type: name }];
      const href: unknown = attrs.href;
      return validNoteLink(href) ? [{ type: name, attrs: { href } }] : [];
    });
    return [{ type: "text", text, ...(marks.length && { marks }) }];
  }
  const children: NoteBlock[] = [];
  node.forEach((child) => children.push(...markdownBlock(child)));
  if (type === "table_header" || type === "table_cell")
    return [{ type, content: [{ type: "paragraph", content: children }] }];
  if (type === "bullet_list") {
    const entries = children.map((item) =>
      item.content?.length === 1 ? item.content[0].content : null,
    );
    if (
      entries.length &&
      entries.every((entry) =>
        /^\[[ xX]\](?:\s|$)/.test(entry?.[0]?.text ?? ""),
      )
    ) {
      return entries.map((entry) => {
        const [first, ...rest] = entry!;
        const text = first.text!.slice(3).trimStart();
        return {
          type: "checklist",
          attrs: { checked: first.text![1].toLowerCase() === "x" },
          content: text ? [{ ...first, text }, ...rest] : rest,
        };
      });
    }
  }
  return [{ type, attrs: node.attrs, content: children }];
}

export function blocksFromMarkdown(value: unknown) {
  if (
    typeof value !== "string" ||
    !value.trim() ||
    Buffer.byteLength(value) > 65536 ||
    value.includes("\0") ||
    /[\uD800-\uDFFF]/u.test(value)
  )
    throw new RangeError("Invalid Markdown file");
  const [document] = markdownBlock(
    markdownImport.parse(value.replace(/^\uFEFF/, "")),
  );
  return parseNoteDocument(document).toJSON();
}

function escapeHtml(text: string) {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

const markTags: Record<string, string> = {
  highlight: "mark",
  strong: "strong",
  em: "em",
  underline: "u",
  strike: "s",
  code: "code",
};

export function noteHtml(title: string, plain: string, blocks: unknown) {
  function render(node: DocNode): string {
    const type = node.type.name;
    if (type === "text")
      // The first mark is the outermost.
      return node.marks.reduceRight(
        (label, { type: { name }, attrs }) => {
          const tag = markTags[name];
          if (tag) return `<${tag}>${label}</${tag}>`;
          const link: unknown = attrs.href;
          return validNoteLink(link)
            ? '<a href="' +
                escapeHtml(link) +
                '" rel="noreferrer noopener">' +
                label +
                "</a>"
            : label;
        },
        escapeHtml(node.text ?? ""),
      );
    if (type === "hard_break") return "<br>";
    if (type === "horizontal_rule") return "<hr>";
    let content = "";
    node.forEach((child) => {
      content += render(child);
    });
    switch (type) {
      case "doc":
        return content;
      case "paragraph":
        return "<p>" + content + "</p>";
      case "heading":
        return (
          "<h" +
          node.attrs.level +
          ">" +
          content +
          "</h" +
          node.attrs.level +
          ">"
        );
      case "blockquote":
        return "<blockquote>" + content + "</blockquote>";
      case "code_block":
        return "<pre><code>" + content + "</code></pre>";
      case "bullet_list":
        return "<ul>" + content + "</ul>";
      case "ordered_list":
        return '<ol start="' + node.attrs.order + '">' + content + "</ol>";
      case "list_item":
        return "<li>" + content + "</li>";
      case "checklist":
        return "<p>" + (node.attrs.checked ? "☑ " : "☐ ") + content + "</p>";
      case "table":
        return "<table>" + content + "</table>";
      case "table_row":
        return "<tr>" + content + "</tr>";
      case "table_cell":
        return "<td>" + content + "</td>";
      case "table_header":
        return "<th>" + content + "</th>";
    }
    return content;
  }
  const escapedTitle = escapeHtml(title);
  const content = blocks
    ? render(parseNoteDocument(blocks))
    : "<pre>" + escapeHtml(plain) + "</pre>";
  return (
    '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>' +
    escapedTitle +
    `</title><style>
      @page { margin: 18mm; }
      body { color: #202124; font: 1rem/1.5 system-ui, sans-serif; margin: 0; }
      main { max-width: 76ch; margin: 0 auto; padding: 1rem; overflow-wrap: anywhere; }
      h1, h2, h3, h4, h5, h6 { break-after: avoid; }
      hr { border: 0; border-top: 1px solid #b5b8bf; margin: 1.5rem 0; }
      mark { background: #e4e5e8; color: inherit; }
      pre { white-space: pre-wrap; }
      table { width: 100%; table-layout: fixed; border-collapse: collapse; }
      th, td { border: 1px solid #b5b8bf; padding: .35rem; text-align: left; vertical-align: top; }
      th p, td p { margin: 0; }
      tr { break-inside: avoid; }
      @media print { main { max-width: none; padding: 0; } }
    </style></head><body><main><h1>` +
    escapedTitle +
    "</h1>" +
    content +
    "</main></body></html>\n"
  );
}
