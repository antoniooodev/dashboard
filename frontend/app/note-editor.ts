import "prosemirror-view/style/prosemirror.css";
import "prosemirror-tables/style/tables.css";
import {
  baseKeymap,
  chainCommands,
  lift,
  setBlockType,
  toggleMark,
  wrapIn,
} from "prosemirror-commands";
import { dropCursor } from "prosemirror-dropcursor";
import { history, redo, undo } from "prosemirror-history";
import {
  InputRule,
  inputRules,
  textblockTypeInputRule,
  undoInputRule,
  wrappingInputRule,
} from "prosemirror-inputrules";
import { keymap } from "prosemirror-keymap";
import type { MarkType, Node as DocNode } from "prosemirror-model";
import {
  liftListItem,
  sinkListItem,
  splitListItem,
  wrapInList,
} from "prosemirror-schema-list";
import {
  EditorState,
  NodeSelection,
  Plugin,
  TextSelection,
  type Command,
} from "prosemirror-state";
import {
  addColumnAfter,
  addRowAfter,
  deleteColumn,
  deleteRow,
  deleteTable,
  goToNextCell,
  tableEditing,
} from "prosemirror-tables";
import { Decoration, DecorationSet, EditorView } from "prosemirror-view";
import { changedNoteBlocks } from "./note-block-merge";
import { noteSchema as schema, validNoteLink } from "./note-schema";
import { type Message, msg, t } from "./text";

const { nodes, marks } = schema;

/** A block name typed after "/" at the start of an empty block. */
export interface SlashQuery {
  query: string;
  from: number;
  top: number;
  bottom: number;
  left: number;
}

const attributes = (readOnly: boolean) => ({
  role: "textbox",
  "aria-multiline": "true",
  "aria-label": t("Content in blocks"),
  "aria-readonly": String(readOnly),
});

/** Turns text between signs into a mark, as soon as the last sign is typed. */
const markRule = (pattern: RegExp, type: MarkType) =>
  new InputRule(pattern, (state, match, from, to) => {
    const [whole, before, words] = match;
    if (!state.doc.rangeHasMark(from, to, marks.code)) {
      const start = from + whole.indexOf(before) + before.length;
      return state.tr
        .replaceWith(
          start,
          to,
          schema.text(words, [
            ...state.doc.resolve(start).marks(),
            type.create(),
          ]),
        )
        .removeStoredMark(type);
    }
    return null;
  });

