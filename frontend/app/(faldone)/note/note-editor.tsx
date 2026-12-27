"use client";

import { setBlockType, splitBlockAs } from "prosemirror-commands";
import type { Command, EditorState } from "prosemirror-state";
import type { EditorView } from "prosemirror-view";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  activeFormats,
  addNoteLink,
  blockAt,
  checkItem,
  copyBlock,
  createNoteEditor,
  dragBlock,
  linkHere,
  measureNote,
  moveBlock,
  newBlock,
  noteFormats,
  noteMarks,
  receiveNoteDocument,
  redo,
  removeBlock,
  removeNoteLink,
  selectBlock,
  setNoteReadOnly,
  slashQuery,
  tableFormats,
  toggleNoteMark,
  undo,
  type NoteMark,
  type SlashQuery,
} from "../../note-editor";
import { noteSchema, validNoteLink } from "../../note-schema";
import { t } from "../../text";
import { DeskMenu } from "../documenti/desk-menu";
import { Icon, type IconName } from "../icons";

const { checklist, paragraph } = noteSchema.nodes;
const formatIcons: Record<string, IconName> = {
  paragraph: "text",
  bullet_list: "bullets",
  ordered_list: "numbers",
  checklist: "checks",
  blockquote: "quote",
  code_block: "code",
  table: "table",
  horizontal_rule: "rule",
};
/** Formats of a line, in the list of the bar. The others have a button. */
const lines = ["paragraph", "heading1", "heading2", "heading3", "code_block"];
const buttons = ["bullet_list", "ordered_list", "checklist", "blockquote"];
const command = Object.fromEntries(
  noteFormats.map(({ id, action }) => [id, action]),
);

/** A mark as it looks on the page. */
const markSigns: Record<NoteMark, ReactNode> = {
  strong: <b>B</b>,
  em: <i>I</i>,
  underline: <u>U</u>,
  strike: <s>S</s>,
  highlight: <Icon name="highlight" size={18} />,
  code: <Icon name="code" size={18} />,
};
/** Titles show their size, the other blocks a sign. */
export const FormatSign = ({ id }: { id: string }) =>
  id.startsWith("heading") ? (
    <b className="format-sign">H{id.slice(-1)}</b>
  ) : (
    <span className="format-sign">
      <Icon name={formatIcons[id]} />
    </span>
  );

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
  if (!item || event.clientX - item.getBoundingClientRect().left > 32)
    return false;
  const position = view.state.doc.resolve(view.posAtDOM(item, 0));
  const { attrs } = position.parent;
  view.dispatch(
    view.state.tr.setNodeMarkup(position.before(), undefined, {
      checked: !attrs.checked,
    }),
  );
  return true;
}

interface Around {
  active: Set<string>;
  link: string | null;
  /** Where the marks stand, above or below some selected words. */
  words: { left: number; top: number } | null;
}
const nowhere: Around = { active: new Set(), link: null, words: null };

/** The formats around the cursor and the place of the selected words. */
function lookAround(view: EditorView, state: EditorState): Around {
  const { from, to, empty, $from } = state.selection;
  const active = activeFormats(state);
  let words = null;
  if (!empty && $from.parent.isTextblock && !active.has("code_block")) {
    const start = view.coordsAtPos(from);
    const end = view.coordsAtPos(to, -1);
    const oneLine = Math.abs(start.top - end.top) < 4;
    const top = Math.min(start.top, end.top);
    const bar = view.dom
      .closest(".sheet-scroll")
      ?.querySelector(".note-tools")
      ?.getBoundingClientRect();
    // Next to the bar the marks go below the words, and never cover it.
    const covered = bar && bar.top < top && top - 56 < bar.bottom;
    words = {
      left: oneLine ? (start.left + end.right) / 2 : start.left + 120,
      top: covered ? Math.max(start.bottom, end.bottom) + 52 : top - 8,
    };
  }
  return { active, link: linkHere(state), words };
}

/** Bold, italic and the other marks, in the bar and above selected words. */
function Marks({
  around,
  run,
  link,
}: {
  around: Around;
  run: (action: Command) => void;
  link: () => void;
}) {
  const mac = /Mac|iP(hone|ad)/.test(navigator.platform);
  return (
    <>
      {noteMarks.map(([name, label, key]) => (
        <button
          key={name}
          type="button"
          aria-label={t(label)}
          aria-pressed={around.active.has(name)}
          title={`${t(label)} (${mac ? "⌘" : "Ctrl "}${key})`}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => run(toggleNoteMark(name))}
        >
          {markSigns[name]}
        </button>
      ))}
      <button
        type="button"
        aria-label={t("Link")}
        aria-pressed={around.link !== null}
        title={`${t("Link")} (${mac ? "⌘" : "Ctrl "}K)`}
        onMouseDown={(event) => event.preventDefault()}
        onClick={link}
      >
        <Icon name="link" size={18} />
      </button>
    </>
  );
}

