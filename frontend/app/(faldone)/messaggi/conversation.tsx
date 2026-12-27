"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { localEventDay } from "../../model";
import { t } from "../../text";
import { useDirectPresence } from "../../use-direct-presence";
import { AreaObject } from "../art";
import { Confirm } from "../amministrazione/parts";
import { Icon } from "../icons";
import { Emoji } from "../emoji";
import { Face, personSheet } from "../person";
import { meetingScreen, ScreenLink } from "../screen-link";
import { FreshSignIn, Problem, SheetStatus } from "../sheet";
import { nearDayLabel, timeLabel } from "../week";
import { signIn } from "../../sign-in";
import { useAction, useWorkspace } from "../workspace";
import {
  chatErrors,
  chatPrefix,
  chatRequest,
  reactions,
  useChat,
  type Message,
  type MessagePage,
  type ReactionCode,
} from "./chat";
import { ThreadPicture, UnreadCount } from "./thread-list";
import { Composer } from "./composer";
import { FileCard, LinkCard } from "./resources";

const reactionCodes = Object.keys(reactions) as ReactionCode[];

export function Conversation({
  thread: id,
  anchor,
  revision,
  live,
  refresh,
  back,
  latest: showLatest,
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
    today,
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
    moderation: number;
  } | null>(null);
  const [chosen, setChosen] = useState<number | null>(null);
  const [following, setFollowing] = useState(true);
  const { run, busy, problem } = useAction(refresh);
  const paging = useAction(() => {});
  const [removing, setRemoving] = useState<number | null>(null);
  const removal = useAction(refresh);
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
  const moderation = thread?.moderation_revision ?? 0;
  // A removed message must not survive in pages read before its removal.
  const kept = older?.moderation === moderation ? older : null;
  const next = kept ? kept.next : page?.next;
  const messages = [
    ...new Map(
      [...(kept?.messages ?? []), ...(page?.messages ?? [])].map((message) => [
        message.seq,
        message,
      ]),
    ).values(),
  ].sort((first, second) => first.seq - second.seq);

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
      moderation: result.value.thread.moderation_revision ?? 0,
    });
    requestAnimationFrame(() => {
      node.scrollTop = node.scrollHeight - fromEnd;
    });
  }
  async function remove(seq: number) {
    const removed = await removal.run(() =>
      chatRequest(`${path}/messages/${seq}/moderation`, { method: "PUT" }),
    );
    if (!removed) return;
    setRemoving(null);
    timeline.current?.focus({ preventScroll: true });
  }
  const react = (message: Message, code: ReactionCode) =>
    run(
      () =>
        chatRequest(path + "/reactions", {
          method: "PUT",
          body: JSON.stringify({
            seq: message.seq,
            code,
            enabled: !message.reactions?.some(
              (reaction) => reaction.code === code && reaction.mine,
            ),
          }),
        }),
      chatErrors,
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
  const people = new Map(known.map((person) => [person.id, person]));
  const peer = shared
    ? undefined
    : known.find((person) => person.id !== profile.account_id);
  let day = "";
  let author = "";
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
        {frame ? (
          frame.controls
        ) : (
          <div className="actions">
            {thread.presence_available && canExchange && (
              <button
                type="button"
                className="button"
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
                className="button desktop-only"
                href={meetingScreen(workspace, {
                  sheet: "new:" + (thread.project_id ?? ""),
                })}
              >
                {t("Meeting")}
              </ScreenLink>
            )}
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
          {messages.length === 0 && (
            <div className="empty">
              <AreaObject name="messages" />
              <p>{t("No messages. Write the first one.")}</p>
            </div>
          )}
        </div>
        <ol data-color={color}>
          {messages.map((message) => {
            const sentDay = localEventDay(message.sent_at, zone);
            const newDay = sentDay !== day;
            const speaker = message.own ? t("You") : message.author;
            const first = newDay || speaker !== author;
            day = sentDay;
            author = speaker;
            const writer = message.author_id;
            const actions = !message.removed && (canExchange || shared);
            return (
              <li
                key={message.seq}
                className="message"
                data-own={message.own || undefined}
                data-first={first || undefined}
                data-chosen={chosen === message.seq || undefined}
                data-anchor={message.seq === anchor || undefined}
              >
                {newDay && (
                  <p className="message-day">{nearDayLabel(sentDay, today)}</p>
                )}
                <p className={first ? "message-author" : "visually-hidden"}>
                  {first && !message.own && (
                    <Face
                      person={
                        people.get(writer ?? "") ?? { name: message.author }
                      }
                      workspace={workspace}
                    />
                  )}
                  {first && !message.own && writer && people.has(writer) ? (
                    <button
                      type="button"
                      className="person-name"
                      data-opens={personSheet(writer)}
                      onClick={() => open(personSheet(writer))}
                    >
                      {speaker}
                    </button>
                  ) : (
                    <strong>{speaker}</strong>
                  )}{" "}
                  <time dateTime={message.sent_at}>
                    {timeLabel(message.sent_at, zone)}
                  </time>
                </p>
                <div className="message-row">
                  <p
                    className="bubble"
                    data-removed={message.removed || undefined}
                  >
                    {message.removed ? t("Message removed") : message.body}
                  </p>
                  {actions && (
                    <button
                      type="button"
                      className="message-more"
                      aria-expanded={chosen === message.seq}
                      aria-label={t("Actions on the message by {speaker}", {
                        speaker,
                      })}
                      onClick={() =>
                        setChosen(chosen === message.seq ? null : message.seq)
                      }
                    >
                      <Icon name="more" />
                    </button>
                  )}
                  {actions && (
                    <div
                      className="message-actions"
                      role="group"
                      aria-label={t("Actions on the message by {speaker}", {
                        speaker,
                      })}
                    >
                      {overview.modules.tasks &&
                        overview.projects.length > 0 && (
                          <button
                            type="button"
                            title={t("Create task")}
                            data-opens={"from:" + message.seq}
                            onClick={() => open("from:" + message.seq)}
                          >
                            <Icon name="task" />
                            <span>{t("Create task")}</span>
                          </button>
                        )}
                      {canExchange &&
                        reactionCodes.map((code) => (
                          <button
                            key={code}
                            type="button"
                            title={t(reactions[code][1])}
                            disabled={busy}
                            aria-pressed={
                              message.reactions?.some(
                                (reaction) =>
                                  reaction.code === code && reaction.mine,
                              ) ?? false
                            }
                            onClick={() => {
                              setChosen(null);
                              void react(message, code);
                            }}
                          >
                            <Emoji reaction={reactions[code]} />
                          </button>
                        ))}
                      {thread.can_manage_channel && (
                        <button
                          type="button"
                          title={t("Remove::message")}
                          onClick={() => {
                            setChosen(null);
                            removal.clear();
                            setRemoving(message.seq);
                          }}
                        >
                          <Icon name="remove" />
                          <span>{t("Remove::message")}</span>
                        </button>
                      )}
                    </div>
                  )}
                </div>
                {removing === message.seq && !message.removed && (
                  <div className="message-removal">
                    <Confirm
                      label={t("Remove the message by {speaker}?", { speaker })}
                      effect={t(
                        "The text disappears for everyone from the channel, search and alerts. A line still says that a message was removed.",
                      )}
                      action={t("Remove for everyone")}
                      busy={removal.busy}
                      confirm={() => void remove(message.seq)}
                      cancel={() => {
                        removal.clear();
                        setRemoving(null);
                      }}
                    />
                    {removal.fresh && (
                      <FreshSignIn
                        reason={t(
                          "To remove a message, you need a recent sign-in with two-step verification. Confirm, then try again.",
                        )}
                        confirmed={removal.clear}
                      />
                    )}
                    <Problem>{removal.problem}</Problem>
                  </div>
                )}
                {message.links?.map((item) => (
                  <LinkCard key={item.kind + item.id} item={item} />
                ))}
                {overview.modules.storage &&
                  message.files?.map((file) => (
                    <FileCard
                      key={file.id}
                      file={file}
                      thread={id}
                      seq={message.seq}
                    />
                  ))}
                {Boolean(message.reactions?.length) && (
                  <div className="reactions">
                    {message.reactions!.map((reaction) => (
                      <button
                        key={reaction.code}
                        type="button"
                        title={t(reactions[reaction.code][1])}
                        aria-pressed={reaction.mine}
                        disabled={busy || !canExchange}
                        onClick={() => void react(message, reaction.code)}
                      >
                        <Emoji reaction={reactions[reaction.code]} />{" "}
                        {reaction.count}
                      </button>
                    ))}
                  </div>
                )}
              </li>
            );
          })}
        </ol>
      </div>
      <Problem>{problem}</Problem>
      {error !== undefined && (
        <Problem>{t("The conversation may not be up to date.")}</Problem>
      )}
      {canExchange ? (
        <Composer
          key={id}
          thread={thread}
          eager={frame?.write}
          sent={() => {
            setFollowing(true);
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
