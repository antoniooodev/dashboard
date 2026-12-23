"use client";

import {
  ArrowLeft,
  ChevronUp,
  FolderKanban,
  Heart,
  MessageCircle,
  Plus,
  Search,
  PartyPopper,
  Send,
  SmilePlus,
  ThumbsUp,
  X,
} from "./icons";
import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import { ApiError, request } from "./model";
import { PopoverButton } from "./menu";
import { MentionPicker, type MentionRecipient } from "./mention-picker";
import { FreshLogin } from "./project-team";
import { ChatChannelRoster } from "./chat-channel-roster";
import { ChatMessageModeration } from "./chat-message-moderation";
import { ChatFilePicker, type ChatFile } from "./chat-file-picker";
import { ChatDirectPresence } from "./chat-direct-presence";

type Conversation = {
  id: string;
  title: string;
  unread: number;
  is_group: boolean;
  is_channel?: true;
  project_id: string | null;
  last_seq: number;
};
type Person = { id: string; name: string };
type ContactBlock = {
  blocked: boolean;
  revision: number;
  can_exchange: boolean;
};
const reactionTypes = {
  like: { icon: ThumbsUp, label: "Mi piace" },
  heart: { icon: Heart, label: "Cuore" },
  celebrate: { icon: PartyPopper, label: "Festeggia" },
};
type ReactionCode = keyof typeof reactionTypes;
type Reaction = { code: ReactionCode; count: number; mine: boolean };
type Message = {
  seq: number;
  author: string;
  own: boolean;
  body: string;
  sent_at: string;
  removed?: true;
  reactions?: Reaction[];
  files?: ChatFile[];
};
type ConversationPage = {
  thread: Pick<
    Conversation,
    "id" | "title" | "is_group" | "is_channel" | "project_id"
  > & {
    participants: string[];
    can_manage_channel?: boolean;
    moderation_revision?: number;
    contact?: ContactBlock;
    presence_available?: true;
  };
  messages: Message[];
  next: number | null;
};
type ThreadList = { items: Conversation[]; next: string | null };
const chatPrefix = "/api/chat/v1/";

function messageError(error: unknown) {
  if (error instanceof ApiError && error.status === 423)
    return "I messaggi diretti e le reazioni sono sospesi in questa conversazione.";
  if (error instanceof ApiError && error.status === 429)
    return "Hai inviato molti messaggi in poco tempo. Riprova tra 30 secondi.";
  return error instanceof ApiError && error.status === 409
    ? "Controlla che la conversazione abbia ancora un destinatario attivo."
    : "Impossibile completare l’operazione. Riprova.";
}

/** A composer shortcut: "/name text" runs the action with the text. */
export interface ChatCommand {
  name: string;
  hint: string;
  run: (text: string) => void;
}

