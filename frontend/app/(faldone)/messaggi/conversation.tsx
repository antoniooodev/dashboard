"use client";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { localEventDay } from "../../model";
import { t } from "../../text";
import { useDirectPresence } from "../../use-direct-presence";
import { AreaObject } from "../art";
import { Icon } from "../icons";
import { IconButton } from "../form-parts";
import { personSheet } from "../person";
import { meetingScreen, ScreenLink } from "../screen-link";
import { Problem, SheetStatus } from "../sheet";
import { signIn } from "../../sign-in";
import { useAction, useKept, useWorkspace } from "../workspace";
import {
  chatPrefix,
  chatRequest,
  useChat,
  type Message,
  type MessagePage,
} from "./chat";
import { ThreadPicture, UnreadCount } from "./thread-list";
import { ChatSearch, Pins } from "./chat-tools";
import { CallBanner, CallButtons, PastCall } from "./call-parts";
import { callLimit, type CallItem, type CallList } from "./calls";
import { usePhone } from "./phone";
import { Composer, type Writing } from "./composer";
import { MessageItem } from "./message-item";

/** A pause this long starts a new group, even by the same person. */
const pause = 10 * 60_000;

/** The first of the last messages by others that were still to read. */
function firstUnread(messages: Message[], unread: number) {
  let left = unread;
  for (const message of messages)
    if (!message.own && !message.removed && --left === 0) return message.seq;
  return null;
}

const isCall = (entry: Message | CallItem): entry is CallItem =>
  "started_at" in entry;
const entryTime = (entry: Message | CallItem) =>
  isCall(entry) ? entry.started_at : entry.sent_at;

/** Changes when something that was already sent changes. */
const pageVersion = (page: MessagePage | undefined) =>
  `${page?.thread.moderation_revision ?? 0}:${page?.thread.content_revision ?? 0}`;

