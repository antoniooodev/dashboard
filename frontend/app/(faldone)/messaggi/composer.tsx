"use client";

import { useEffect, useId, useRef, useState } from "react";
import { isOpenTask } from "../../model";
import { Problem } from "../sheet";
import { useAction, useWorkspace } from "../workspace";
import {
  chatErrors,
  chatRequest,
  linkLabels,
  mentionedIn,
  mentionQuery,
  useChat,
  type FileItem,
  type LinkedItem,
  type Person,
  type ThreadDetail,
} from "./chat";

type Attached =
  | ({ type: "link" } & Pick<LinkedItem, "kind" | "id" | "title" | "private">)
  | { type: "file"; id: string; title: string };
const limit = 5;
const label = (item: Attached) =>
  item.type === "file" ? "File" : linkLabels[item.kind];

/** Waits until the reader stops typing. */
function useSettled(value: string) {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), 200);
    return () => clearTimeout(timer);
  }, [value]);
  return settled;
}

export function Composer({
  thread,
  sent,
}: {
  thread: ThreadDetail;
  sent: () => void;
}) {
  const { id, overview } = useWorkspace();
  const path = `workspaces/${id}/threads/${thread.id}`;
  const [draft, setDraft] = useState("");
  const [attached, setAttached] = useState<Attached[]>([]);
  const [linking, setLinking] = useState(false);
  const [search, setSearch] = useState("");
  const [people, setPeople] = useState<Person[]>([]);
  const [mention, setMention] = useState<string | null>(null);
  const [active, setActive] = useState(0);
  const { run, busy, problem } = useAction(sent);
  const request = useRef({ content: "", id: "" });
  const text = useRef<HTMLTextAreaElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const list = useId();

  const term = useSettled(search.trim());
  const query = "?q=" + encodeURIComponent(term);
  const links = useChat<{ items: LinkedItem[] }>(
    linking && term ? path + "/link-options" + query : null,
    0,
  );
  const files = useChat<{ items: (FileItem & { folder: string })[] }>(
    linking && term && overview.modules.storage
      ? path + "/file-options" + query
      : null,
    0,
  );
  // Before a search, the reader's open tasks in this project are likely picks.
  const options: Attached[] = term
    ? [
        ...(links.data?.items ?? []).map((item): Attached => ({
          type: "link",
          ...item,
        })),
        ...(files.data?.items ?? []).map((item): Attached => ({
          type: "file",
          id: item.id,
          title: item.name,
        })),
      ]
    : overview.tasks
        .filter(
          (task) =>
            isOpenTask(task) &&
            (!thread.project_id || task.project_id === thread.project_id),
        )
        .slice(0, 5)
        .map((task) => ({
          type: "link",
          kind: "task",
          id: task.id,
          title: task.title,
          private: !task.shared,
        }));
  const free = options.filter(
    (option) =>
      !attached.some(
        (item) => item.type === option.type && item.id === option.id,
      ),
  );
  const searching =
    term !== search.trim() ||
    (term !== "" && !links.data && links.error === undefined);

  const name = useSettled(mention ?? "");
  const matches = useChat<{ items: Person[] }>(
    mention && name
      ? path + "/mention-options?q=" + encodeURIComponent(name.trim())
      : null,
    0,
  );
  const suggestions = mention ? (matches.data?.items ?? []).slice(0, 6) : [];

  function addMention(person: Person) {
    const field = text.current!;
    const before = draft
      .slice(0, field.selectionStart)
      .replace(/@[^@]*$/, "@" + person.name + " ");
    const next = before + draft.slice(field.selectionStart);
    setDraft(next);
    setPeople((known) => [
      ...known.filter(({ id }) => id !== person.id),
      person,
    ]);
    setMention(null);
    requestAnimationFrame(() => {
      field.focus();
      field.setSelectionRange(before.length, before.length);
    });
  }
  const full = (type: Attached["type"]) =>
    attached.filter((item) => item.type === type).length >= limit;
  function attach(item: Attached) {
    setAttached((items) => [...items, item]);
    setLinking(false);
    setSearch("");
    text.current?.focus();
  }

  const body = draft.trim() || attached[0]?.title || "";
  async function send() {
    if (!body || busy) return;
    const content = {
      body,
      mentions: mentionedIn(body, people)
        .map(({ id }) => id)
        .slice(0, 10),
      links: attached.flatMap((item) =>
        item.type === "link" ? [{ kind: item.kind, id: item.id }] : [],
      ),
      files: attached.flatMap((item) => (item.type === "file" ? item.id : [])),
    };
    // The same content keeps its ID, so a retry never posts it twice.
    const key = JSON.stringify(content);
    if (request.current.content !== key)
      request.current = { content: key, id: crypto.randomUUID() };
    const saved = await run(
      () =>
        chatRequest(path + "/messages", {
          method: "POST",
          body: JSON.stringify({ id: request.current.id, ...content }),
        }),
      {
        ...chatErrors,
        404: "Uno degli elementi collegati non è più disponibile. Toglilo e riprova.",
      },
    );
    if (!saved) return;
    request.current = { content: "", id: "" };
    setDraft("");
    setAttached([]);
    setPeople([]);
    text.current?.focus();
  }

  const hidden = attached.filter(
    (item) => item.type === "link" && item.private,
  );
  return (
    <div className="composer">
      {linking && (
        <div className="linker" role="group" aria-label="Collega al messaggio">
          <input
            autoFocus
            className="input"
            type="search"
            aria-label="Cerca attività, note, riunioni e file"
            placeholder="Cerca attività, note, riunioni e file"
            maxLength={100}
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== "Escape") return;
              event.preventDefault();
              setLinking(false);
              opener.current?.focus();
            }}
          />
          <ul>
            {free.map((item) => (
              <li key={item.type + item.id}>
                <button
                  type="button"
                  disabled={full(item.type)}
                  onClick={() => attach(item)}
                >
                  <span>{label(item)}</span>
                  <strong>{item.title}</strong>
                </button>
              </li>
            ))}
          </ul>
          <p role="status">
            {searching
              ? "Cerco…"
              : links.error !== undefined
                ? "La ricerca non è disponibile ora."
                : free.length === 0
                  ? term
                    ? "Nessun risultato tra quello che puoi vedere."
                    : "Scrivi per cercare."
                  : ""}
          </p>
        </div>
      )}
      {suggestions.length > 0 && (
        <ul id={list} className="linker" role="listbox" aria-label="Persone">
          {suggestions.map((person, index) => (
            <li
              key={person.id}
              id={list + index}
              role="option"
              aria-selected={index === active}
              onPointerDown={(event) => {
                event.preventDefault();
                addMention(person);
              }}
            >
              {person.name}
            </li>
          ))}
        </ul>
      )}
      {attached.length > 0 && (
        <ul className="attached" aria-label="Collegati al messaggio">
          {attached.map((item) => (
            <li key={item.type + item.id}>
              <span className="quiet">{label(item)}</span> {item.title}
              <button
                type="button"
                aria-label={"Togli " + item.title}
                onClick={() => {
                  setAttached((items) =>
                    items.filter((entry) => entry !== item),
                  );
                  text.current?.focus();
                }}
              >
                <span aria-hidden="true">×</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {hidden.length > 0 && (
        <p className="quiet">
          {hidden.length === 1
            ? `“${hidden[0].title}” è solo tua: gli altri non vedranno il collegamento.`
            : "Alcuni elementi sono solo tuoi: gli altri non vedranno i collegamenti."}
        </p>
      )}
      <Problem>{problem}</Problem>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void send();
        }}
      >
        <button
          ref={opener}
          type="button"
          className="button quiet-button"
          aria-expanded={linking}
          onClick={() => setLinking(!linking)}
        >
          Collega
        </button>
        <textarea
          ref={text}
          rows={1}
          aria-label="Scrivi un messaggio"
          placeholder="Scrivi qui"
          maxLength={4000}
          value={draft}
          aria-autocomplete="list"
          aria-controls={suggestions.length ? list : undefined}
          aria-activedescendant={suggestions.length ? list + active : undefined}
          onChange={({ target }) => {
            setDraft(target.value);
            setMention(
              mentionQuery(target.value.slice(0, target.selectionStart)),
            );
            setActive(0);
          }}
          onBlur={() => setMention(null)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            const count = suggestions.length;
            if (count && ["ArrowDown", "ArrowUp"].includes(event.key)) {
              event.preventDefault();
              const step = event.key === "ArrowDown" ? 1 : count - 1;
              setActive((active + step) % count);
            } else if (count && event.key === "Escape") {
              event.preventDefault();
              setMention(null);
            } else if (count && ["Enter", "Tab"].includes(event.key)) {
              event.preventDefault();
              addMention(suggestions[active]);
            } else if (
              event.key === "Enter" &&
              !event.shiftKey &&
              // Touch keyboards have no easy way to add a line otherwise.
              matchMedia("(hover: hover)").matches
            ) {
              event.preventDefault();
              void send();
            }
          }}
        />
        <button className="button primary" disabled={busy || !body}>
          Invia
        </button>
      </form>
    </div>
  );
}