export function WorkspaceChat({
  workspace,
  initialThread,
  initialSequence,
  zone,
  expire,
  storageEnabled,
  commands = [],
}: {
  workspace: string;
  initialThread: string;
  initialSequence?: number;
  zone: string;
  expire: () => void;
  storageEnabled: boolean;
  commands?: ChatCommand[];
}) {
  const [selected, setSelected] = useState(initialThread);
  const [selectedSequence, setSelectedSequence] = useState(initialSequence);
  const [creating, setCreating] = useState(false);
  const [threads, setThreads] = useState<ThreadList | null>(null);
  const [issue, setIssue] = useState("");
  const [live, setLive] = useState(true);
  const [blocked, setBlocked] = useState(false);
  const [revision, setRevision] = useState(0);
  const [paging, setPaging] = useState(false);
  const pageRequest = useRef<AbortController>(null);
  const base = "workspaces/" + workspace;

  useEffect(() => {
    const stream = new EventSource(chatPrefix + base + "/events");
    const refresh = () => setRevision((value) => value + 1);
    stream.addEventListener("update", refresh);
    stream.addEventListener("revoked", () => {
      stream.close();
      refresh();
    });
    stream.onopen = () => setLive(true);
    stream.onerror = () => setLive(false);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      stream.close();
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [base]);

  useEffect(() => {
    pageRequest.current?.abort();
    const controller = new AbortController();
    request<ThreadList>(
      base + "/threads",
      { signal: controller.signal },
      chatPrefix,
    )
      .then((result) => {
        if (controller.signal.aborted) return;
        setThreads(result);
        setIssue("");
      })
      .catch((error) => {
        if (controller.signal.aborted) return;
        if (error instanceof ApiError && error.status === 401) expire();
        if (error instanceof ApiError && error.status === 403) {
          setBlocked(true);
          setThreads(null);
          setSelected("");
          setIssue("La chat non è disponibile per questo workspace.");
        } else setIssue("Impossibile caricare le conversazioni.");
      });
    return () => {
      controller.abort();
      pageRequest.current?.abort();
    };
  }, [base, expire, revision]);

  async function moreThreads() {
    if (!threads?.next || paging) return;
    const controller = new AbortController();
    pageRequest.current = controller;
    setPaging(true);
    setIssue("");
    try {
      const result = await request<ThreadList>(
        base + "/threads?before=" + threads.next,
        { signal: controller.signal },
        chatPrefix,
      );
      if (controller.signal.aborted) return;
      setThreads((previous) =>
        previous
          ? {
              items: [
                ...previous.items,
                ...result.items.filter(
                  (row) => !previous.items.some(({ id }) => id === row.id),
                ),
              ],
              next: result.next,
            }
          : result,
      );
    } catch (error) {
      if (controller.signal.aborted) return;
      if (error instanceof ApiError && error.status === 401) expire();
      else setIssue(messageError(error));
    } finally {
      setPaging(false);
    }
  }

  return (
    <div className="card chat-layout" data-open={Boolean(selected || creating)}>
      <aside className="chat-threads" aria-label="Conversazioni">
        <div className="chat-bar">
          <h2>Conversazioni</h2>
          <button
            type="button"
            className="icon-btn"
            aria-label="Nuova conversazione"
            disabled={blocked}
            onClick={() => {
              setSelected("");
              setCreating(true);
            }}
          >
            <Plus size={19} aria-hidden="true" />
          </button>
        </div>
        {issue ? (
          <p className="chat-status" role="alert">
            {issue}
          </p>
        ) : null}
        {!threads && !issue && (
          <p className="chat-status" role="status">
            Caricamento…
          </p>
        )}
        {threads?.items.length === 0 && (
          <p className="chat-status">Nessuna conversazione.</p>
        )}
        <ul className="chat-list">
          {threads?.items.map((thread) => (
            <li key={thread.id}>
              <button
                type="button"
                aria-current={selected === thread.id ? "true" : undefined}
                onClick={() => {
                  setCreating(false);
                  setSelected(thread.id);
                  setSelectedSequence(undefined);
                }}
              >
                {thread.project_id ? (
                  <FolderKanban size={16} aria-hidden="true" />
                ) : (
                  <MessageCircle size={16} aria-hidden="true" />
                )}
                <span>
                  {thread.title}
                  {thread.project_id && (
                    <small className="chat-project-label">Progetto</small>
                  )}
                  {thread.is_channel && (
                    <small className="chat-project-label">Canale</small>
                  )}
                </span>
                {thread.unread > 0 && (
                  <strong aria-label={thread.unread + " messaggi non letti"}>
                    {thread.unread}
                  </strong>
                )}
              </button>
            </li>
          ))}
        </ul>
        {threads?.next && (
          <button
            className="secondary chat-more"
            type="button"
            disabled={paging}
            onClick={() => void moreThreads()}
          >
            Altre conversazioni
          </button>
        )}
      </aside>
      <section
        className="chat-conversation"
        aria-label={creating ? "Nuova conversazione" : "Messaggi"}
      >
        {creating ? (
          <NewConversation
            base={base}
            expire={expire}
            cancel={() => setCreating(false)}
            open={(id) => {
              setCreating(false);
              setSelected(id);
              setRevision((value) => value + 1);
            }}
          />
        ) : selected ? (
          <ConversationView
            key={selected + ":" + (selectedSequence ?? "")}
            base={base}
            thread={selected}
            initialSequence={
              selected === initialThread ? selectedSequence : undefined
            }
            zone={zone}
            revision={revision}
            live={live}
            expire={expire}
            back={() => setSelected("")}
            refresh={() => setRevision((value) => value + 1)}
            storageEnabled={storageEnabled}
            commands={commands}
          />
        ) : (
          <p className="chat-placeholder">
            Seleziona o avvia una conversazione.
          </p>
        )}
      </section>
    </div>
  );
}

function NewConversation({
  base,
  expire,
  cancel,
  open,
}: {
  base: string;
  expire: () => void;
  cancel: () => void;
  open: (id: string) => void;
}) {
  const [q, setQ] = useState("");
  const [people, setPeople] = useState<Person[]>([]);
  const [selected, setSelected] = useState<Person[]>([]);
  const [title, setTitle] = useState("");
  const [channel, setChannel] = useState(false);
  const [fresh, setFresh] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = useRef<{ key: string; id: string } | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    const timeout = window.setTimeout(() => {
      request<{ items: Person[] }>(
        base + "/members?q=" + encodeURIComponent(q),
        { signal: controller.signal },
        chatPrefix,
      )
        .then(({ items }) => {
          setPeople(items);
          setError("");
        })
        .catch((reason) => {
          if (controller.signal.aborted) return;
          if (reason instanceof ApiError && reason.status === 401) expire();
          else setError("Impossibile cercare i partecipanti.");
        });
    }, 160);
    return () => {
      window.clearTimeout(timeout);
      controller.abort();
    };
  }, [base, expire, q]);

  function toggle(person: Person) {
    setSelected((current) =>
      current.some(({ id }) => id === person.id)
        ? current.filter(({ id }) => id !== person.id)
        : current.length < 19
          ? [...current, person]
          : current,
    );
  }

  async function create() {
    if (busy || !selected.length) return;
    const members = selected.map(({ id }) => id).sort();
    const name = title.trim() || null;
    if (channel && !name) return;
    const key = JSON.stringify([name, members, channel]);
    if (pending.current?.key !== key)
      pending.current = { key, id: crypto.randomUUID() };
    setBusy(true);
    setFresh(false);
    setError("");
    try {
      const result = await request<{ id: string }>(
        base + "/threads",
        {
          method: "POST",
          body: JSON.stringify({
            id: pending.current.id,
            title: name,
            members,
            ...(channel && { is_channel: true }),
          }),
        },
        chatPrefix,
      );
      open(result.id);
    } catch (reason) {
      if (reason instanceof ApiError && reason.status === 401) expire();
      else if (reason instanceof ApiError && reason.status === 428)
        setFresh(true);
      else
        setError(
          "Impossibile avviare la conversazione. Verifica i partecipanti e riprova.",
        );
    } finally {
      setBusy(false);
    }
  }

  const listed = [
    ...selected,
    ...people.filter((item) => !selected.some(({ id }) => id === item.id)),
  ];
  const group = selected.length > 1;
  return (
    <div className="chat-compose">
      <div className="composer-card-head">
        <h2>Nuova conversazione</h2>
        <button
          className="icon-btn"
          type="button"
          aria-label="Annulla nuova conversazione"
          onClick={cancel}
          disabled={busy}
        >
          <X size={18} aria-hidden="true" />
        </button>
      </div>
      <form
        className="composer-form"
        onSubmit={(event) => {
          event.preventDefault();
          void create();
        }}
      >
        <label>
          <input
            type="checkbox"
            checked={channel}
            disabled={busy}
            onChange={(event) => setChannel(event.target.checked)}
          />{" "}
          Canale privato
        </label>
        <label className="composer-title">
          <span className="visually-hidden">
            {channel ? "Nome del canale" : "Nome del gruppo"}
          </span>
          <input
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            maxLength={100}
            required={group || channel}
            placeholder={
              channel
                ? "Nome del canale"
                : group
                  ? "Dai un nome al gruppo"
                  : "Nome del gruppo"
            }
          />
        </label>
        <p className="composer-note">
          {channel
            ? "Scegli chi può accedere al canale e alla sua cronologia."
            : selected.length === 0
              ? "Scegli una persona per un messaggio diretto, o più persone per un gruppo."
              : group
                ? "Gruppo di " +
                  (selected.length + 1) +
                  " persone, te compreso: il nome è obbligatorio."
                : "Messaggio diretto con " +
                  selected[0].name +
                  ". Il nome è facoltativo."}
        </p>
        <fieldset className="composer-people chat-people">
          <legend>
            Partecipanti
            <span className="composer-count">
              {selected.length === 0
                ? "nessuno ancora"
                : selected.length === 1
                  ? "1 persona"
                  : selected.length + " persone"}
            </span>
          </legend>
          {selected.length > 0 && (
            <div className="people-chips">
              {selected.map((person) => (
                <button
                  key={person.id}
                  type="button"
                  className="people-chip"
                  disabled={busy}
                  onClick={() => toggle(person)}
                >
                  <span className="person-initials" aria-hidden="true">
                    {initials(person.name)}
                  </span>
                  <span className="visually-hidden">Rimuovi </span>
                  {person.name}
                  <X size={14} aria-hidden="true" />
                </button>
              ))}
            </div>
          )}
          <label className="people-search">
            <Search size={16} aria-hidden="true" />
            <span className="visually-hidden">Cerca partecipanti</span>
            <input
              type="search"
              value={q}
              maxLength={100}
              placeholder="Cerca persone del workspace"
              onChange={(event) => setQ(event.target.value)}
            />
          </label>
          <div className="people-list">
            {listed.map((person) => {
              const checked = selected.some(({ id }) => id === person.id);
              return (
                <label className="person-row" key={person.id}>
                  <span className="person-initials" aria-hidden="true">
                    {initials(person.name)}
                  </span>
                  <span className="person-name">{person.name}</span>
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={busy || (!checked && selected.length >= 19)}
                    onChange={() => toggle(person)}
                  />
                </label>
              );
            })}
          </div>
          {listed.length === 0 && (
            <p className="composer-note">Nessun partecipante corrispondente.</p>
          )}
        </fieldset>
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
        <footer>
          <span className="composer-footnote">
            {selected.length >= 19
              ? "Massimo 19 partecipanti."
              : "Le persone ricevono la conversazione subito."}
          </span>
          <button type="button" className="secondary" onClick={cancel}>
            Annulla
          </button>
          <button
            className="primary"
            type="submit"
            disabled={busy || selected.length === 0 || (group && !title.trim())}
          >
            {channel ? "Crea canale" : "Avvia conversazione"}
          </button>
        </footer>
        {fresh && (
          <FreshLogin
            membership
            newTab
            description="Conferma l’accesso e crea di nuovo il canale."
            confirmed={() => void create()}
          />
        )}
      </form>
    </div>
  );
}

