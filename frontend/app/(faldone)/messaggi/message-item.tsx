"use client";

import { useState } from "react";
import { msg, t } from "../../text";
import { Confirm } from "../amministrazione/parts";
import { DeskMenu, type MenuEntry } from "../documenti/desk-menu";
import { Emoji } from "../emoji";
import { Icon } from "../icons";
import { Face, personSheet } from "../person";
import { FreshSignIn, Problem } from "../sheet";
import { nearDayLabel, timeLabel } from "../week";
import { useAction, useWorkspace } from "../workspace";
import {
  chatErrors,
  chatRequest,
  excerptWords,
  quickReactions,
  reactions,
  type Message,
  type Reaction,
  type ReactionCode,
  type ThreadDetail,
} from "./chat";
import { MessageText } from "./message-text";
import { FileCard, LinkCard } from "./resources";

const reactionCodes = Object.keys(reactions) as ReactionCode[];

function reactionPeople({ mine, people }: Reaction) {
  const names = [...(mine ? [t("You")] : []), ...(people ?? [])];
  return names.join(", ");
}

/** One message with what the reader can do about it. */
export function MessageItem({
  message,
  thread,
  path,
  first,
  day,
  fresh,
  flash,
  anchor,
  canExchange,
  refresh,
  reply,
  edit,
  reach,
  settled,
}: {
  message: Message;
  thread: ThreadDetail;
  /** Address of the conversation. */
  path: string;
  /** The first of several messages by the same person. */
  first: boolean;
  /** The day to announce above the message. */
  day: string | null;
  /** The first message that the reader had not seen. */
  fresh: boolean;
  flash: boolean;
  anchor: boolean;
  canExchange: boolean;
  refresh: () => void;
  reply: (message: Message) => void;
  edit: (message: Message) => void;
  /** Shows another message of the conversation. */
  reach: (seq: number) => void;
  /** The message was removed, so the keyboard needs another place. */
  settled: () => void;
}) {
  const { id: workspace, overview, today, zone, open } = useWorkspace();
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [removing, setRemoving] = useState(false);
  const { run, busy, problem } = useAction(refresh);
  const removal = useAction(refresh);
  const { seq, own, removed } = message;
  const address = `${path}/messages/${seq}`;
  const speaker = own ? t("You") : message.author;
  const writer = thread.people?.find(({ id }) => id === message.author_id);
  const shared = thread.is_group || thread.project_id !== null;
  const actions = !removed && (canExchange || shared);
  const pinned = thread.pins?.some((pin) => pin.seq === seq) ?? false;
  const mine = (code: ReactionCode) =>
    message.reactions?.some(
      (reaction) => reaction.code === code && reaction.mine,
    ) ?? false;
  const react = (code: ReactionCode) =>
    void run(
      () =>
        chatRequest(path + "/reactions", {
          method: "PUT",
          body: JSON.stringify({ seq, code, enabled: !mine(code) }),
        }),
      chatErrors,
    );
  const pin = () =>
    void run(
      () =>
        chatRequest(address + "/pin", { method: pinned ? "DELETE" : "PUT" }),
      {
        ...chatErrors,
        409: msg("You can pin up to 20 messages. Unpin one first."),
      },
    );
  async function remove() {
    const done = await removal.run(() =>
      own
        ? chatRequest(address, { method: "DELETE" })
        : chatRequest(address + "/moderation", { method: "PUT" }),
    );
    if (!done) return;
    setRemoving(false);
    settled();
  }

  const entries: MenuEntry[] = [
    ...(canExchange
      ? [
          {
            id: "reply",
            label: t("Reply"),
            icon: "reply" as const,
            run: () => reply(message),
          },
        ]
      : []),
    ...(overview.modules.tasks && overview.projects.length > 0
      ? [
          {
            id: "task",
            label: t("Create task"),
            icon: "task" as const,
            run: () => open("from:" + seq),
          },
        ]
      : []),
    {
      id: "copy",
      label: t("Copy the text"),
      icon: "copy",
      // Without permission for the clipboard the words can still be selected.
      run: () =>
        void navigator.clipboard.writeText(message.body).catch(() => {}),
    },
    ...(canExchange
      ? [
          {
            id: "pin",
            label: pinned ? t("Unpin") : t("Pin for everyone"),
            icon: "pin" as const,
            run: pin,
          },
        ]
      : []),
    ...(own && canExchange
      ? [
          {
            id: "edit",
            label: t("Edit"),
            icon: "edit" as const,
            apart: true,
            run: () => edit(message),
          },
        ]
      : []),
    ...(own || thread.can_manage_channel
      ? [
          {
            id: "remove",
            label: t("Remove::message"),
            icon: "remove" as const,
            run() {
              removal.clear();
              setRemoving(true);
            },
          },
        ]
      : []),
  ];
  const more = (
    <button
      type="button"
      className="message-more"
      aria-haspopup="menu"
      aria-expanded={menu !== null}
      aria-label={t("More on the message by {speaker}", { speaker })}
      onClick={({ currentTarget }) => {
        const box = currentTarget.getBoundingClientRect();
        setMenu({ x: box.left, y: box.bottom + 6 });
      }}
    >
      <Icon name="more" />
    </button>
  );

  return (
    <li
      className="message"
      data-seq={seq}
      data-own={own || undefined}
      data-first={first || undefined}
      data-flash={flash || undefined}
      data-anchor={anchor || undefined}
      data-menu={menu ? true : undefined}
    >
      {day && <p className="message-day">{nearDayLabel(day, today)}</p>}
      {fresh && (
        <p className="message-fresh">
          <span>{t("New messages")}</span>
        </p>
      )}
      <p className={first ? "message-author" : "visually-hidden"}>
        {first && !own && (
          <Face
            person={writer ?? { name: message.author }}
            workspace={workspace}
          />
        )}
        {first && writer && !own ? (
          <button
            type="button"
            className="person-name"
            data-opens={personSheet(writer.id)}
            onClick={() => open(personSheet(writer.id))}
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
        <div className="bubble" data-removed={removed || undefined}>
          {message.reply && (
            <button
              type="button"
              className="quoted"
              title={t("Go to the message")}
              onClick={() => reach(message.reply!.seq)}
            >
              <strong>
                {message.reply.own ? t("You") : message.reply.author}
              </strong>
              <span>{excerptWords(message.reply)}</span>
            </button>
          )}
          <p>
            {removed ? t("Message removed") : <MessageText message={message} />}
          </p>
          {(message.edited || pinned) && (
            <p className="message-marks">
              {pinned && (
                <>
                  <Icon name="pin" size={13} /> {t("Pinned::message")}
                </>
              )}
              {pinned && message.edited && ", "}
              {message.edited && t("edited::message")}
            </p>
          )}
        </div>
        {actions && (
          <div
            className="message-actions"
            role="group"
            aria-label={t("Actions on the message by {speaker}", { speaker })}
          >
            {canExchange &&
              quickReactions.map((code) => (
                <button
                  key={code}
                  type="button"
                  title={t(reactions[code][1])}
                  disabled={busy}
                  aria-pressed={mine(code)}
                  onClick={() => react(code)}
                >
                  <Emoji reaction={reactions[code]} />
                </button>
              ))}
            {canExchange && (
              <button
                type="button"
                title={t("Reply")}
                aria-label={t("Reply")}
                onClick={() => reply(message)}
              >
                <Icon name="reply" />
              </button>
            )}
            {more}
          </div>
        )}
      </div>
      {menu && (
        <DeskMenu
          label={t("Actions on the message by {speaker}", { speaker })}
          at={menu}
          entries={entries}
          close={() => setMenu(null)}
          head={
            canExchange && (
              <div
                className="reaction-row"
                role="group"
                aria-label={t("React")}
              >
                {reactionCodes.map((code) => (
                  <button
                    key={code}
                    type="button"
                    role="menuitemcheckbox"
                    aria-checked={mine(code)}
                    title={t(reactions[code][1])}
                    disabled={busy}
                    onClick={() => {
                      setMenu(null);
                      react(code);
                    }}
                  >
                    <Emoji reaction={reactions[code]} />
                  </button>
                ))}
              </div>
            )
          }
        />
      )}
      {removing && !removed && (
        <div className="message-removal">
          <Confirm
            label={
              own
                ? t("Remove your message?")
                : t("Remove the message by {speaker}?", { speaker })
            }
            effect={t(
              "The text disappears for everyone from the conversation, search and alerts. A line still says that a message was removed.",
            )}
            action={t("Remove for everyone")}
            busy={removal.busy}
            confirm={() => void remove()}
            cancel={() => {
              removal.clear();
              setRemoving(false);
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
          <FileCard key={file.id} file={file} thread={thread.id} seq={seq} />
        ))}
      {Boolean(message.reactions?.length) && (
        <div className="reactions">
          {message.reactions!.map((reaction) => (
            <button
              key={reaction.code}
              type="button"
              title={reactionPeople(reaction)}
              aria-pressed={reaction.mine}
              disabled={busy || !canExchange}
              onClick={() => react(reaction.code)}
            >
              <Emoji reaction={reactions[reaction.code]} /> {reaction.count}
            </button>
          ))}
        </div>
      )}
      <Problem>{problem}</Problem>
    </li>
  );
}
