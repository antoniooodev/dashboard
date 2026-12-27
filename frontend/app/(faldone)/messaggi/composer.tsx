"use client";

import { useEffect, useRef, useState } from "react";
import { isOpenTask } from "../../model";
import { msg, t } from "../../text";
import { AreaObject, type Area } from "../art";
import { IconButton } from "../form-parts";
import { Icon } from "../icons";
import { useMentions, useSettled, type MentionedPerson } from "../mentions";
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
  type Message,
  type ThreadDetail,
} from "./chat";

/** What the next words are for: an answer, or a message to correct. */
export interface Writing {
  kind: "reply" | "edit";
  message: Message;
}

type Attached =
  | ({ type: "link" } & Pick<LinkedItem, "kind" | "id" | "title" | "private">)
  | { type: "file"; id: string; title: string };
const limit = 5;
const nothing = () => undefined;
/** Words not sent yet, kept for this visit when the reader moves elsewhere. */
const drafts = new Map<string, { text: string; people: MentionedPerson[] }>();
const label = (item: Attached) =>
  item.type === "file" ? t("Files") : t(linkLabels[item.kind]);
const area = (item: Attached): Area =>
  item.type === "file" ? "documents" : linkAreas[item.kind];

export function Composer({
  thread,
  eager,
  writing,
  write,
  last,
  sent,
}: {
  thread: ThreadDetail;
  /** The reader opened the conversation to write. */
  eager?: boolean;
  writing: Writing | null;
  write: (writing: Writing | null) => void;
  /** The reader's latest message, which the up arrow corrects. */
  last: Message | undefined;
  sent: (edited: boolean) => void;
}) {
  const { id, overview, profile } = useWorkspace();
  const path = `workspaces/${id}/threads/${thread.id}`;
  const [kept] = useState(() => drafts.get(thread.id));
  const [draft, setDraft] = useState(kept?.text ?? "");
  const [attached, setAttached] = useState<Attached[]>([]);
  const [linking, setLinking] = useState(false);
  const [search, setSearch] = useState("");
  const { run, busy, problem, clear } = useAction(nothing);
  const request = useRef({ content: "", id: "" });
  const mentions = useMentions({
    path: path + "/mention-options",
    prefix: chatPrefix,
    value: draft,
    change: setDraft,
    known: kept?.people,
    everyone: thread.people?.filter(({ id }) => id !== profile.account_id),
  });
  const { people } = mentions;
  const editing = writing?.kind === "edit" ? writing.message : null;
  const answered = writing?.kind === "reply" ? writing.message : null;
  /** Words put aside while the reader corrects an earlier message. */
  const aside = useRef("");
  const before = useRef<Writing | null>(null);
  useEffect(() => {
    const was = before.current;
    before.current = writing;
    if (was === writing) return;
    clear();
    if (writing?.kind === "edit") {
      if (was?.kind !== "edit") aside.current = draft;
      setDraft(writing.message.body);
    } else if (was?.kind === "edit") setDraft(aside.current);
    if (writing) text.current?.focus();
    // Only a new purpose changes the words.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [writing]);
  useEffect(() => {
    // A correction in progress is not a draft.
    if (editing || before.current?.kind === "edit") return;
    if (draft) drafts.set(thread.id, { text: draft, people });
    else drafts.delete(thread.id);
  }, [thread.id, draft, people, editing]);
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

  const body = draft.trim() || (editing ? "" : (attached[0]?.title ?? ""));
  async function correct(message: Message) {
    const saved =
      body === message.body ||
      (await run(
        () =>
          chatRequest(`${path}/messages/${message.seq}`, {
            method: "PUT",
            body: JSON.stringify({ body }),
          }),
        chatErrors,
      ));
    if (!saved) return;
    write(null);
    sent(true);
    text.current?.focus();
  }
  async function send() {
    if (!body || busy) return;
    if (editing) return correct(editing);
    const content = {
      body,
      mentions: mentions.mentioned(body),
      links: attached.flatMap((item) =>
        item.type === "link" ? [{ kind: item.kind, id: item.id }] : [],
      ),
      files: attached.flatMap((item) => (item.type === "file" ? item.id : [])),
      reply: answered?.seq ?? null,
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
        404: msg(
          "One of the linked entries is no longer available. Remove it and try again.",
        ),
      },
    );
    if (!saved) return;
    request.current = { content: "", id: "" };
    setDraft("");
    setAttached([]);
    mentions.clear();
    write(null);
    sent(false);
    text.current?.focus();
  }

  const hidden = attached.filter(
    (item) => item.type === "link" && item.private,
  );
  return (
    <div className="composer">
      {linking && (
        <div
          className="linker"
          role="group"
          aria-label={t("Link to the message")}
        >
          <div className="find">
            <Icon name="search" size={16} />
            <input
              autoFocus
              type="search"
              aria-label={t("Search tasks, notes, meetings and files")}
              placeholder={t("Search tasks, notes, meetings and files")}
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
              ? t("Searching…")
              : links.error !== undefined
                ? t("Search isn’t available now.")
                : free.length === 0
                  ? term
                    ? t("No results among what you can see.")
                    : t("Type to search.")
                  : ""}
          </p>
        </div>
      )}
      {mentions.suggestions}
      {writing && (
        <div className="writing">
          <Icon name={editing ? "edit" : "reply"} size={18} />
          <p>
            <strong>
              {editing
                ? t("You’re editing your message")
                : writing.message.own
                  ? t("Reply to your message")
                  : t("Reply to {name}", { name: writing.message.author })}
            </strong>
            <span>{writing.message.body}</span>
          </p>
          <IconButton
            icon="close"
            label={editing ? t("Stop editing") : t("Don’t reply")}
            onClick={() => {
              write(null);
              text.current?.focus();
            }}
          />
        </div>
      )}
      {attached.length > 0 && (
        <ul className="attached" aria-label={t("Linked to the message")}>
          {attached.map((item) => (
            <li key={item.type + item.id}>
              <span className="quiet">{label(item)}</span> {item.title}
              <IconButton
                icon="close"
                label={t("Remove {title}", { title: item.title })}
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
            ? t("“{title}” is only yours: the others won’t see the link.", {
                title: hidden[0].title,
              })
            : t("Some entries are only yours: the others won’t see the links.")}
        </p>
      )}
      <Problem>{problem}</Problem>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void send();
        }}
      >
        {!editing && (
          <IconButton
            ref={opener}
            icon="clip"
            label={t("Connect")}
            aria-expanded={linking}
            onClick={() => setLinking(!linking)}
          />
        )}
        {!editing && (thread.is_group || thread.project_id !== null) && (
          <IconButton
            icon="at"
            label={t("Mention someone")}
            // The list closes when the words lose the keyboard.
            onPointerDown={(event) => event.preventDefault()}
            onClick={mentions.start}
          />
        )}
        <textarea
          ref={text}
          rows={1}
          autoFocus={eager}
          aria-label={t("Write a message")}
          placeholder={t("Write to {title}", { title: thread.title })}
          maxLength={4000}
          {...mentions.properties}
          onKeyDown={(event) => {
            if (mentions.keyDown(event) || event.nativeEvent.isComposing)
              return;
            if (event.key === "Escape" && writing) {
              event.preventDefault();
              write(null);
              return;
            }
            if (event.key === "ArrowUp" && !draft && !writing && last) {
              event.preventDefault();
              write({ kind: "edit", message: last });
              return;
            }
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
          icon={editing ? "check" : "send"}
          label={editing ? t("Save the changes") : t("Send")}
          type="submit"
          className="square send"
          disabled={busy || !body}
        />
      </form>
    </div>
  );
}
