"use client";

import { useId, useState } from "react";
import { msg, t } from "../../text";
import { Face } from "../person";
import { FreshSignIn, Problem, Sheet } from "../sheet";
import { useAction, useReceipt, useWorkspace } from "../workspace";
import { chatRequest, useChat, type Person } from "./chat";

const maximumPeople = 19;

export function StartSheet({ started }: { started: (thread: string) => void }) {
  const { id } = useWorkspace();
  const form = useId();
  const [query, setQuery] = useState("");
  const [chosen, setChosen] = useState<Person[]>([]);
  const [title, setTitle] = useState("");
  const [channel, setChannel] = useState(false);
  const people = useChat<{ items: Person[] }>(
    `workspaces/${id}/members?q=${encodeURIComponent(query.trim())}`,
    0,
  );
  const { run, busy, problem, fresh, clear } = useAction(() => {});
  const receipt = useReceipt();
  const named = channel || chosen.length > 1;
  const listed = [
    ...chosen,
    ...(people.data?.items ?? []).filter(
      (person) => !chosen.some(({ id }) => id === person.id),
    ),
  ];

  async function start() {
    const content = {
      title: named ? title.trim() : null,
      members: chosen.map((person) => person.id).sort(),
      ...(channel && { is_channel: true }),
    };
    const saved = await run(
      () =>
        chatRequest<{ id: string }>(`workspaces/${id}/threads`, {
          method: "POST",
          body: JSON.stringify({
            id: receipt(JSON.stringify(content))["Idempotency-Key"],
            ...content,
          }),
        }),
      { 404: msg("One of the chosen people isn’t available.") },
    );
    if (saved) started(saved.value.id);
  }
  return (
    <Sheet
      title={t("New conversation")}
      kind={t("Messages")}
      object="messages"
      foot={
        <button
          form={form}
          className="button primary"
          disabled={busy || !chosen.length || (named && !title.trim())}
        >
          {channel
            ? t("Create the channel")
            : named
              ? t("Create the group")
              : t("Open the conversation")}
        </button>
      }
    >
      <form
        id={form}
        onSubmit={(event) => {
          event.preventDefault();
          void start();
        }}
      >
        <div className="choices track" role="group" aria-label={t("Type")}>
          {[
            [false, t("People")],
            [true, t("Private channel")],
          ].map(([value, name]) => (
            <button
              key={name as string}
              type="button"
              aria-pressed={channel === value}
              disabled={busy}
              onClick={() => setChannel(value as boolean)}
            >
              {name}
            </button>
          ))}
        </div>
        {named && (
          <label className="field">
            {channel ? t("Channel name") : t("Group name")}
            <input
              className="input"
              value={title}
              maxLength={100}
              required
              onChange={(event) => setTitle(event.target.value)}
            />
          </label>
        )}
        <label className="field">
          {t("With whom")}
          <input
            className="input"
            type="search"
            value={query}
            maxLength={100}
            placeholder={t("Search the workspace")}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
        <ul className="steps people" aria-label={t("People")}>
          {listed.map((person) => {
            const checked = chosen.some(({ id }) => id === person.id);
            return (
              <li key={person.id}>
                <label>
                  <Face person={person} workspace={id} />
                  <span>
                    {person.name}{" "}
                    {person.title && (
                      <span className="quiet">{person.title}</span>
                    )}
                  </span>
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={
                      busy || (!checked && chosen.length >= maximumPeople)
                    }
                    onChange={() =>
                      setChosen(
                        checked
                          ? chosen.filter(({ id }) => id !== person.id)
                          : [...chosen, person],
                      )
                    }
                  />
                </label>
              </li>
            );
          })}
        </ul>
        {people.error !== undefined ? (
          <Problem>{t("Couldn’t search for people.")}</Problem>
        ) : (
          people.data &&
          listed.length === 0 && <p className="quiet">{t("No one found.")}</p>
        )}
        <p className="quiet">
          {channel
            ? t(
                "You decide who joins and who leaves. People who join can also read the messages already written.",
              )
            : t(
                "With several people you create a group, which anyone can leave.",
              )}
        </p>
        {fresh && <FreshSignIn confirmed={clear} />}
        <Problem>{problem}</Problem>
      </form>
    </Sheet>
  );
}
