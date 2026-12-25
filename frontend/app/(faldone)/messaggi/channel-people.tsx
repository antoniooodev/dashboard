import { useState } from "react";
import { Confirm } from "../amministrazione/parts";
import { PersonRow } from "../person";
import { FreshSignIn, Problem, SheetStatus } from "../sheet";
import { useAction, useWorkspace } from "../workspace";
import { chatRequest, useChat, type Person } from "./chat";

interface Roster {
  revision: number;
  /** Everyone but the reader, who created the channel. */
  items: Person[];
}

/** Lets the creator of a private channel decide who takes part. */
export function ChannelPeople({
  thread,
  people,
  revision,
  refresh,
}: {
  thread: string;
  /** The same people with their title and photo. */
  people: Person[];
  revision: number;
  refresh: () => void;
}) {
  const { id: workspace, open } = useWorkspace();
  const base = `workspaces/${workspace}`;
  const path = `${base}/threads/${thread}/channel-members`;
  const [changes, setChanges] = useState(0);
  const roster = useChat<Roster>(path, revision + changes);
  const [query, setQuery] = useState("");
  const search = query.trim();
  const found = useChat<{ items: Person[] }>(
    search ? `${base}/members?q=${encodeURIComponent(search)}` : null,
    0,
  );
  const [removing, setRemoving] = useState("");
  const [done, setDone] = useState("");
  const { run, busy, problem, fresh, clear } = useAction(() => {
    setChanges((count) => count + 1);
    refresh();
  });
  if (!roster.data)
    return <SheetStatus error={roster.error} retry={roster.retry} />;
  const { items, revision: expected } = roster.data;
  const others = (found.data?.items ?? []).filter(
    (person) => !items.some(({ id }) => id === person.id),
  );

  async function change(person: Person, present: boolean) {
    setDone("");
    const saved = await run(
      () =>
        chatRequest<Roster>(`${path}/${person.id}`, {
          method: "PUT",
          body: JSON.stringify({ present, revision: expected }),
        }),
      {
        409: "Le persone del canale sono cambiate, oppure sono già 20. Controlla e riprova.",
      },
    );
    if (!saved) return;
    setRemoving("");
    setQuery("");
    setDone(
      present
        ? `${person.name} fa parte del canale.`
        : `${person.name} non fa più parte del canale.`,
    );
  }
  return (
    <>
      <ul className="settings-list" aria-label="Persone del canale">
        <li>
          <div>
            <strong>Tu</strong>
            <span>Decidi chi entra e chi esce</span>
          </div>
        </li>
        {items.map((person) => (
          <li key={person.id}>
            <PersonRow
              person={people.find(({ id }) => id === person.id) ?? person}
              {...{ workspace, open }}
            />
            {removing === person.id ? (
              <Confirm
                label={`Togliere ${person.name} dal canale?`}
                effect={`${person.name} non vedrà più i messaggi del canale, nemmeno quelli già letti.`}
                action="Togli dal canale"
                busy={busy}
                confirm={() => void change(person, false)}
                cancel={() => {
                  clear();
                  setRemoving("");
                }}
              />
            ) : (
              <button
                type="button"
                className="button"
                disabled={busy}
                onClick={() => {
                  setDone("");
                  setRemoving(person.id);
                }}
              >
                Togli<span className="visually-hidden"> {person.name}</span>
              </button>
            )}
          </li>
        ))}
      </ul>
      <label className="field">
        Aggiungi una persona
        <input
          className="input"
          type="search"
          value={query}
          maxLength={100}
          placeholder="Cerca nel workspace"
          onChange={(event) => setQuery(event.target.value)}
        />
      </label>
      <p className="quiet">Chi entra legge anche i messaggi già scritti.</p>
      {search && (
        <>
          {found.error !== undefined ? (
            <Problem>Non riesco a cercare le persone.</Problem>
          ) : (
            found.data &&
            others.length === 0 && (
              <p className="quiet">Nessun’altra persona trovata.</p>
            )
          )}
          {others.length > 0 && (
            <ul className="settings-list" aria-label="Persone trovate">
              {others.map((person) => (
                <li key={person.id}>
                  <PersonRow {...{ person, workspace, open }} />
                  <button
                    type="button"
                    className="button"
                    disabled={busy}
                    onClick={() => void change(person, true)}
                  >
                    Aggiungi
                    <span className="visually-hidden"> {person.name}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      <div role="status">{done && <p>{done}</p>}</div>
      {fresh && (
        <FreshSignIn
          reason="Per cambiare le persone del canale serve un accesso recente con doppia verifica. Conferma, poi ripeti."
          confirmed={clear}
        />
      )}
      <Problem>{problem}</Problem>
    </>
  );
}
