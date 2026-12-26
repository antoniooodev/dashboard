"use client";

import { useRef, useState } from "react";
import { isOpenTask } from "../../model";
import { AreaObject, type Area } from "../art";
import { IconButton } from "../form-parts";
import { Icon } from "../icons";
import { useMentions, useSettled } from "../mentions";
import { Problem } from "../sheet";
import { useAction, useWorkspace } from "../workspace";
import {
  chatErrors,
  chatPrefix,
  chatRequest,
  linkAreas,
  linkLabels,
  useChat,
  type FileItem,
  type LinkedItem,
  type ThreadDetail,
} from "./chat";

type Attached =
  | ({ type: "link" } & Pick<LinkedItem, "kind" | "id" | "title" | "private">)
  | { type: "file"; id: string; title: string };
const limit = 5;
const label = (item: Attached) =>
  item.type === "file" ? "File" : linkLabels[item.kind];
const area = (item: Attached): Area =>
  item.type === "file" ? "documents" : linkAreas[item.kind];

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
  const { run, busy, problem } = useAction(sent);
  const request = useRef({ content: "", id: "" });
  const mentions = useMentions({
    path: path + "/mention-options",
    prefix: chatPrefix,
    value: draft,
    change: setDraft,
  });
  const text = mentions.field;
  const opener = useRef<HTMLButtonElement>(null);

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
      mentions: mentions.mentioned(body),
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
    mentions.clear();
    text.current?.focus();
  }

  const hidden = attached.filter(
    (item) => item.type === "link" && item.private,
  );
  return (
    <div className="composer">
      {linking && (
        <div className="linker" role="group" aria-label="Collega al messaggio">
          <div className="find">
            <Icon name="search" size={16} />
            <input
              autoFocus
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
          </div>
          <ul>
            {free.map((item) => (
              <li key={item.type + item.id}>
                <button
                  type="button"
                  disabled={full(item.type)}
                  onClick={() => attach(item)}
                >
                  <AreaObject name={area(item)} />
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
      {mentions.suggestions}
      {attached.length > 0 && (
        <ul className="attached" aria-label="Collegati al messaggio">
          {attached.map((item) => (
            <li key={item.type + item.id}>
              <span className="quiet">{label(item)}</span> {item.title}
              <IconButton
                icon="close"
                label={"Togli " + item.title}
                onClick={() => {
                  setAttached((items) =>
                    items.filter((entry) => entry !== item),
                  );
                  text.current?.focus();
                }}
              />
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
        <IconButton
          ref={opener}
          icon="clip"
          label="Collega"
          aria-expanded={linking}
          onClick={() => setLinking(!linking)}
        />
        <textarea
          ref={text}
          rows={1}
          aria-label="Scrivi un messaggio"
          placeholder={"Scrivi a " + thread.title}
          maxLength={4000}
          {...mentions.properties}
          onKeyDown={(event) => {
            if (mentions.keyDown(event) || event.nativeEvent.isComposing)
              return;
            if (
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
        <IconButton
          icon="send"
          label="Invia"
          type="submit"
          className="square send"
          disabled={busy || !body}
        />
      </form>
    </div>
  );
}
