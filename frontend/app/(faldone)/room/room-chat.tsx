"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { request } from "../../model";
import { Problem } from "../sheet";
import { useAction } from "../workspace";
import { addToMinutes } from "./minutes";

const reactionLabels = { like: "Mi piace", clap: "Applauso", heart: "Cuore" };
type Reaction = keyof typeof reactionLabels;
export interface RoomMessage {
  id: string;
  body: string;
  author: string;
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
}: {
  path: string;
  room: RoomMessages | undefined;
  refresh: () => void;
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
      { 429: "Hai inviato molti messaggi in poco tempo. Riprova tra poco." },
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
        aria-label="Messaggi della sala"
      >
        <li className="quiet">
          Questa chat si chiude con la sala. Quello che serve dopo va nel
          verbale.
        </li>
        {room?.items.map((message) => (
          <li key={message.id}>
            <p className="message-author">
              <strong>{message.author}</strong>
            </p>
            <p className="bubble">{message.body}</p>
            <div className="reactions">
              {(Object.keys(reactionLabels) as Reaction[]).map((kind) => {
                const reaction = message.reactions.find(
                  (entry) => entry.reaction === kind,
                );
                return (
                  <button
                    key={kind}
                    type="button"
                    disabled={busy}
                    aria-pressed={reaction?.mine ?? false}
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
                    {reactionLabels[kind]}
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
                      ? "Nel verbale"
                      : "Porta nel verbale"}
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
                    Rimuovi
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
        <div>
          <input
            className="input"
            aria-label="Messaggio alla sala"
            placeholder="Scrivi a chi è in sala"
            maxLength={2000}
            value={body}
            onChange={(event) => setBody(event.target.value)}
          />
          <button className="button primary" disabled={busy || !body.trim()}>
            Invia
          </button>
        </div>
      </form>
    </div>
  );
}
