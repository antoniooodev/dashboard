import { useState } from "react";
import { msg, t } from "../../text";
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
        409: msg(
          "The people in the channel have changed, or there are already 20. Check and try again.",
        ),
      },
    );
    if (!saved) return;
    setRemoving("");
    setQuery("");
    setDone(
      present
        ? t("{name} is in the channel.", { name: person.name })
        : t("{name} is no longer in the channel.", { name: person.name }),
    );
  }
  return (
    <>
      <ul className="settings-list" aria-label={t("People in the channel")}>
        <li>
          <div>
            <strong>{t("You")}</strong>
            <span>{t("Decide who joins and who leaves")}</span>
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
                label={t("Remove {name} from the channel?", {
                  name: person.name,
                })}
                effect={t(
                  "{name} will no longer see the channel’s messages, not even the ones already read.",
                  { name: person.name },
                )}
                action={t("Remove from the channel")}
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
                {t("Remove")}
                <span className="visually-hidden"> {person.name}</span>
              </button>
            )}
          </li>
        ))}
      </ul>
      <label className="field">
        {t("Add a person")}
        <input
          className="input"
          type="search"
          value={query}
          maxLength={100}
          placeholder={t("Search the workspace")}
          onChange={(event) => setQuery(event.target.value)}
        />
      </label>
      <p className="quiet">
        {t("People who join can also read the messages already written.")}
      </p>
      {search && (
        <>
          {found.error !== undefined ? (
            <Problem>{t("Couldn’t search for people.")}</Problem>
          ) : (
            found.data &&
            others.length === 0 && (
              <p className="quiet">{t("No one else found.")}</p>
            )
          )}
          {others.length > 0 && (
            <ul className="settings-list" aria-label={t("People found")}>
              {others.map((person) => (
                <li key={person.id}>
                  <PersonRow {...{ person, workspace, open }} />
                  <button
                    type="button"
                    className="button"
                    disabled={busy}
                    onClick={() => void change(person, true)}
                  >
                    {t("Add")}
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
          reason={t(
            "To change the people in the channel, you need a recent sign-in with two-step verification. Confirm, then try again.",
          )}
          confirmed={clear}
        />
      )}
      <Problem>{problem}</Problem>
    </>
  );
}
