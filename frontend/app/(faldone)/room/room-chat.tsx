"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { request } from "../../model";
import { msg, t } from "../../text";
import { Emoji } from "../emoji";
import { Face, personSheet } from "../person";
import { IconButton } from "../form-parts";
import { Problem } from "../sheet";
import { useAction } from "../workspace";
import type { RoomPerson } from "./meeting";
import { addToMinutes } from "./minutes";

const reactions = {
  like: ["👍", msg("Like")],
  clap: ["👏", msg("Applause")],
  heart: ["❤️", msg("Heart")],
} as const;
type Reaction = keyof typeof reactions;
export interface RoomMessage {
  id: string;
  body: string;
  author: string;
  author_id: string;
  reactions: { reaction: Reaction; count: number; mine: boolean }[];
}
export interface RoomMessages {
  items: RoomMessage[];
  can_moderate: boolean;
}

export function RoomChat({
  path,
  room,
  refresh,
  workspace,
  people,
  open,
}: {
  path: string;
  room: RoomMessages | undefined;
  refresh: () => void;
  workspace: string;
  people: RoomPerson[] | undefined;
  /** Opens a sheet beside the room, which shrinks. */
  open: (sheet: string) => void;
}) {
  const [body, setBody] = useState("");
  const [moved, setMoved] = useState<string[]>([]);
  const { run, busy, problem } = useAction(refresh);
  const pending = useRef({ body: "", id: "" });
  const list = useRef<HTMLUListElement>(null);
  const newest = room?.items.at(-1)?.id;
  useLayoutEffect(() => {
    if (list.current) list.current.scrollTop = list.current.scrollHeight;
  }, [newest]);

  async function send() {
    const text = body.trim();
    if (!text) return;
    if (pending.current.body !== text)
      pending.current = { body: text, id: crypto.randomUUID() };
    const saved = await run(
      () =>
        request(`${path}/messages/${pending.current.id}`, {
          method: "PUT",
          body: JSON.stringify({ body: text }),
        }),
      {
        429: msg(
          "You’ve sent many messages in a short time. Try again shortly.",
        ),
      },
    );
    if (!saved) return;
    pending.current = { body: "", id: "" };
    setBody("");
  }

  return (
    <div className="minutes">
      <ul
        className="minutes-body room-chat"
        ref={list}
        tabIndex={0}
        aria-label={t("Room messages")}
      >
        <li className="quiet">
          {t(
            "This chat closes with the room. What you need later belongs in the minutes.",
          )}
        </li>
        {room?.items.map((message) => (
          <li key={message.id}>
            <p className="message-author">
              <button
                type="button"
                className="person-name"
                onClick={() => open(personSheet(message.author_id))}
              >
                <Face
                  person={
                    people?.find(({ id }) => id === message.author_id) ?? {
                      name: message.author,
                    }
                  }
                  workspace={workspace}
                />
                {message.author}
              </button>
            </p>
            <p className="bubble">{message.body}</p>
            <div className="reactions">
              {(Object.keys(reactions) as Reaction[]).map((kind) => {
                const reaction = message.reactions.find(
                  (entry) => entry.reaction === kind,
                );
                return (
                  <button
                    key={kind}
                    type="button"
                    disabled={busy}
                    aria-pressed={reaction?.mine ?? false}
                    title={t(reactions[kind][1])}
                    onClick={() =>
                      void run(() =>
                        request(
                          `${path}/messages/${message.id}/reactions/${kind}`,
                          {
                            method: "PUT",
                            body: JSON.stringify({ active: !reaction?.mine }),
                          },
                        ),
                      )
                    }
                  >
                    <Emoji reaction={reactions[kind]} />
                    {reaction ? " " + reaction.count : ""}
                  </button>
                );
              })}
              {room.can_moderate && (
                <>
                  <button
                    type="button"
                    disabled={busy || moved.includes(message.id)}
                    onClick={async () => {
                      const saved = await run(() =>
                        addToMinutes(
                          path,
                          "action",
                          message.body.replace(/\s+/g, " ").slice(0, 160),
                          message.id,
                        ),
                      );
                      if (saved) setMoved((ids) => [...ids, message.id]);
                    }}
                  >
                    {moved.includes(message.id)
                      ? t("In the minutes")
                      : t("Add to the minutes")}
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      void run(() =>
                        request(`${path}/messages/${message.id}`, {
                          method: "DELETE",
                        }),
                      )
                    }
                  >
                    {t("Remove::message")}
                  </button>
                </>
              )}
            </div>
          </li>
        ))}
      </ul>
      <form
        className="minutes-add"
        onSubmit={(event) => {
          event.preventDefault();
          void send();
        }}
      >
        <Problem>{problem}</Problem>
        <div className="quick-line">
          <input
            aria-label={t("Message to the room")}
            placeholder={t("Write to the people in the room")}
            maxLength={2000}
            value={body}
            onChange={(event) => setBody(event.target.value)}
          />
          <IconButton
            icon="send"
            label={t("Send")}
            type="submit"
            disabled={busy || !body.trim()}
          />
        </div>
      </form>
    </div>
  );
}
