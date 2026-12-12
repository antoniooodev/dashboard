import "prosemirror-view/style/prosemirror.css";
import "prosemirror-tables/style/tables.css";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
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
import {
  noteSchema as schema,
  validNoteLink,
} from "../../api/src/note-document";
import { changedNoteBlocks } from "./note-block-merge";

export default function NoteBlockEditor({
  initial,
  readOnly,
  onEdit,
  incoming,
}: {
  initial: object;
  readOnly: boolean;
  onEdit: (blocks: object, text: string) => void;
  incoming?: object;
}) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const first = useRef(initial);
  const notify = useRef(onEdit);
  const initialReadOnly = useRef(readOnly);
  // Block menu opened by typing "/" at the start of an empty block.
  const [slash, setSlash] = useState<{
    query: string;
    from: number;
    top: number;
    left: number;
  } | null>(null);
  const [slashIndex, setSlashIndex] = useState(0);
  const slashState = useRef({ open: false, index: 0, count: 0 });
  const pickSlash = useRef<(index: number) => void>(() => {});
  const [link, setLink] = useState(false),
    [href, setHref] = useState(""),
    [message, setMessage] = useState("");
  useEffect(() => {
    notify.current = onEdit;
  }, [onEdit]);
  useEffect(() => {
    const item = schema.nodes.list_item;
    const editor = new EditorView(host.current!, {
      state: EditorState.create({
        doc: schema.nodeFromJSON(first.current),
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
      attributes: {
        role: "textbox",
        "aria-multiline": "true",
        "aria-label": "Contenuto a blocchi",
        "aria-readonly": String(initialReadOnly.current),
      },
      editable: () => !initialReadOnly.current,
      handleKeyDown(_, event) {
        const menu = slashState.current;
        if (!menu.open || !menu.count) return false;
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          const step = event.key === "ArrowDown" ? 1 : -1;
          setSlashIndex((menu.index + step + menu.count) % menu.count);
          return true;
        }
        if (event.key === "Enter") {
          pickSlash.current(menu.index);
          return true;
        }
        if (event.key === "Escape") {
          setSlash(null);
          return true;
        }
        return false;
      },
      dispatchTransaction(tr) {
        const result = editor.state.applyTransaction(tr);
        editor.updateState(result.state);
        const { $from, empty } = result.state.selection;
        const before = $from.parent.textBetween(0, $from.parentOffset);
        const match = empty && /^\/([\p{L}]*)$/u.exec(before);
        if (match && $from.parent.isTextblock) {
          const box = editor.coordsAtPos($from.pos);
          setSlash({
            query: match[1].toLowerCase(),
            from: $from.pos - before.length,
            top: box.bottom + 6,
            left: box.left,
          });
        } else setSlash(null);
        if (
          !tr.getMeta("noteRemoteUpdate") &&
          result.transactions.some((t) => t.docChanged)
        ) {
          const doc = result.state.doc;
          notify.current(
            doc.toJSON(),
            doc.textBetween(0, doc.content.size, "\n", "\n"),
          );
        }
      },
    });
    view.current = editor;
    return () => {
      view.current = null;
      editor.destroy();
    };
  }, []);
  useEffect(() => {
    view.current?.setProps({
      attributes: {
        role: "textbox",
        "aria-multiline": "true",
        "aria-label": "Contenuto a blocchi",
        "aria-readonly": String(readOnly),
      },
      editable: () => !readOnly,
    });
  }, [readOnly]);
  useLayoutEffect(() => {
    const editor = view.current;
    if (!editor || !incoming) return;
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
  }, [incoming]);
  function run(command: Command) {
    const editor = view.current;
    if (!editor || readOnly) return;
    setMessage(
      command(editor.state, editor.dispatch, editor)
        ? ""
        : "Comando non disponibile in questa posizione.",
    );
    editor.focus();
  }
  const formats: [string, Command][] = [
    ["Testo", setBlockType(schema.nodes.paragraph)],
    [
      "Aggiungi paragrafo",
      (state, dispatch) => {
        const tr = state.tr.insert(
          state.doc.content.size,
          schema.nodes.paragraph.create(),
        );
        dispatch?.(
          tr.setSelection(TextSelection.atEnd(tr.doc)).scrollIntoView(),
        );
        return true;
      },
    ],
    ["Titolo", setBlockType(schema.nodes.heading, { level: 2 })],
    ["Elenco puntato", wrapInList(schema.nodes.bullet_list)],
    ["Elenco numerato", wrapInList(schema.nodes.ordered_list)],
    ["Checklist", setBlockType(schema.nodes.checklist, { checked: false })],
    [
      "Spunta voce",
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
    ["Citazione", wrapIn(schema.nodes.blockquote)],
    ["Codice", setBlockType(schema.nodes.code_block)],
    [
      "Tabella",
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
    ["Aggiungi riga", addRowAfter],
    ["Aggiungi colonna", addColumnAfter],
  ];
  const blockChoices = formats.filter(([name]) =>
    [
      "Testo",
      "Titolo",
      "Elenco puntato",
      "Elenco numerato",
      "Checklist",
      "Citazione",
      "Codice",
      "Tabella",
    ].includes(name),
  );
  const slashMatches = slash
    ? blockChoices.filter(([name]) => name.toLowerCase().includes(slash.query))
    : [];
  const activeSlash = Math.min(
    slashIndex,
    Math.max(0, slashMatches.length - 1),
  );
  slashState.current = {
    open: Boolean(slash),
    index: activeSlash,
    count: slashMatches.length,
  };
  pickSlash.current = (index) => {
    const editor = view.current;
    const choice = slashMatches[index];
    if (!editor || !slash || !choice) return;
    const { to } = editor.state.selection;
    editor.dispatch(editor.state.tr.delete(slash.from, to));
    setSlash(null);
    setSlashIndex(0);
    run(choice[1]);
  };
  function applyLink() {
    if (!validNoteLink(href)) {
      setMessage("Inserisci un indirizzo HTTP o HTTPS valido.");
      return;
    }
    run((state, dispatch) => {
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
    });
    setLink(false);
    setHref("");
  }
  return (
    <section className="note-blocks" aria-label="Editor a blocchi">
      {!readOnly && (
        <div className="note-controls" role="group" aria-label="Formato blocco">
          {formats.map(([name, command]) => (
            <button
              key={name}
              type="button"
              className="secondary"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => run(command)}
            >
              {name}
            </button>
          ))}
          <button
            type="button"
            className="secondary"
            aria-expanded={link}
            onClick={() => setLink(!link)}
          >
            Link
          </button>
        </div>
      )}
      {link && (
        <div className="note-controls">
          <label>
            Indirizzo link
            <input
              type="url"
              value={href}
              onChange={(e) => setHref(e.target.value)}
            />
          </label>
          <button className="secondary" onClick={applyLink}>
            Applica link
          </button>
        </div>
      )}
      {message && <p role="status">{message}</p>}
      <div ref={host} />
      {slash && slashMatches.length > 0 && (
        <ul
          className="note-slash"
          role="listbox"
          aria-label="Inserisci un blocco"
          style={{ top: slash.top, left: slash.left }}
        >
          {slashMatches.map(([name], index) => (
            <li
              key={name}
              role="option"
              aria-selected={index === activeSlash}
              onMouseDown={(event) => {
                event.preventDefault();
                pickSlash.current(index);
              }}
            >
              {name}
            </li>
          ))}
          <li role="presentation" className="note-slash-help">
            ↑↓ e Invio · Esc per chiudere
          </li>
        </ul>
      )}
    </section>
  );
}