function initials(name: string) {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => [...part][0])
    .join("")
    .toUpperCase();
}

function ConversationView({
  base,
  thread,
  initialSequence,
  zone,
  live,
  revision,
  expire,
  back,
  refresh,
  storageEnabled,
  commands,
}: {
  base: string;
  thread: string;
  initialSequence?: number;
  zone: string;
  live: boolean;
  revision: number;
  expire: () => void;
  back: () => void;
  refresh: () => void;
  storageEnabled: boolean;
  commands: ChatCommand[];
}) {
  const [data, setData] = useState<ConversationPage | null>(null);
  const [older, setOlder] = useState<Message[]>([]);
  const [before, setBefore] = useState<number | null | undefined>();
  const [anchor, setAnchor] = useState(initialSequence);
  const [draft, setDraft] = useState("");
  const [commandIndex, setCommandIndex] = useState(0);
  const [commandsHidden, setCommandsHidden] = useState(false);
  const commandList = useId();
  // "/" followed by letters, before any space, filters the commands.
  const commandQuery = /^\/([\p{L}]*)$/u.exec(draft.split(" ")[0] ?? "");
  const matches =
    commandQuery && !commandsHidden && !draft.includes("\n")
      ? commands.filter((command) =>
          command.name.startsWith(commandQuery[1].toLowerCase()),
        )
      : [];
  function runCommand(command: ChatCommand) {
    const text = draft.replace(/^\/\S*\s?/, "").trim();
    setDraft("");
    setMentions([]);
    setCommandIndex(0);
    command.run(text);
  }
  const [error, setError] = useState("");
  const [mentions, setMentions] = useState<MentionRecipient[]>([]);
  const [files, setFiles] = useState<ChatFile[]>([]);
  const [busy, setBusy] = useState(false);
  const [paging, setPaging] = useState(false);
  const [reacting, setReacting] = useState<number | null>(null);
  const [confirmLeave, setConfirmLeave] = useState(false);
  const [following, setFollowing] = useState(true);
  const acknowledged = useRef(0);
  const moderation = useRef(0);
  const pending = useRef<{ key: string; id: string } | null>(null);
  const timeline = useRef<HTMLDivElement>(null);
  const path = base + "/threads/" + thread;
  const pagePath =
    anchor !== undefined && anchor < 2147483647
      ? path + "?before=" + (anchor + 1)
      : path;
  const latest = data?.messages[0]?.seq;
  const contact = data?.thread.contact;
  const canExchange = contact?.can_exchange !== false;

  useEffect(() => {
    const controller = new AbortController();
    request<ConversationPage>(
      pagePath,
      { signal: controller.signal },
      chatPrefix,
    )
      .then((result) => {
        if (controller.signal.aborted) return;
        const nextModeration = result.thread.moderation_revision ?? 0;
        if (nextModeration !== moderation.current) {
          moderation.current = nextModeration;
          setOlder([]);
          setBefore(undefined);
        }
        setData(result);
      })
      .catch((reason) => {
        if (controller.signal.aborted) return;
        if (reason instanceof ApiError && reason.status === 401) expire();
        else if (
          reason instanceof ApiError &&
          [403, 404].includes(reason.status)
        ) {
          setData(null);
          setOlder([]);
          setError("La conversazione non è più accessibile.");
        } else setError("Impossibile aggiornare la conversazione.");
      });
    return () => controller.abort();
  }, [pagePath, expire, revision]);

  useEffect(() => {
    const node = timeline.current;
    if (node && following && anchor === undefined)
      node.scrollTop = node.scrollHeight;
  }, [latest, following, anchor]);

  useEffect(() => {
    const node = timeline.current;
    if (anchor !== undefined && latest === anchor && node) {
      node.scrollTop = node.scrollHeight;
      node
        .querySelector<HTMLElement>("[data-search-target]")
        ?.focus({ preventScroll: true });
    }
  }, [anchor, latest]);

  useEffect(() => {
    if (
      anchor !== undefined ||
      !following ||
      !latest ||
      latest <= acknowledged.current ||
      document.visibilityState !== "visible"
    )
      return;
    const controller = new AbortController();
    request(
      path + "/read",
      {
        method: "PUT",
        body: JSON.stringify({ seq: latest }),
        signal: controller.signal,
      },
      chatPrefix,
    )
      .then(() => {
        acknowledged.current = Math.max(acknowledged.current, latest);
      })
      .catch((reason) => {
        if (controller.signal.aborted) return;
        if (reason instanceof ApiError && reason.status === 401) expire();
        else setError("Impossibile aggiornare lo stato di lettura.");
      });
    return () => controller.abort();
  }, [path, latest, following, expire, revision, anchor]);

  function showLatest() {
    if (anchor !== undefined) {
      setAnchor(undefined);
      setBefore(undefined);
      setOlder([]);
      setData(null);
    }
    setFollowing(true);
  }

  async function moreMessages() {
    const cursor = before === undefined ? data?.next : before;
    if (!cursor || paging) return;
    const currentModeration = moderation.current;
    setPaging(true);
    try {
      const result = await request<ConversationPage>(
        path + "?before=" + cursor,
        undefined,
        chatPrefix,
      );
      if (
        currentModeration !== moderation.current ||
        (result.thread.moderation_revision ?? 0) !== currentModeration
      ) {
        refresh();
        return;
      }
      setOlder((messages) => [
        ...messages,
        ...result.messages.filter(
          (row) => !messages.some(({ seq }) => seq === row.seq),
        ),
      ]);
      setBefore(result.next);
    } catch (reason) {
      if (reason instanceof ApiError && reason.status === 401) expire();
      else setError(messageError(reason));
    } finally {
      setPaging(false);
    }
  }

  async function send(event: FormEvent) {
    event.preventDefault();
    const sharedFiles = storageEnabled ? files.map(({ id }) => id).sort() : [];
    const body = draft.trim() || (sharedFiles.length ? "Allegato" : "");
    if (!body || busy || !canExchange) return;
    const recipients = mentions.map(({ id }) => id).sort();
    const key = JSON.stringify([body, recipients, sharedFiles]);
    if (pending.current?.key !== key)
      pending.current = { key, id: crypto.randomUUID() };
    setBusy(true);
    setError("");
    try {
      await request(
        path + "/messages",
        {
          method: "POST",
          body: JSON.stringify({
            id: pending.current.id,
            body,
            mentions: recipients,
            files: sharedFiles,
          }),
        },
        chatPrefix,
      );
      pending.current = null;
      setDraft("");
      setMentions([]);
      setFiles([]);
      showLatest();
      refresh();
    } catch (reason) {
      if (reason instanceof ApiError && reason.status === 401) expire();
      else {
        setError(messageError(reason));
        refresh();
      }
    } finally {
      setBusy(false);
    }
  }

  async function changeContactBlock() {
    if (!contact || busy) return;
    setBusy(true);
    setError("");
    try {
      const state = await request<ContactBlock>(
        path + "/contact-block",
        {
          method: "PUT",
          body: JSON.stringify({
            blocked: !contact.blocked,
            revision: contact.revision,
          }),
        },
        chatPrefix,
      );
      setData(
        (current) =>
          current && {
            ...current,
            thread: { ...current.thread, contact: state },
          },
      );
    } catch (reason) {
      if (reason instanceof ApiError && reason.status === 401) expire();
      else setError("Impossibile aggiornare il blocco. Riprova.");
    } finally {
      setBusy(false);
      refresh();
    }
  }

  async function leave() {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await request(path + "/membership", { method: "DELETE" }, chatPrefix);
      back();
      refresh();
    } catch (reason) {
      if (reason instanceof ApiError && reason.status === 401) expire();
      else setError(messageError(reason));
    } finally {
      setBusy(false);
    }
  }

  async function react(message: Message, code: ReactionCode) {
    if (reacting !== null || !canExchange) return;
    setReacting(message.seq);
    setError("");
    const enabled = !message.reactions?.some(
      (reaction) => reaction.code === code && reaction.mine,
    );
    try {
      const { reactions } = await request<{ reactions: Reaction[] }>(
        path + "/reactions",
        {
          method: "PUT",
          body: JSON.stringify({ seq: message.seq, code, enabled }),
        },
        chatPrefix,
      );
      const update = (entries: Message[]) =>
        entries.map((entry) =>
          entry.seq === message.seq ? { ...entry, reactions } : entry,
        );
      setOlder(update);
      setData(
        (current) =>
          current && { ...current, messages: update(current.messages) },
      );
      refresh();
    } catch (reason) {
      if (reason instanceof ApiError && reason.status === 401) expire();
      else {
        setError(messageError(reason));
        refresh();
      }
    } finally {
      setReacting(null);
    }
  }

  function removeMessage(sequence: number) {
    const remove = (entries: Message[]) =>
      entries.map((entry) =>
        entry.seq === sequence
          ? {
              ...entry,
              body: "",
              removed: true as const,
              reactions: undefined,
              files: undefined,
            }
          : entry,
      );
    setOlder(remove);
    setData(
      (current) =>
        current && { ...current, messages: remove(current.messages) },
    );
    timeline.current?.focus();
    refresh();
  }

  const messageMap = new Map(
    [...older, ...(data?.messages ?? [])].map((message) => [
      message.seq,
      message,
    ]),
  );
  const messages = [...messageMap.values()].sort(
    (first, second) => first.seq - second.seq,
  );
  const format = new Intl.DateTimeFormat("it-IT", {
    dateStyle: "short",
    timeStyle: "short",
    timeZone: zone,
  });
  return (
    <>
      <div className="chat-bar">
        <button
          type="button"
          className="icon-btn chat-back"
          aria-label="Torna alle conversazioni"
          onClick={back}
        >
          <ArrowLeft size={18} aria-hidden="true" />
        </button>
        <div className="chat-title">
          <h2>{data?.thread.title ?? "Conversazione"}</h2>
          {(data?.thread.is_group || data?.thread.project_id) && (
            <p>{data.thread.participants.join(", ")}</p>
          )}
        </div>
        {contact && (
          <button
            type="button"
            className="secondary"
            disabled={busy}
            onClick={() => void changeContactBlock()}
          >
            {contact.blocked ? "Sblocca contatto" : "Blocca contatto"}
          </button>
        )}
        {data?.thread.can_manage_channel && (
          <PopoverButton
            label="Gestisci partecipanti del canale"
            placement="bottom-end"
            content={() => (
              <ChatChannelRoster
                base={base}
                thread={thread}
                prefix={chatPrefix}
                expire={expire}
                changed={refresh}
              />
            )}
          >
            Partecipanti
          </PopoverButton>
        )}
        {data?.thread.is_group &&
          !data.thread.can_manage_channel &&
          !confirmLeave && (
            <button
              type="button"
              className="secondary"
              disabled={busy}
              onClick={() => setConfirmLeave(true)}
            >
              {data.thread.is_channel ? "Esci dal canale" : "Esci dal gruppo"}
            </button>
          )}
      </div>
      {!live && (
        <p className="chat-status" role="status">
          Riconnessione in corso…
        </p>
      )}
      {!canExchange && (
        <p className="chat-status" role="status">
          {contact?.blocked
            ? "Contatto bloccato. Puoi ancora consultare la cronologia della conversazione."
            : "I messaggi diretti e le reazioni sono sospesi in questa conversazione."}
        </p>
      )}
      {data?.thread.presence_available && canExchange && (
        <ChatDirectPresence path={path} prefix={chatPrefix} expire={expire} />
      )}
      {confirmLeave && (
        <div className="chat-confirm">
          <p>
            {data?.thread.is_channel
              ? "Uscire da questo canale?"
              : "Uscire da questa conversazione di gruppo?"}
          </p>
          <button
            type="button"
            className="secondary"
            onClick={() => setConfirmLeave(false)}
            disabled={busy}
          >
            Annulla
          </button>
          <button
            type="button"
            className="primary"
            onClick={() => void leave()}
            disabled={busy}
          >
            Esci
          </button>
        </div>
      )}
      {anchor !== undefined && (
        <div className="chat-status">
          <button
            type="button"
            className="secondary"
            onClick={showLatest}
            disabled={paging}
          >
            Mostra i messaggi recenti
          </button>
        </div>
      )}
      <div
        className="chat-timeline"
        role="log"
        aria-label="Cronologia della conversazione"
        tabIndex={-1}
        ref={timeline}
        onScroll={(event) => {
          const node = event.currentTarget;
          setFollowing(
            node.scrollHeight - node.clientHeight - node.scrollTop < 48,
          );
        }}
      >
        {(before === undefined ? data?.next : before) && (
          <button
            className="secondary chat-more"
            type="button"
            disabled={paging}
            onClick={() => void moreMessages()}
          >
            <ChevronUp size={16} aria-hidden="true" /> Messaggi precedenti
          </button>
        )}
        {!data && !error && (
          <p className="chat-status" role="status">
            Caricamento…
          </p>
        )}
        {data && messages.length === 0 && (
          <p className="chat-status">Nessun messaggio. Scrivi il primo.</p>
        )}
        <ol className="chat-messages" role="list">
          {messages.map((message) => {
            const count =
              message.reactions?.reduce(
                (total, reaction) => total + reaction.count,
                0,
              ) ?? 0;
            return (
              <li
                key={message.seq}
                data-own={message.own}
                data-search-target={message.seq === anchor || undefined}
                tabIndex={message.seq === anchor ? -1 : undefined}
              >
                <div className="chat-message-meta">
                  <strong>{message.own ? "Tu" : message.author}</strong>
                  <time dateTime={message.sent_at}>
                    {format.format(new Date(message.sent_at))}
                  </time>
                </div>
                <p>{message.removed ? "Messaggio rimosso" : message.body}</p>
                {storageEnabled && Boolean(message.files?.length) && (
                  <div
                    className="chat-message-files"
                    role="group"
                    aria-label="Allegati del messaggio"
                  >
                    {message.files?.map((file) => (
                      <a
                        key={file.id}
                        href={
                          "/api/v1/" +
                          base +
                          "/chat/threads/" +
                          thread +
                          "/messages/" +
                          message.seq +
                          "/files/" +
                          file.id
                        }
                      >
                        {file.name}
                      </a>
                    ))}
                  </div>
                )}
                {!message.removed && (
                  <div className="chat-reactions">
                    {message.reactions
                      ?.filter((reaction) => reaction.count > 0)
                      .map((reaction) => {
                        const type = reactionTypes[reaction.code];
                        if (!type) return null;
                        const Icon = type.icon;
                        return (
                          <button
                            key={reaction.code}
                            type="button"
                            className="chat-reaction-chip"
                            disabled={reacting !== null || !canExchange}
                            aria-pressed={reaction.mine}
                            aria-label={type.label + ": " + reaction.count}
                            onClick={() => void react(message, reaction.code)}
                          >
                            <Icon size={14} aria-hidden="true" />
                            {reaction.count}
                          </button>
                        );
                      })}
                    <PopoverButton
                      label={"Reazioni al messaggio " + message.seq}
                      className="chat-react-trigger"
                      placement="top-start"
                      panelClassName="chat-react-panel"
                      disabled={!canExchange}
                      content={() => (
                        <div
                          className="toolbar"
                          role="group"
                          aria-label={`Aggiungi o rimuovi una reazione al messaggio ${message.seq}`}
                        >
                          {(Object.keys(reactionTypes) as ReactionCode[]).map(
                            (code) => {
                              const { icon: Icon, label } = reactionTypes[code];
                              const reaction = message.reactions?.find(
                                (item) => item.code === code,
                              );
                              return (
                                <button
                                  key={code}
                                  type="button"
                                  className="secondary"
                                  disabled={reacting !== null || !canExchange}
                                  aria-pressed={reaction?.mine ?? false}
                                  onClick={() => void react(message, code)}
                                >
                                  <Icon size={16} aria-hidden="true" />
                                  {label}
                                  {reaction ? ` (${reaction.count})` : ""}
                                </button>
                              );
                            },
                          )}
                        </div>
                      )}
                    >
                      <SmilePlus size={16} aria-hidden="true" />
                      <span className="visually-hidden">
                        {`Reazioni al messaggio ${message.seq}${count ? ` (${count})` : ""}`}
                      </span>
                    </PopoverButton>
                    {data?.thread.can_manage_channel && (
                      <ChatMessageModeration
                        sequence={message.seq}
                        path={path}
                        prefix={chatPrefix}
                        expire={expire}
                        removed={() => removeMessage(message.seq)}
                      />
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ol>
      </div>
      {error && (
        <p className="chat-status" role="alert">
          {error}
        </p>
      )}
      {data && canExchange && (
        <form className="chat-compose" onSubmit={(event) => void send(event)}>
          {matches.length > 0 && (
            <ul
              id={commandList}
              role="listbox"
              aria-label="Comandi"
              className="chat-commands"
            >
              {matches.map((command, index) => (
                <li
                  key={command.name}
                  id={commandList + "-" + index}
                  role="option"
                  aria-selected={index === commandIndex}
                  onPointerDown={(event) => {
                    event.preventDefault();
                    runCommand(command);
                  }}
                >
                  <b>{"/" + command.name}</b>
                  <span>{command.hint}</span>
                </li>
              ))}
              <li role="presentation" className="chat-commands-help">
                ↑↓ per scegliere · Invio per usare · Esc per chiudere
              </li>
            </ul>
          )}
          <textarea
            aria-label="Scrivi un messaggio"
            placeholder={
              commands.length
                ? "Scrivi un messaggio, / per i comandi…"
                : "Scrivi un messaggio…"
            }
            rows={2}
            maxLength={4000}
            value={draft}
            disabled={busy}
            role={matches.length ? "combobox" : undefined}
            aria-expanded={matches.length ? true : undefined}
            aria-controls={matches.length ? commandList : undefined}
            aria-activedescendant={
              matches.length ? commandList + "-" + commandIndex : undefined
            }
            onChange={(event) => {
              setDraft(event.target.value);
              setCommandIndex(0);
              setCommandsHidden(false);
            }}
            onKeyDown={(event) => {
              if (!matches.length) return;
              if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                event.preventDefault();
                const step = event.key === "ArrowDown" ? 1 : -1;
                setCommandIndex(
                  (commandIndex + step + matches.length) % matches.length,
                );
              } else if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                runCommand(matches[commandIndex]);
              } else if (event.key === "Escape") {
                event.preventDefault();
                setCommandsHidden(true);
              }
            }}
          />
          <MentionPicker
            path={path}
            apiPrefix={chatPrefix}
            selected={mentions}
            changed={setMentions}
            disabled={busy}
            expire={expire}
          />
          {storageEnabled && (
            <ChatFilePicker
              path={path}
              prefix={chatPrefix}
              selected={files}
              changed={setFiles}
              disabled={busy}
              expire={expire}
            />
          )}
          <button
            className="primary"
            type="submit"
            disabled={
              busy || (!draft.trim() && (!storageEnabled || files.length === 0))
            }
          >
            <Send size={17} aria-hidden="true" /> Invia
          </button>
        </form>
      )}
    </>
  );
}