/** The titles of the page, to move between its parts. */
function Outline({
  titles,
  go,
}: {
  titles: ReturnType<typeof measureNote>["titles"];
  go: (index: number) => void;
}) {
  if (titles.length < 2) return null;
  const least = Math.min(...titles.map(({ level }) => level));
  return (
    <nav className="note-outline" aria-label={t("In this page")}>
      <ul>
        {titles.map(({ index, level, text }) => (
          <li key={index} data-depth={Math.min(level - least, 2)}>
            <button type="button" onClick={() => go(index)}>
              {text}
            </button>
          </li>
        ))}
      </ul>
    </nav>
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
  const page = useRef<HTMLDivElement>(null);
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const first = useRef({ document, readOnly, start });
  const notify = useRef(edited);
  const [around, setAround] = useState(nowhere);
  const [measure, setMeasure] = useState<ReturnType<typeof measureNote>>({
    titles: [],
    words: 0,
  });
  const [slash, setSlash] = useState<SlashQuery | null>(null);
  const [choice, setChoice] = useState(0);
  const [link, setLink] = useState<string | null>(null);
  const [problem, setProblem] = useState("");
  /** The block under the pointer, and the menu of its handle. */
  const [handle, setHandle] = useState<{ index: number; top: number } | null>(
    null,
  );
  const [menu, setMenu] = useState<{
    index: number;
    at: { x: number; y: number };
  } | null>(null);
  const [selecting, setSelecting] = useState(false);
  const matches = slash
    ? noteFormats.filter(
        ({ name, about }) =>
          t(name).toLowerCase().includes(slash.query) ||
          t(about).toLowerCase().includes(slash.query),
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
    run(matches[index].action);
  }
  function askLink() {
    setProblem("");
    setLink(link === null ? (around.link ?? "") : null);
  }
  function keyDown(event: KeyboardEvent) {
    const editor = view.current;
    if (!editor) return false;
    if (slash && matches.length) {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        const step = event.key === "ArrowDown" ? 1 : -1;
        setChoice((selected + step + matches.length) % matches.length);
        return true;
      }
      if (event.key === "Enter" || event.key === "Tab") {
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
    const modified = event.metaKey || event.ctrlKey;
    if (modified && !event.shiftKey && event.key.toLowerCase() === "k") {
      // The search of the dashboard has the same key outside the page.
      event.preventDefault();
      event.stopPropagation();
      askLink();
      return true;
    }
    if (event.key !== "Enter" || event.isComposing || event.shiftKey)
      return false;
    if (modified) return checkItem(editor.state, editor.dispatch, editor);
    return continueChecklist(editor.state, editor.dispatch, editor);
  }
  const keys = useRef(keyDown);
  useEffect(() => {
    notify.current = edited;
    keys.current = keyDown;
  });

  useEffect(() => {
    let measured: object | null = null;
    const editor = createNoteEditor(host.current!, {
      ...first.current,
      edited: (blocks, text) => notify.current(blocks, text),
      slash: setSlash,
      keyDown: (event) => keys.current(event),
      changed(state) {
        if (view.current) setAround(lookAround(view.current, state));
        if (measured === state.doc) return;
        measured = state.doc;
        setMeasure(measureNote(state.doc));
        setHandle(null);
      },
    });
    view.current = editor;
    setMeasure(measureNote(editor.state.doc));
    setAround(lookAround(editor, editor.state));
    // Someone may already be typing elsewhere when the page arrives.
    if (
      first.current.start &&
      !globalThis.document.activeElement?.matches("input, textarea, select")
    )
      editor.focus();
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
  // What stands on the screen follows the page when it moves.
  useEffect(() => {
    const scroller = page.current?.closest(".sheet-scroll");
    const away = () => {
      const editor = view.current;
      if (!editor) return;
      setHandle(null);
      setSlash((shown) => shown && slashQuery(editor));
      setAround(lookAround(editor, editor.state));
    };
    scroller?.addEventListener("scroll", away, { passive: true });
    return () => scroller?.removeEventListener("scroll", away);
  }, []);
  // The marks wait until the pointer has chosen all the words.
  useEffect(() => {
    const release = () => setSelecting(false);
    addEventListener("pointerup", release);
    return () => removeEventListener("pointerup", release);
  }, []);

  function follow(event: React.PointerEvent) {
    if (readOnly || menu || event.pointerType !== "mouse" || !view.current)
      return;
    const found = blockAt(view.current, event.clientY);
    if (!found) return setHandle(null);
    const { top } = page.current!.getBoundingClientRect();
    const box = found.element.getBoundingClientRect();
    const line = parseFloat(getComputedStyle(found.element).lineHeight) || 26;
    setHandle({
      index: found.index,
      // The handle is centered on the first line of the block.
      top: box.top - top + Math.min(line, box.height) / 2 - 15,
    });
  }
  /** A click below the last block goes on writing there. */
  function click(event: React.MouseEvent) {
    const editor = view.current;
    if (!editor || readOnly || tick(editor, event)) return;
    const last = editor.dom.lastElementChild;
    if (last && event.clientY > last.getBoundingClientRect().bottom + 4)
      run(newBlock(editor.state.doc.childCount - 1));
  }
  const line =
    lines.find((id) => around.active.has(id)) ??
    (around.active.has("checklist") ? "" : "paragraph");
  const inTable = around.active.has("table");
  const words =
    around.words && !selecting && !readOnly && link === null && !menu
      ? around.words
      : null;
  const listed = slash && matches.length > 0;
  const below = slash && innerHeight - slash.bottom > 340;
  const minutes = Math.max(1, Math.round(measure.words / 200));
  return (
    <div
      className="note-editor"
      ref={page}
      onPointerMove={follow}
      onPointerLeave={() => !menu && setHandle(null)}
    >
      <Outline
        titles={measure.titles}
        go={(index) => {
          const editor = view.current!;
          selectBlock(editor, index);
          const title = editor.dom.children[index];
          title?.scrollIntoView({ block: "center", behavior: "smooth" });
          editor.focus();
        }}
      />
      {!readOnly && (
        <div className="note-tools" role="toolbar" aria-label={t("Format")}>
          <select
            aria-label={t("Kind of line")}
            value={line}
            onChange={({ target }) => run(command[target.value])}
          >
            {!line && <option value="">{t("Checklist")}</option>}
            {noteFormats
              .filter(({ id }) => lines.includes(id))
              .map(({ id, name }) => (
                <option key={id} value={id}>
                  {t(name)}
                </option>
              ))}
          </select>
          <span className="tools-gap" />
          <Marks around={around} run={run} link={askLink} />
          <span className="tools-gap" />
          {noteFormats
            .filter(({ id }) => buttons.includes(id))
            .map(({ id, name, action }) => (
              <button
                key={id}
                type="button"
                aria-label={t(name)}
                aria-pressed={around.active.has(id)}
                title={t(name)}
                // Keeps the selection in the text.
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => run(action)}
              >
                <Icon name={formatIcons[id]} />
              </button>
            ))}
          <span className="tools-gap" />
          <button
            type="button"
            className="tools-insert"
            title={t("Insert a block")}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => run(newBlock(undefined, "/"))}
          >
            <Icon name="plus" size={18} />
            {t("Insert")}
          </button>
          <span className="push" />
          <button
            type="button"
            aria-label={t("Undo")}
            title={t("Undo")}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => run(undo)}
          >
            <Icon name="undo" />
          </button>
          <button
            type="button"
            aria-label={t("Redo")}
            title={t("Redo")}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => run(redo)}
          >
            <Icon name="redo" />
          </button>
          {inTable && (
            <div
              className="table-tools"
              role="group"
              aria-label={t("Rows and columns")}
            >
              {tableFormats.map(([id, name, action]) => (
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
        </div>
      )}
      {link !== null && (
        <form
          className="note-link"
          onKeyDown={(event) => {
            if (event.key !== "Escape") return;
            event.preventDefault();
            event.stopPropagation();
            setLink(null);
            view.current?.focus();
          }}
          onSubmit={(event) => {
            event.preventDefault();
            const typed = link.trim();
            const address = /^[a-z]+:/i.test(typed)
              ? typed
              : "https://" + typed;
            if (!validNoteLink(address)) {
              setProblem(t("Type an address that starts with https://"));
              return;
            }
            run(addNoteLink(address));
            setLink(null);
          }}
        >
          <Icon name="link" />
          <input
            inputMode="url"
            aria-label={t("Link address")}
            placeholder="https://"
            value={link}
            autoFocus
            onChange={(event) => setLink(event.target.value)}
          />
          {around.link && (
            <button
              type="button"
              className="button"
              onClick={() => {
                run(removeNoteLink);
                setLink(null);
              }}
            >
              {t("Remove link")}
            </button>
          )}
          <button className="button primary">{t("Connect")}</button>
        </form>
      )}
      {problem && (
        <p role="status" className="note-problem">
          {problem}
        </p>
      )}
      <div
        ref={host}
        className="note note-page"
        onClick={click}
        onPointerDown={() => setSelecting(true)}
      />
      {/* The same actions have keys, so the handle is for the pointer only. */}
      {handle && (
        <div
          className="note-handle"
          aria-hidden="true"
          style={{ top: handle.top }}
        >
          <button
            type="button"
            tabIndex={-1}
            title={t("Insert below")}
            onClick={() => run(newBlock(handle.index, "/"))}
          >
            <Icon name="plus" size={18} />
          </button>
          <button
            type="button"
            tabIndex={-1}
            draggable
            title={t("Drag to move, click for more")}
            onDragStart={(event) =>
              view.current &&
              dragBlock(view.current, handle.index, event.dataTransfer)
            }
            onClick={({ currentTarget }) => {
              const box = currentTarget.getBoundingClientRect();
              setMenu({
                index: handle.index,
                at: { x: box.left, y: box.bottom + 6 },
              });
            }}
          >
            <Icon name="grip" size={18} />
          </button>
        </div>
      )}
      {menu && (
        <DeskMenu
          label={t("This block")}
          at={menu.at}
          close={() => setMenu(null)}
          entries={[
            ...noteFormats
              .filter(({ id }) => id !== "table" && id !== "horizontal_rule")
              .map(({ id, name, action }) => ({
                id,
                label: t(name),
                icon: formatIcons[id] ?? ("text" as const),
                run() {
                  selectBlock(view.current!, menu.index);
                  run(action);
                },
              })),
            {
              id: "up",
              label: t("Move up"),
              icon: "up",
              keys: "⌥↑",
              apart: true,
              disabled: menu.index === 0,
              run: () => run(moveBlock(-1, menu.index)),
            },
            {
              id: "down",
              label: t("Move down"),
              icon: "down",
              keys: "⌥↓",
              disabled:
                menu.index === (view.current?.state.doc.childCount ?? 0) - 1,
              run: () => run(moveBlock(1, menu.index)),
            },
            {
              id: "copy",
              label: t("Duplicate"),
              icon: "copy",
              run: () => run(copyBlock(menu.index)),
            },
            {
              id: "remove",
              label: t("Delete"),
              icon: "remove",
              run: () => run(removeBlock(menu.index)),
            },
          ]}
        />
      )}
      {words && (
        <div
          className="note-words"
          role="toolbar"
          aria-label={t("Selected words")}
          style={{
            left: Math.max(170, Math.min(words.left, innerWidth - 170)),
            top: Math.max(60, words.top),
          }}
        >
          <Marks around={around} run={run} link={askLink} />
        </div>
      )}
      {listed && (
        <ul
          className="note-slash"
          role="listbox"
          aria-label={t("Insert a block")}
          style={{
            left: Math.min(slash.left, innerWidth - 330),
            ...(below
              ? { top: slash.bottom + 6 }
              : { bottom: innerHeight - slash.top + 6 }),
          }}
        >
          {matches.map(({ id, name, about, typed }, index) => (
            <li
              key={id}
              role="option"
              aria-label={t(name)}
              aria-selected={index === selected}
              ref={(item) => {
                if (index === selected)
                  item?.scrollIntoView({ block: "nearest" });
              }}
              onPointerMove={() => setChoice(index)}
              onMouseDown={(event) => {
                event.preventDefault();
                insert(index);
              }}
            >
              <FormatSign id={id} />
              <span>
                <strong>{t(name)}</strong>
                <span>{t(about)}</span>
              </span>
              {typed && <kbd>{typed}</kbd>}
            </li>
          ))}
        </ul>
      )}
      <p className="note-count">
        {measure.words === 1
          ? t("1 word")
          : t("{count} words, {minutes} min to read", {
              count: measure.words,
              minutes,
            })}
      </p>
    </div>
  );
}