/** What Markdown writers type without thinking. */
const typing = inputRules({
  rules: [
    textblockTypeInputRule(/^(#{1,3})\s$/, nodes.heading, (match) => ({
      level: match[1].length,
    })),
    textblockTypeInputRule(/^```$/, nodes.code_block),
    textblockTypeInputRule(/^\[([ x]?)\]\s$/i, nodes.checklist, (match) => ({
      checked: match[1].toLowerCase() === "x",
    })),
    wrappingInputRule(/^\s*[-*]\s$/, nodes.bullet_list),
    wrappingInputRule(
      /^(\d{1,3})[.)]\s$/,
      nodes.ordered_list,
      (match) => ({ order: Math.max(1, Number(match[1])) }),
      (match, node) => node.childCount + node.attrs.order === Number(match[1]),
    ),
    wrappingInputRule(/^>\s$/, nodes.blockquote),
    new InputRule(/^(?:---|—-)$/, (state, _match, from) => {
      const $from = state.doc.resolve(from);
      if ($from.parent.type !== nodes.paragraph || $from.depth !== 1)
        return null;
      const tr = state.tr.replaceWith($from.before(), $from.after(), [
        nodes.horizontal_rule.create(),
        nodes.paragraph.create(),
      ]);
      return tr.setSelection(TextSelection.near(tr.doc.resolve(from + 1)));
    }),
    markRule(/(^|[\s(])\*\*([^*\s](?:[^*]*[^*\s])?)\*\*$/, marks.strong),
    markRule(/(^|[\s(])\*([^*\s](?:[^*]*[^*\s])?)\*$/, marks.em),
    markRule(/(^|[\s(])==([^=\s](?:[^=]*[^=\s])?)==$/, marks.highlight),
    markRule(/(^|[\s(])~~([^~\s](?:[^~]*[^~\s])?)~~$/, marks.strike),
    markRule(/(^|[\s(])`([^`]+)`$/, marks.code),
  ],
});

/** Says what to do where the reader is about to write. */
const placeholder = new Plugin({
  props: {
    decorations({ doc, selection }) {
      const { $from, empty } = selection;
      const { parent, depth } = $from;
      if (!empty || !depth || parent.content.size || !parent.isTextblock)
        return null;
      const text =
        parent.type === nodes.heading
          ? t("Heading")
          : depth === 1 && parent.type === nodes.paragraph
            ? t("Write, or type / for a list, a table and more")
            : "";
      return text
        ? DecorationSet.create(doc, [
            Decoration.node($from.before(), $from.after(), {
              "data-placeholder": text,
            }),
          ])
        : null;
    },
  },
});

/** The block of the page around the cursor, whatever it contains. */
function currentBlock({ doc, selection }: EditorState) {
  const index = selection.$from.index(0);
  return { index, position: positionOf(doc, index) };
}
function positionOf(doc: DocNode, index: number) {
  let position = 0;
  for (let at = 0; at < index; at++) position += doc.child(at).nodeSize;
  return position;
}

/** Moves the block at an index one place up or down, or the current one. */
export const moveBlock =
  (step: 1 | -1, at?: number): Command =>
  (state, dispatch) => {
    const { doc, selection } = state;
    const current = currentBlock(state);
    const index = at ?? current.index;
    if (index + step < 0 || index + step >= doc.childCount) return false;
    if (!dispatch) return true;
    const from = positionOf(doc, index);
    const block = doc.child(index);
    const other = doc.child(index + step);
    const tr = state.tr.delete(from, from + block.nodeSize);
    const to = step > 0 ? from + other.nodeSize : from - other.nodeSize;
    tr.insert(to, block);
    const moved =
      index === current.index && selection instanceof TextSelection
        ? TextSelection.create(
            tr.doc,
            selection.anchor - from + to,
            selection.head - from + to,
          )
        : TextSelection.near(tr.doc.resolve(to + 1));
    dispatch(tr.setSelection(moved).scrollIntoView());
    return true;
  };

export const removeBlock =
  (index: number): Command =>
  (state, dispatch) => {
    const from = positionOf(state.doc, index);
    const to = from + state.doc.child(index).nodeSize;
    const tr =
      state.doc.childCount > 1
        ? state.tr.delete(from, to)
        : state.tr.replaceWith(from, to, nodes.paragraph.create());
    dispatch?.(tr);
    return true;
  };

export const copyBlock =
  (index: number): Command =>
  (state, dispatch) => {
    const block = state.doc.child(index);
    const end = positionOf(state.doc, index) + block.nodeSize;
    dispatch?.(state.tr.insert(end, block).scrollIntoView());
    return true;
  };

/** Starts an empty line after a block, or uses the current one when empty. */
export const newBlock =
  (index?: number, text = ""): Command =>
  (state, dispatch) => {
    const at = index ?? currentBlock(state).index;
    const block = state.doc.child(at);
    const position = positionOf(state.doc, at);
    const empty = block.type === nodes.paragraph && !block.content.size;
    const start = empty ? position : position + block.nodeSize;
    const tr = state.tr;
    if (!empty) tr.insert(start, nodes.paragraph.create());
    if (text) tr.insertText(text, start + 1);
    tr.setSelection(TextSelection.create(tr.doc, start + 1 + text.length));
    dispatch?.(tr.scrollIntoView());
    return true;
  };

/** Puts the cursor in the block at an index before a format changes it. */
export function selectBlock(editor: EditorView, index: number) {
  const { state } = editor;
  const position = positionOf(state.doc, index);
  editor.dispatch(
    state.tr.setSelection(TextSelection.near(state.doc.resolve(position + 1))),
  );
}

/** Hands a block to the browser, so that the page can drop it elsewhere. */
export function dragBlock(
  editor: EditorView,
  index: number,
  transfer: DataTransfer,
) {
  const { state } = editor;
  const selection = NodeSelection.create(
    state.doc,
    positionOf(state.doc, index),
  );
  editor.dispatch(state.tr.setSelection(selection));
  const slice = selection.content();
  const shown = editor.nodeDOM(selection.from);
  const { dom, text } = editor.serializeForClipboard(slice);
  transfer.clearData();
  transfer.setData("text/html", dom.innerHTML);
  transfer.setData("text/plain", text);
  transfer.effectAllowed = "copyMove";
  if (shown instanceof Element) transfer.setDragImage(shown, 0, 0);
  editor.dragging = { slice, move: true };
}

/** The index and the place on screen of the block at a height. */
export function blockAt(editor: EditorView, height: number) {
  const blocks = [...editor.dom.children].filter(
    (element): element is HTMLElement =>
      element instanceof HTMLElement &&
      !element.classList.contains("ProseMirror-widget"),
  );
  const index = blocks.findIndex(
    (element) => element.getBoundingClientRect().bottom + 7 >= height,
  );
  return index < 0 || index >= editor.state.doc.childCount
    ? null
    : { index, element: blocks[index] };
}

/** The name being typed after "/" and its place on screen now. */
export function slashQuery(editor: EditorView): SlashQuery | null {
  const { $from, empty } = editor.state.selection;
  const { parent } = $from;
  if (!empty || !parent.isTextblock || parent.type === nodes.code_block)
    return null;
  const before = parent.textBetween(0, $from.parentOffset);
  const match = /^\/([\p{L}\d ]{0,30})$/u.exec(before);
  if (!match) return null;
  const from = $from.pos - before.length;
  const { top, bottom, left } = editor.coordsAtPos(from);
  return {
    query: match[1].trim().toLowerCase(),
    from,
    top,
    bottom,
    left,
  };
}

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
  const item = nodes.list_item;
  const editor = new EditorView(host, {
    state: EditorState.create({
      doc: schema.nodeFromJSON(options.document),
      plugins: [
        history(),
        typing,
        placeholder,
        dropCursor({ class: "note-drop", color: false, width: 3 }),
        keymap({
          "Mod-z": undo,
          "Mod-y": redo,
          "Mod-Shift-z": redo,
          "Mod-b": toggleMark(marks.strong),
          "Mod-i": toggleMark(marks.em),
          "Mod-u": toggleMark(marks.underline),
          "Mod-e": toggleMark(marks.code),
          "Mod-Shift-x": toggleMark(marks.strike),
          "Mod-Shift-h": toggleMark(marks.highlight),
          "Mod-Alt-0": setBlockType(nodes.paragraph),
          "Mod-Alt-1": setBlockType(nodes.heading, { level: 1 }),
          "Mod-Alt-2": setBlockType(nodes.heading, { level: 2 }),
          "Mod-Alt-3": setBlockType(nodes.heading, { level: 3 }),
          "Alt-ArrowUp": moveBlock(-1),
          "Alt-ArrowDown": moveBlock(1),
          Backspace: chainCommands(undoInputRule, plainAtStart),
          Enter: splitListItem(item),
          "Shift-Enter": lineBreak,
          "Mod-[": liftListItem(item),
          "Mod-]": sinkListItem(item),
          Tab: chainCommands(goToNextCell(1), sinkListItem(item)),
          "Shift-Tab": chainCommands(goToNextCell(-1), liftListItem(item)),
        }),
        keymap(baseKeymap),
        tableEditing(),
      ],
    }),
    attributes: attributes(options.readOnly),
    editable: () => !options.readOnly,
    handleKeyDown: (_, event) => options.keyDown(event),
    // An address pasted over some words links them.
    handlePaste(view, event) {
      const text = event.clipboardData?.getData("text/plain").trim();
      const { $from } = view.state.selection;
      if (!validNoteLink(text) || $from.parent.type === nodes.code_block)
        return false;
      return addNoteLink(text)(view.state, view.dispatch);
    },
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
      options.slash(slashQuery(editor));
      options.changed?.(result.state);
      if (
        !tr.getMeta("noteRemoteUpdate") &&
        result.transactions.some((t) => t.docChanged)
      ) {
        const doc = result.state.doc;
        options.edited(doc.toJSON(), noteText(doc));
      }
    },
  });
  options.changed?.(editor.state);
  return editor;
}

