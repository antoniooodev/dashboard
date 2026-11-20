import "prosemirror-view/style/prosemirror.css";
import "prosemirror-tables/style/tables.css";
import { useEffect, useRef, useState } from "react";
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

export default function NoteBlockEditor({
  initial,
  readOnly,
  onEdit,
}: {
  initial: object;
  readOnly: boolean;
  onEdit: (blocks: object, text: string) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const first = useRef(initial);
  const notify = useRef(onEdit);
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
        "aria-readonly": String(readOnly),
      },
      editable: () => !readOnly,
      dispatchTransaction(tr) {
        const result = editor.state.applyTransaction(tr);
        editor.updateState(result.state);
        if (result.transactions.some((t) => t.docChanged)) {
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
  }, [readOnly]);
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
    </section>
  );
}
