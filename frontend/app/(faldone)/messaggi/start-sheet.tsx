"use client";

import { useState } from "react";
import { Face } from "../person";
import { FreshSignIn, Problem, Sheet } from "../sheet";
import { useAction, useReceipt, useWorkspace } from "../workspace";
import { chatRequest, useChat, type Person } from "./chat";

const maximumPeople = 19;

export function StartSheet({ started }: { started: (thread: string) => void }) {
  const { id } = useWorkspace();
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
      { 404: "Una delle persone scelte non è disponibile." },
    );
    if (saved) started(saved.value.id);
  }
  return (
    <Sheet title="Nuova conversazione" kind="Messaggi" object="messages">
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void start();
        }}
      >
        <label className="field">
          Con chi
          <input
            className="input"
            type="search"
            value={query}
            maxLength={100}
            placeholder="Cerca nel workspace"
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
        <ul className="steps people" aria-label="Persone">
          {listed.map((person) => {
            const checked = chosen.some(({ id }) => id === person.id);
            return (
              <li key={person.id}>
                <label>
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
                  <Face person={person} workspace={id} />
                  <span>
                    {person.name}{" "}
                    {person.title && (
                      <span className="quiet">{person.title}</span>
                    )}
                  </span>
                </label>
              </li>
            );
          })}
        </ul>
        {people.error !== undefined ? (
          <Problem>Non riesco a cercare le persone.</Problem>
        ) : (
          people.data &&
          listed.length === 0 && (
            <p className="quiet">Nessuna persona trovata.</p>
          )
        )}
        <label className="check">
          <input
            type="checkbox"
            checked={channel}
            disabled={busy}
            onChange={(event) => setChannel(event.target.checked)}
          />
          <span>
            Canale privato
            <span className="quiet">Decidi tu chi entra e chi esce</span>
          </span>
        </label>
        {named && (
          <label className="field">
            {channel ? "Nome del canale" : "Nome del gruppo"}
            <input
              className="input"
              value={title}
              maxLength={100}
              required
              onChange={(event) => setTitle(event.target.value)}
            />
          </label>
        )}
        {fresh && <FreshSignIn confirmed={clear} />}
        <Problem>{problem}</Problem>
        <div className="actions">
          <button
            className="button primary"
            disabled={busy || !chosen.length || (named && !title.trim())}
          >
            {channel
              ? "Crea il canale"
              : named
                ? "Crea il gruppo"
                : "Apri la conversazione"}
          </button>
        </div>
      </form>
    </Sheet>
  );
}