const noteText = (doc: DocNode) =>
  doc.textBetween(0, doc.content.size, "\n", "\n");

/** A title or a check becomes text before its line joins the one above. */
function plainAtStart(
  state: EditorState,
  dispatch?: EditorView["dispatch"],
): boolean {
  const { $from, empty } = state.selection;
  if (
    !empty ||
    $from.parentOffset ||
    ![nodes.heading, nodes.checklist, nodes.code_block].includes(
      $from.parent.type,
    )
  )
    return false;
  return setBlockType(nodes.paragraph)(state, dispatch);
}

function lineBreak(state: EditorState, dispatch?: EditorView["dispatch"]) {
  if (state.selection.$from.parent.type === nodes.code_block) return false;
  dispatch?.(
    state.tr
      .replaceSelectionWith(nodes.hard_break.create(), true)
      .scrollIntoView(),
  );
  return true;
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
    const mark = marks.link.create({ href });
    const { from, to } = state.selection;
    const tr =
      from === to
        ? state.tr.replaceSelectionWith(schema.text(href, [mark]), false)
        : state.tr.addMark(from, to, mark);
    dispatch?.(
      tr
        .setSelection(TextSelection.near(tr.doc.resolve(tr.selection.to)))
        .removeStoredMark(marks.link),
    );
    return true;
  };

