import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Command } from "prosemirror-state";
import type { EditorView } from "prosemirror-view";
import {
  addNoteLink,
  createNoteEditor,
  noteBlockFormats,
  noteFormats,
  receiveNoteDocument,
  setNoteReadOnly,
  type SlashQuery,
} from "./note-editor";
import { validNoteLink } from "./note-schema";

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
  const [slash, setSlash] = useState<SlashQuery | null>(null);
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
    const editor = createNoteEditor(host.current!, {
      document: first.current,
      readOnly: initialReadOnly.current,
      edited: (blocks, text) => notify.current(blocks, text),
      slash: setSlash,
      keyDown(event) {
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
    });
    view.current = editor;
    return () => {
      view.current = null;
      editor.destroy();
    };
  }, []);
  useEffect(() => {
    if (view.current) setNoteReadOnly(view.current, readOnly);
  }, [readOnly]);
  useLayoutEffect(() => {
    if (view.current && incoming) receiveNoteDocument(view.current, incoming);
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
  const slashMatches = slash
    ? noteBlockFormats.filter(([name]) =>
        name.toLowerCase().includes(slash.query),
      )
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
    run(addNoteLink(href));
    setLink(false);
    setHref("");
  }
  return (
    <section className="note-blocks" aria-label="Editor a blocchi">
      {!readOnly && (
        <div className="note-controls" role="group" aria-label="Formato blocco">
          {noteFormats.map(([name, command]) => (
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
