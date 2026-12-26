"use client";

import { setBlockType, splitBlockAs } from "prosemirror-commands";
import type { Command, EditorState } from "prosemirror-state";
import type { EditorView } from "prosemirror-view";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  addNoteLink,
  createNoteEditor,
  noteBlockFormats,
  noteFormats,
  receiveNoteDocument,
  setNoteReadOnly,
  type SlashQuery,
} from "../../note-editor";
import { noteSchema, validNoteLink } from "../../note-schema";
import { type Message, msg, t } from "../../text";

const { checklist, paragraph } = noteSchema.nodes;
const command = Object.fromEntries(
  noteFormats.map(([id, , action]) => [id, action]),
);
const short: Record<string, Message> = {
  bullet_list: msg("List"),
  ordered_list: msg("Numbered"),
};

/** The formats around the cursor. */
function activeFormats({ selection }: EditorState) {
  const { $from } = selection;
  const names = new Set<string>();
  for (let depth = $from.depth; depth > 0; depth--)
    names.add($from.node(depth).type.name);
  const found = noteBlockFormats
    .map(([id]) => id)
    .filter((id) => names.has(id));
  return found.length ? found : ["text"];
}

/** Enter continues a checklist, and leaves it from an empty item. */
const continueChecklist: Command = (state, dispatch, view) => {
  const { parent } = state.selection.$from;
  if (parent.type !== checklist) return false;
  return parent.content.size
    ? splitBlockAs(() => ({ type: checklist, attrs: { checked: false } }))(
        state,
        dispatch,
        view,
      )
    : setBlockType(paragraph)(state, dispatch, view);
};

/** Ticks the item whose box is under the pointer. */
function tick(view: EditorView, event: React.MouseEvent) {
  const item = (event.target as Element).closest<HTMLElement>("[data-check]");
  if (!item || event.clientX - item.getBoundingClientRect().left > 32) return;
  const position = view.state.doc.resolve(view.posAtDOM(item, 0));
  const { attrs } = position.parent;
  view.dispatch(
    view.state.tr.setNodeMarkup(position.before(), undefined, {
      checked: !attrs.checked,
    }),
  );
}

export default function NoteEditor({
  document,
  incoming,
  readOnly = false,
  start = false,
  edited,
}: {
  /** Read once. Later documents arrive through incoming or a new key. */
  document: object;
  incoming?: object;
  readOnly?: boolean;
  /** Puts the cursor in the text as soon as the editor is ready. */
  start?: boolean;
  edited: (blocks: object, text: string) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const first = useRef({ document, readOnly, start });
  const notify = useRef(edited);
  const [active, setActive] = useState(["text"]);
  const [slash, setSlash] = useState<SlashQuery | null>(null);
  const [choice, setChoice] = useState(0);
  const [link, setLink] = useState<string | null>(null);
  const [problem, setProblem] = useState("");
  const matches = slash
    ? noteBlockFormats.filter(([, name]) =>
        t(name).toLowerCase().includes(slash.query),
      )
    : [];
  const selected = Math.min(choice, Math.max(0, matches.length - 1));

  function run(action: Command) {
    const editor = view.current;
    if (!editor || readOnly) return;
    setProblem(
      action(editor.state, editor.dispatch, editor)
        ? ""
        : t("This format can’t be used here."),
    );
    editor.focus();
  }
  function insert(index: number) {
    const editor = view.current;
    if (!editor || !slash || !matches[index]) return;
    const { to } = editor.state.selection;
    editor.dispatch(editor.state.tr.delete(slash.from, to));
    setSlash(null);
    setChoice(0);
    run(matches[index][2]);
  }
  function keyDown(event: KeyboardEvent) {
    const editor = view.current;
    if (!editor) return false;
    if (matches.length) {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        const step = event.key === "ArrowDown" ? 1 : -1;
        setChoice((selected + step + matches.length) % matches.length);
        return true;
      }
      if (event.key === "Enter") {
        insert(selected);
        return true;
      }
      if (event.key === "Escape") {
        // The sheet must not close together with the list.
        event.preventDefault();
        setSlash(null);
        return true;
      }
    }
    if (event.key !== "Enter" || event.isComposing || event.shiftKey)
      return false;
    if (event.metaKey || event.ctrlKey)
      return command.check(editor.state, editor.dispatch, editor);
    return continueChecklist(editor.state, editor.dispatch, editor);
  }
  const keys = useRef(keyDown);
  useEffect(() => {
    notify.current = edited;
    keys.current = keyDown;
  });

  useEffect(() => {
    const editor = createNoteEditor(host.current!, {
      ...first.current,
      edited: (blocks, text) => notify.current(blocks, text),
      slash: setSlash,
      keyDown: (event) => keys.current(event),
      changed: (state) =>
        setActive((previous) => {
          const next = activeFormats(state);
          return next.join() === previous.join() ? previous : next;
        }),
    });
    view.current = editor;
    if (first.current.start) editor.focus();
    return () => {
      view.current = null;
      editor.destroy();
    };
  }, []);
  useEffect(() => {
    if (view.current) setNoteReadOnly(view.current, readOnly);
  }, [readOnly]);
  // The document read at the start already includes the first incoming one.
  const received = useRef(incoming);
  useLayoutEffect(() => {
    if (!view.current || !incoming || received.current === incoming) return;
    received.current = incoming;
    receiveNoteDocument(view.current, incoming);
  }, [incoming]);

  const inTable = active.includes("table");
  const extras = [
    ...(inTable ? ["add-row", "add-column"] : []),
    ...(active.includes("checklist") ? ["check"] : []),
  ];
  return (
    <div className="note-editor">
      {!readOnly && (
        <div className="note-tools" role="toolbar" aria-label={t("Format")}>
          {noteBlockFormats.map(([id, name, action]) => (
            <button
              key={id}
              type="button"
              aria-label={t(name)}
              aria-pressed={active.includes(id)}
              // Keeps the selection in the text.
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => run(action)}
            >
              {t(short[id] ?? name)}
            </button>
          ))}
          <button
            type="button"
            aria-expanded={link !== null}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => setLink(link === null ? "" : null)}
          >
            {t("Link")}
          </button>
          {noteFormats
            .filter(([id]) => extras.includes(id))
            .map(([id, name, action]) => (
              <button
                key={id}
                type="button"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => run(action)}
              >
                {t(name)}
              </button>
            ))}
        </div>
      )}
      {link !== null && (
        <form
          className="note-link"
          onSubmit={(event) => {
            event.preventDefault();
            if (!validNoteLink(link)) {
              setProblem(t("Type an address that starts with https://"));
              return;
            }
            run(addNoteLink(link));
            setLink(null);
          }}
        >
          <input
            className="input"
            type="url"
            aria-label={t("Link address")}
            placeholder="https://"
            value={link}
            autoFocus
            onChange={(event) => setLink(event.target.value)}
          />
          <button className="button">{t("Connect")}</button>
        </form>
      )}
      {problem && <p role="status">{problem}</p>}
      <div
        ref={host}
        className="note note-page"
        onClick={(event) =>
          !readOnly && view.current && tick(view.current, event)
        }
      />
      {slash && matches.length > 0 && (
        <ul
          className="note-slash"
          role="listbox"
          aria-label={t("Insert a block")}
          style={{ top: slash.top, left: slash.left }}
        >
          {matches.map(([id, name], index) => (
            <li
              key={id}
              role="option"
              aria-selected={index === selected}
              onMouseDown={(event) => {
                event.preventDefault();
                insert(index);
              }}
            >
              {t(name)}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