/** The address under the cursor or the selection, when there is one. */
export function linkHere({ doc, selection }: EditorState): string | null {
  const { $from, from, to, empty } = selection;
  let href: string | null =
    marks.link.isInSet($from.marks())?.attrs.href ?? null;
  if (!empty)
    doc.nodesBetween(from, to, (node) => {
      href ??= marks.link.isInSet(node.marks)?.attrs.href ?? null;
    });
  return href;
}

/** Takes the link away from all of its words. */
export const removeNoteLink: Command = (state, dispatch) => {
  const { $from, from, to, empty } = state.selection;
  let [start, end] = [from, to];
  if (empty) {
    const found = marks.link.isInSet($from.marks());
    if (!found) return false;
    $from.parent.forEach((node, offset) => {
      const at = $from.start() + offset;
      if (found.isInSet(node.marks) && at <= from && at + node.nodeSize >= from)
        [start, end] = [at, at + node.nodeSize];
    });
  }
  dispatch?.(state.tr.removeMark(start, end, marks.link));
  return true;
};

/** Marks for some words, with the key that sets them. */
export const noteMarks = [
  ["strong", msg("Bold"), "B"],
  ["em", msg("Italic"), "I"],
  ["underline", msg("Underlined"), "U"],
  ["strike", msg("Struck through"), "⇧X"],
  ["highlight", msg("Highlighted"), "⇧H"],
  ["code", msg("Code in the line"), "E"],
] as const satisfies [keyof typeof marks, Message, string][];
export type NoteMark = (typeof noteMarks)[number][0];
export const toggleNoteMark = (name: NoteMark) => toggleMark(marks[name]);

/** Blocks and marks around the cursor, named after the schema. */
export function activeFormats(state: EditorState) {
  const { $from, from, to, empty } = state.selection;
  const found = new Set<string>();
  for (let depth = $from.depth; depth > 0; depth--) {
    const { type, attrs } = $from.node(depth);
    found.add(type === nodes.heading ? "heading" + attrs.level : type.name);
  }
  for (const name of Object.keys(marks))
    if (
      empty
        ? marks[name].isInSet(state.storedMarks ?? $from.marks())
        : state.doc.rangeHasMark(from, to, marks[name])
    )
      found.add(name);
  return found;
}

export interface NoteFormat {
  id: string;
  name: Message;
  /** What the list of blocks says about it. */
  about: Message;
  /** Typed at the start of a line, it does the same. */
  typed?: string;
  action: Command;
}
const heading = (level: number) => setBlockType(nodes.heading, { level });
/** Pressing the format of a list or a quote again takes it away. */
const wrap =
  (name: "bullet_list" | "ordered_list" | "blockquote"): Command =>
  (state, dispatch, view) => {
    const { $from } = state.selection;
    for (let depth = $from.depth; depth > 0; depth--)
      if ($from.node(depth).type === nodes[name])
        return name === "blockquote"
          ? lift(state, dispatch, view)
          : liftListItem(nodes.list_item)(state, dispatch, view);
    return name === "blockquote"
      ? wrapIn(nodes.blockquote)(state, dispatch, view)
      : wrapInList(nodes[name])(state, dispatch, view);
  };

