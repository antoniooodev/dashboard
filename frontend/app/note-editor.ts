import "prosemirror-view/style/prosemirror.css";
import "prosemirror-tables/style/tables.css";
import { EditorState, TextSelection, type Command } from "prosemirror-state";
import { EditorView } from "prosemirror-view";
import { baseKeymap, setBlockType, wrapIn } from "prosemirror-commands";
import { keymap } from "prosemirror-keymap";
import { history, undo, redo } from "prosemirror-history";
import {
  wrapInList,
  splitListItem,
  liftListItem,
  sinkListItem,
} from "prosemirror-schema-list";
import {
  tableEditing,
  addRowAfter,
  addColumnAfter,
  goToNextCell,
} from "prosemirror-tables";
import { noteSchema as schema } from "./note-schema";
import { changedNoteBlocks } from "./note-block-merge";
import { type Message, msg, t } from "./text";

/** A block name typed after "/" at the start of an empty block. */
export interface SlashQuery {
  query: string;
  from: number;
  top: number;
  left: number;
}

const attributes = (readOnly: boolean) => ({
  role: "textbox",
  "aria-multiline": "true",
  "aria-label": t("Content in blocks"),
  "aria-readonly": String(readOnly),
});

/** Editing behavior of note documents. */
export function createNoteEditor(
  host: HTMLElement,
  options: {
    document: object;
    readOnly: boolean;
    edited: (blocks: object, text: string) => void;
    slash: (query: SlashQuery | null) => void;
    keyDown: (event: KeyboardEvent) => boolean;
    changed?: (state: EditorState) => void;
  },
) {
  const item = schema.nodes.list_item;
  const editor = new EditorView(host, {
    state: EditorState.create({
      doc: schema.nodeFromJSON(options.document),
      plugins: [
        history(),
        keymap({
          "Mod-z": undo,
          "Mod-y": redo,
          "Mod-Shift-z": redo,
          Enter: splitListItem(item),
          "Mod-[": liftListItem(item),
          "Mod-]": sinkListItem(item),
          Tab: goToNextCell(1),
          "Shift-Tab": goToNextCell(-1),
        }),
        keymap(baseKeymap),
        tableEditing(),
      ],
    }),
    attributes: attributes(options.readOnly),
    editable: () => !options.readOnly,
    handleKeyDown: (_, event) => options.keyDown(event),
    handleDOMEvents: {
      // The editor would keep Escape for itself, but it closes the sheet too.
      keydown(_, event) {
        if (event.key !== "Escape") return false;
        options.keyDown(event);
        return true;
      },
    },
    dispatchTransaction(tr) {
      const result = editor.state.applyTransaction(tr);
      editor.updateState(result.state);
      const { $from, empty } = result.state.selection;
      const before = $from.parent.textBetween(0, $from.parentOffset);
      const match = empty && /^\/([\p{L}]*)$/u.exec(before);
      if (match && $from.parent.isTextblock) {
        const box = editor.coordsAtPos($from.pos);
        options.slash({
          query: match[1].toLowerCase(),
          from: $from.pos - before.length,
          top: box.bottom + 6,
          left: box.left,
        });
      } else options.slash(null);
      options.changed?.(result.state);
      if (
        !tr.getMeta("noteRemoteUpdate") &&
        result.transactions.some((t) => t.docChanged)
      ) {
        const doc = result.state.doc;
        options.edited(
          doc.toJSON(),
          doc.textBetween(0, doc.content.size, "\n", "\n"),
        );
      }
    },
  });
  return editor;
}

export function setNoteReadOnly(editor: EditorView, readOnly: boolean) {
  editor.setProps({
    attributes: attributes(readOnly),
    editable: () => !readOnly,
  });
}

/** Replaces only the blocks that differ, so the selection survives. */
export function receiveNoteDocument(editor: EditorView, incoming: object) {
  const current = editor.state.doc;
  const latest = schema.nodeFromJSON(incoming);
  if (current.eq(latest)) return;
  const change = changedNoteBlocks(current, latest);
  let from = 0;
  let to = 0;
  for (let index = 0; index < change.to; index++) {
    const size = current.child(index).nodeSize;
    if (index < change.from) from += size;
    to += size;
  }
  editor.dispatch(
    editor.state.tr
      .replaceWith(from, to, change.blocks)
      .setMeta("noteRemoteUpdate", true)
      .setMeta("addToHistory", false),
  );
}

/** Links the selection, or inserts the address when nothing is selected. */
export const addNoteLink =
  (href: string): Command =>
  (state, dispatch) => {
    const mark = schema.marks.link.create({ href });
    const { from, to } = state.selection;
    const tr =
      from === to
        ? state.tr.replaceSelectionWith(schema.text(href, [mark]), false)
        : state.tr.addMark(from, to, mark);
    dispatch?.(
      tr
        .setSelection(TextSelection.near(tr.doc.resolve(tr.selection.to)))
        .removeStoredMark(schema.marks.link),
    );
    return true;
  };

/** Blocks are named after their node in the schema. */
export const noteFormats: [id: string, name: Message, action: Command][] = [
  ["text", msg("Text"), setBlockType(schema.nodes.paragraph)],
  [
    "add-paragraph",
    msg("Add paragraph"),
    (state, dispatch) => {
      const tr = state.tr.insert(
        state.doc.content.size,
        schema.nodes.paragraph.create(),
      );
      dispatch?.(tr.setSelection(TextSelection.atEnd(tr.doc)).scrollIntoView());
      return true;
    },
  ],
  ["heading", msg("Title"), setBlockType(schema.nodes.heading, { level: 2 })],
  ["bullet_list", msg("Bulleted list"), wrapInList(schema.nodes.bullet_list)],
  ["ordered_list", msg("Numbered list"), wrapInList(schema.nodes.ordered_list)],
  [
    "checklist",
    msg("Checklist"),
    setBlockType(schema.nodes.checklist, { checked: false }),
  ],
  [
    "check",
    msg("Check item"),
    (state, dispatch) => {
      const { $from } = state.selection;
      if ($from.parent.type !== schema.nodes.checklist) return false;
      dispatch?.(
        state.tr.setNodeMarkup($from.before(), undefined, {
          checked: !$from.parent.attrs.checked,
        }),
      );
      return true;
    },
  ],
  ["blockquote", msg("Quote"), wrapIn(schema.nodes.blockquote)],
  ["code_block", msg("Code"), setBlockType(schema.nodes.code_block)],
  [
    "table",
    msg("Table"),
    (state, dispatch) => {
      const row = (cellType: "table_header" | "table_cell") =>
        schema.nodes.table_row.create(
          null,
          [0, 1].map(() => schema.nodes[cellType].createAndFill()!),
        );
      const table = schema.nodes.table.create(null, [
        row("table_header"),
        row("table_cell"),
      ]);
      dispatch?.(state.tr.replaceSelectionWith(table).scrollIntoView());
      return true;
    },
  ],
  ["add-row", msg("Add row"), addRowAfter],
  ["add-column", msg("Add column"), addColumnAfter],
];

/** Formats that turn the current block into another kind. */
export const noteBlockFormats = noteFormats.filter(
  ([id]) => id === "text" || id === "table" || id in schema.nodes,
);
