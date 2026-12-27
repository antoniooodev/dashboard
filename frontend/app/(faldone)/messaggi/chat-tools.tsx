"use client";

import { useState } from "react";
import { localEventDay } from "../../model";
import { t } from "../../text";
import { IconButton } from "../form-parts";
import { Icon } from "../icons";
import { useSettled } from "../mentions";
import { nearDayLabel, timeLabel } from "../week";
import { useWorkspace } from "../workspace";
import { excerptWords, useChat, type Excerpt } from "./chat";

/** The pinned messages, below the head of the conversation. */
export function Pins({
  pins,
  reach,
}: {
  pins: Excerpt[];
  reach: (seq: number) => void;
}) {
  const [all, setAll] = useState(false);
  if (!pins.length) return null;
  return (
    <section className="pins" aria-label={t("Pinned messages")}>
      <Icon name="pin" size={18} />
      <ul>
        {(all ? pins : pins.slice(0, 1)).map((pin) => (
          <li key={pin.seq}>
            <button type="button" onClick={() => reach(pin.seq)}>
              <strong>{pin.author}</strong> <span>{excerptWords(pin)}</span>
            </button>
          </li>
        ))}
      </ul>
      {pins.length > 1 && (
        <button
          type="button"
          className="link"
          aria-expanded={all}
          onClick={() => setAll(!all)}
        >
          {all ? t("Show one") : t("All {count}", { count: pins.length })}
        </button>
      )}
    </section>
  );
}

interface Found {
  seq: number;
  author: string;
  own: boolean;
  sent_at: string;
  excerpt: string;
}

/** Finds words in this conversation. */
export function ChatSearch({
  path,
  reach,
  close,
}: {
  path: string;
  reach: (seq: number) => void;
  close: () => void;
}) {
  const { today, zone } = useWorkspace();
  const [words, setWords] = useState("");
  const term = useSettled(words.trim());
  const { data, error } = useChat<{ items: Found[] }>(
    term ? path + "/search?q=" + encodeURIComponent(term) : null,
    0,
  );
  return (
    <div
      className="linker chat-search"
      role="search"
      aria-label={t("Search this conversation")}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        close();
      }}
    >
      <div className="find">
        <Icon name="search" size={16} />
        <input
          autoFocus
          type="search"
          aria-label={t("Search this conversation")}
          placeholder={t("Search this conversation")}
          maxLength={100}
          value={words}
          onChange={(event) => setWords(event.target.value)}
        />
        <IconButton icon="close" label={t("Close")} onClick={close} />
      </div>
      <ul>
        {term &&
          data?.items.map((item) => (
            <li key={item.seq}>
              <button
                type="button"
                // The field keeps the focus, so Escape still closes the search.
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => reach(item.seq)}
              >
                <strong>{item.own ? t("You") : item.author}</strong>
                <span>
                  {nearDayLabel(localEventDay(item.sent_at, zone), today)}{" "}
                  {timeLabel(item.sent_at, zone)}
                </span>
                <em>{item.excerpt}</em>
              </button>
            </li>
          ))}
      </ul>
      <p role="status">
        {error !== undefined
          ? t("Search isn’t available now.")
          : term && data?.items.length === 0
            ? t("No message has these words.")
            : ""}
      </p>
    </div>
  );
}