/** What a block can be. Those of the text itself come first. */
export const noteFormats: NoteFormat[] = [
  {
    id: "paragraph",
    name: msg("Text"),
    about: msg("Plain words"),
    action: setBlockType(nodes.paragraph),
  },
  {
    id: "heading1",
    name: msg("Large title"),
    about: msg("Opens a part of the page"),
    typed: "#",
    action: heading(1),
  },
  {
    id: "heading2",
    name: msg("Title"),
    about: msg("Opens a section"),
    typed: "##",
    action: heading(2),
  },
  {
    id: "heading3",
    name: msg("Small title"),
    about: msg("Opens a paragraph"),
    typed: "###",
    action: heading(3),
  },
  {
    id: "bullet_list",
    name: msg("Bulleted list"),
    about: msg("Points in no order"),
    typed: "-",
    action: wrap("bullet_list"),
  },
  {
    id: "ordered_list",
    name: msg("Numbered list"),
    about: msg("Steps in order"),
    typed: "1.",
    action: wrap("ordered_list"),
  },
  {
    id: "checklist",
    name: msg("Checklist"),
    about: msg("Things to tick off"),
    typed: "[]",
    action: (state, dispatch, view) =>
      setBlockType(
        state.selection.$from.parent.type === nodes.checklist
          ? nodes.paragraph
          : nodes.checklist,
      )(state, dispatch, view),
  },
  {
    id: "blockquote",
    name: msg("Quote"),
    about: msg("Words to set apart"),
    typed: ">",
    action: wrap("blockquote"),
  },
  {
    id: "code_block",
    name: msg("Code"),
    about: msg("Text kept as it is"),
    typed: "```",
    action: setBlockType(nodes.code_block),
  },
  {
    id: "table",
    name: msg("Table"),
    about: msg("Rows and columns"),
    action(state, dispatch) {
      const row = (cellType: "table_header" | "table_cell") =>
        nodes.table_row.create(
          null,
          [0, 1, 2].map(() => nodes[cellType].createAndFill()!),
        );
      const table = nodes.table.create(null, [
        row("table_header"),
        row("table_cell"),
        row("table_cell"),
      ]);
      dispatch?.(insertBlock(state, table));
      return true;
    },
  },
  {
    id: "horizontal_rule",
    name: msg("Divider"),
    about: msg("A line between two parts"),
    typed: "---",
    action(state, dispatch) {
      dispatch?.(insertBlock(state, nodes.horizontal_rule.create()));
      return true;
    },
  },
];

/** Puts a block after the current one, with a line below to go on writing. */
function insertBlock(state: EditorState, block: DocNode) {
  const { index, position } = currentBlock(state);
  const current = state.doc.child(index);
  const empty = current.type === nodes.paragraph && !current.content.size;
  const from = empty ? position : position + current.nodeSize;
  const end = position + current.nodeSize;
  const last = index === state.doc.childCount - 1;
  const leaf = block.isLeaf;
  const tr = state.tr.replaceWith(
    from,
    end,
    last || leaf ? [block, nodes.paragraph.create()] : block,
  );
  const inside = leaf ? from + block.nodeSize + 1 : from + 3;
  return tr
    .setSelection(TextSelection.near(tr.doc.resolve(inside)))
    .scrollIntoView();
}

export const checkItem: Command = (state, dispatch) => {
  const { $from } = state.selection;
  if ($from.parent.type !== nodes.checklist) return false;
  dispatch?.(
    state.tr.setNodeMarkup($from.before(), undefined, {
      checked: !$from.parent.attrs.checked,
    }),
  );
  return true;
};

/** What a table offers while the cursor is inside. */
export const tableFormats: [id: string, name: Message, action: Command][] = [
  ["add-row", msg("Add row"), addRowAfter],
  ["add-column", msg("Add column"), addColumnAfter],
  ["remove-row", msg("Remove row"), deleteRow],
  ["remove-column", msg("Remove column"), deleteColumn],
  ["remove-table", msg("Remove table"), deleteTable],
];

export { undo, redo };

/** The titles of the page and how long it is. */
export function measureNote(doc: DocNode) {
  const titles: { index: number; level: number; text: string }[] = [];
  doc.forEach((node, _, index) => {
    const text = node.textContent.trim();
    if (node.type === nodes.heading && text)
      titles.push({ index, level: node.attrs.level, text });
  });
  const words = noteText(doc).match(/[\p{L}\p{N}][\p{L}\p{N}'’.-]*/gu);
  return { titles, words: words?.length ?? 0 };
}