export function Conversation({
  thread: id,
  anchor,
  revision,
  live,
  refresh,
  back,
  latest: showLatest,
  reach,
  unread = 0,
  frame,
  reading = true,
}: {
  thread: string;
  /** Message to show first, when a link points to one. */
  anchor: number | null;
  revision: number;
  live: boolean;
  refresh: () => void;
  back: () => void;
  latest: () => void;
  /** Opens the conversation at a message that is not on the page. */
  reach: (seq: number) => void;
  /** Messages to read when the conversation opened. */
  unread?: number;
  /** The window over another area has its own controls and always goes back. */
  frame?: { controls: React.ReactNode; waiting: number; write: boolean };
  /** Out of sight, new messages arrive but stay unread. */
  reading?: boolean;
}) {
  const {
    id: workspace,
    profile,
    projects,
    overview,
    zone,
    open,
  } = useWorkspace();
  const path = `workspaces/${workspace}/threads/${id}`;
  const {
    data: page,
    error,
    retry,
  } = useChat<MessagePage>(
    path + (anchor ? "?before=" + (anchor + 1) : ""),
    revision,
  );
  const [older, setOlder] = useState<{
    messages: Message[];
    next: number | null;
    version: string;
  } | null>(null);
  const [writing, setWriting] = useState<Writing | null>(null);
  const [searching, setSearching] = useState(false);
  const [flash, setFlash] = useState<number | null>(null);
  const [following, setFollowing] = useState(true);
  const paging = useAction(() => {});
  const timeline = useRef<HTMLDivElement>(null);
  const acknowledged = useRef(0);

  const thread = page?.thread;
  const contact = thread?.contact;
  const canExchange = contact?.can_exchange !== false;
  const presence = useDirectPresence(
    thread?.presence_available && canExchange ? path : null,
    chatPrefix,
    signIn,
  );
  const project = projects.get(thread?.project_id ?? "");
  const color = project?.color ?? "none";
  const newest = page?.messages[0]?.seq;
  const version = pageVersion(page);
  // A removed or edited message must not survive in pages read before.
  const kept = older?.version === version ? older : null;
  const next = kept ? kept.next : page?.next;
  const messages = [
    ...new Map(
      [...(kept?.messages ?? []), ...(page?.messages ?? [])].map((message) => [
        message.seq,
        message,
      ]),
    ).values(),
  ].sort((first, second) => first.seq - second.seq);

  // Past calls sit between the messages. The older ones wait for their pages.
  const phone = usePhone();
  const past = useKept<CallList>(
    phone.enabled ? `workspaces/${workspace}/calls?thread=${id}` : null,
    revision,
  ).data?.items;
  const oldest = messages[0]?.sent_at;
  const calls = (past ?? [])
    .filter(({ started_at }) => !anchor && (!next || started_at > oldest))
    .reverse();
  const entries: (Message | CallItem)[] = [...messages, ...calls].sort(
    (first, second) =>
      Date.parse(entryTime(first)) - Date.parse(entryTime(second)),
  );

  // What was new stays marked while the reader is here, also once it is read.
  const [fresh, setFresh] = useState<number | null | undefined>(undefined);
  if (page && fresh === undefined)
    setFresh(anchor ? null : firstUnread(page.messages, unread));

  // A keyboard, a link panel or a new reaction must not hide the latest message.
  const pinned = useRef(following);
  useEffect(() => {
    pinned.current = following;
  }, [following]);
  const ready = page !== undefined;
  useEffect(() => {
    const node = timeline.current;
    if (!node) return;
    const observer = new ResizeObserver(() => {
      if (pinned.current) node.scrollTop = node.scrollHeight;
    });
    observer.observe(node);
    observer.observe(node.lastElementChild!);
    return () => observer.disconnect();
  }, [ready]);
  useLayoutEffect(() => {
    const node = timeline.current;
    if (node && newest && (following || anchor))
      node.scrollTop = node.scrollHeight;
    // Scrolling follows new messages, not every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [newest, anchor]);
  useEffect(() => {
    if (
      !reading ||
      anchor ||
      !following ||
      !newest ||
      newest <= acknowledged.current ||
      document.visibilityState !== "visible"
    )
      return;
    const abort = new AbortController();
    chatRequest(path + "/read", {
      method: "PUT",
      body: JSON.stringify({ seq: newest }),
      signal: abort.signal,
    }).then(
      () => {
        acknowledged.current = Math.max(acknowledged.current, newest);
        refresh();
      },
      // The next signal tries again.
      () => {},
    );
    return () => abort.abort();
  }, [path, newest, following, anchor, revision, refresh, reading]);

  async function more() {
    const node = timeline.current!;
    const fromEnd = node.scrollHeight - node.scrollTop;
    const result = await paging.run(() =>
      chatRequest<MessagePage>(path + "?before=" + next),
    );
    if (!result) return;
    setOlder({
      messages: [...result.value.messages, ...(kept?.messages ?? [])],
      next: result.value.next,
      version: pageVersion(result.value),
    });
    requestAnimationFrame(() => {
      node.scrollTop = node.scrollHeight - fromEnd;
    });
  }
  const flashing = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(flashing.current), []);
  const show = useCallback(
    (seq: number) => {
      const item = timeline.current?.querySelector(`[data-seq="${seq}"]`);
      if (!item) return reach(seq);
      setFollowing(false);
      item.scrollIntoView({ block: "center" });
      clearTimeout(flashing.current);
      setFlash(seq);
      flashing.current = setTimeout(() => setFlash(null), 1600);
    },
    [reach],
  );

  if (!page || !thread)
    return (
      <div className="chat-wait">
        <button
          type="button"
          className={frame ? "link" : "link phone-only"}
          onClick={back}
        >
          {t("Back to conversations")}
        </button>
        <SheetStatus error={error} retry={retry} />
      </div>
    );
  const shared = thread.is_group || thread.project_id;
  const known = thread.people ?? [];
  const peer = shared
    ? undefined
    : known.find((person) => person.id !== profile.account_id);
  const callable =
    phone.enabled &&
    canExchange &&
    known.length > 1 &&
    known.length <= callLimit;
  let previous: Message | undefined;
  let day = "";
  return (
    <>
      <header className="chat-head" data-color={color}>
        <button
          type="button"
          className={frame ? "chat-back" : "chat-back phone-only"}
          aria-label={t("Back to conversations")}
          onClick={back}
        >
          <Icon name="back" size={20} />
          {frame && <UnreadCount count={frame.waiting} />}
        </button>
        <ThreadPicture title={thread.title} person={peer} project={project} />
        <div>
          <h2>
            {peer ? (
              <button
                type="button"
                className="person-name"
                data-opens={personSheet(peer.id)}
                onClick={() => open(personSheet(peer.id))}
              >
                {thread.title}
              </button>
            ) : (
              thread.title
            )}
          </h2>
          <p>
            {shared
              ? thread.participants.join(", ")
              : presence.visible
                ? t("Here now")
                : (peer?.title ?? t("Direct message"))}
          </p>
        </div>
        {callable && <CallButtons thread={thread} narrow={Boolean(frame)} />}
        {frame ? (
          frame.controls
        ) : (
          <div className="actions">
            {thread.presence_available && canExchange && (
              <button
                type="button"
                className="button presence"
                aria-label={t("Show that I’m here")}
                aria-pressed={presence.sharing}
                disabled={presence.starting}
                title={t("Show that I’m here")}
                onClick={() => void presence.toggle()}
              >
                <span className="presence-dot" aria-hidden="true" />
                <span className="phone-hidden">{t("I’m here")}</span>
              </button>
            )}
            {overview.canScheduleMeeting && (
              <ScreenLink
                className="square bare desktop-only"
                aria-label={t("Plan a meeting")}
                title={t("Plan a meeting")}
                href={meetingScreen(workspace, {
                  sheet: "new:" + (thread.project_id ?? ""),
                })}
              >
                <Icon name="calendar" />
              </ScreenLink>
            )}
            <IconButton
              icon="search"
              label={t("Search this conversation")}
              aria-expanded={searching}
              onClick={() => setSearching(!searching)}
            />
            <button
              type="button"
              className="button"
              data-opens="about"
              onClick={() => open("about")}
            >
              {t("Details")}
            </button>
          </div>
        )}
      </header>
      {searching && (
        <ChatSearch
          path={path}
          reach={show}
          close={() => setSearching(false)}
        />
      )}
      <CallBanner thread={thread} />
      <Pins pins={thread.pins ?? []} reach={show} />
      {!live && (
        <p className="chat-notice" role="status">
          {t("Connection lost. Retrying automatically…")}
        </p>
      )}
      {presence.issue && (
        <p className="chat-notice" role="alert">
          {presence.issue}
        </p>
      )}
      {anchor && (
        <p className="chat-notice">
          {t("You’re reading an earlier point of the conversation.")}{" "}
          <button
            type="button"
            className="link"
            onClick={() => {
              setOlder(null);
              setFollowing(true);
              showLatest();
            }}
          >
            {t("Go to the latest messages")}
          </button>
        </p>
      )}
      <div
        className="timeline"
        role="log"
        aria-label={t("Messages of {title}", { title: thread.title })}
        tabIndex={0}
        ref={timeline}
        onScroll={({ currentTarget: node }) =>
          setFollowing(
            node.scrollHeight - node.clientHeight - node.scrollTop < 48,
          )
        }
      >
        <div className="timeline-start">
          {next && (
            <button
              type="button"
              className="button"
              disabled={paging.busy}
              onClick={() => void more()}
            >
              {t("Earlier messages")}
            </button>
          )}
          <Problem>{paging.problem}</Problem>
          {entries.length === 0 && (
            <div className="empty">
              <AreaObject name="messages" />
              <p>{t("No messages. Write the first one.")}</p>
            </div>
          )}
        </div>
        <ol data-color={color}>
          {entries.map((message) => {
            const sentDay = localEventDay(entryTime(message), zone);
            const newDay = sentDay !== day;
            if (isCall(message)) {
              day = sentDay;
              previous = undefined;
              return (
                <PastCall
                  key={message.id}
                  call={message}
                  day={newDay ? sentDay : null}
                  again={
                    callable
                      ? () => phone.call(thread, message.video)
                      : undefined
                  }
                />
              );
            }
            const first =
              newDay ||
              message.seq === fresh ||
              previous?.author_id !== message.author_id ||
              Date.parse(message.sent_at) - Date.parse(previous!.sent_at) >
                pause;
            day = sentDay;
            previous = message;
            return (
              <MessageItem
                key={message.seq}
                message={message}
                thread={thread}
                path={path}
                first={first}
                day={newDay ? sentDay : null}
                fresh={message.seq === fresh}
                flash={message.seq === flash}
                anchor={message.seq === anchor}
                canExchange={canExchange}
                refresh={refresh}
                reply={(message) => setWriting({ kind: "reply", message })}
                edit={(message) => setWriting({ kind: "edit", message })}
                reach={show}
                settled={() => timeline.current?.focus({ preventScroll: true })}
              />
            );
          })}
        </ol>
      </div>
      {error !== undefined && (
        <Problem>{t("The conversation may not be up to date.")}</Problem>
      )}
      {canExchange ? (
        <Composer
          key={id}
          thread={thread}
          eager={frame?.write}
          writing={writing}
          write={setWriting}
          last={messages.findLast(({ own, removed }) => own && !removed)}
          sent={(edited) => {
            if (edited) return refresh();
            setFollowing(true);
            setFresh(null);
            if (anchor) showLatest();
            refresh();
          }}
        />
      ) : (
        <p className="chat-notice" role="status">
          {contact?.blocked
            ? t(
                "You’ve blocked this contact. You can still read the conversation.",
              )
            : t("Direct messages between you are suspended.")}
        </p>
      )}
    </>
  );
}
