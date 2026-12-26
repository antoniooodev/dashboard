import { useState } from "react";
import { request } from "../../model";
import { moveDestinations } from "../../note-tree";
import { msg, t } from "../../text";
import { Problem } from "../sheet";
import { useAction, useResource, useWorkspace } from "../workspace";
import type { Note } from "./model";

type Entry = Pick<Note, "id" | "parent_id" | "title" | "archived" | "owned">;

/** The note above this one, the notes inside it and where it can move. */
export function NotePlace({
  note,
  path,
  settle,
}: {
  note: Note;
  path: string;
  settle: () => Promise<void>;
}) {
  const { id: workspace, revision, refresh, open } = useWorkspace();
  const { data, error, retry } = useResource<Entry[]>(
    `workspaces/${workspace}/notes`,
    revision,
  );
  const [chosen, setChosen] = useState<string | null>(null);
  const { run, busy, problem } = useAction(refresh);
  if (!data)
    return error === undefined ? null : (
      <p className="problem" role="alert">
        {t("Couldn’t load the other notes.")}{" "}
        <button type="button" className="link" onClick={retry}>
          {t("Try again")}
        </button>
      </p>
    );
  const parent = data.find(({ id }) => id === note.parent_id);
  const inside = data.filter(
    ({ parent_id, archived }) => parent_id === note.id && !archived,
  );
  const destinations = note.owned ? moveDestinations(data, note.id) : [];
  const target = chosen ?? note.parent_id ?? "";
  async function move() {
    await settle();
    const moved = await run(
      async () => {
        const { version } = await request<Note>(path);
        await request(path + "/parent", {
          method: "PUT",
          body: JSON.stringify({ parent_id: target || null, version }),
        });
      },
      { 404: msg("That note is no longer available. Choose another one.") },
    );
    if (moved) setChosen(null);
  }
  const link = (entry: Entry) => (
    <button
      type="button"
      className="settings-open"
      data-opens={"note:" + entry.id}
      onClick={() => open("note:" + entry.id)}
    >
      <strong>{entry.title}</strong>
      <span>
        {entry.id === note.parent_id ? t("Contains this note") : t("Subpage")}
      </span>
    </button>
  );
  return (
    <>
      {(parent || inside.length > 0) && (
        <ul className="settings-list" aria-label={t("Nearby notes")}>
          {[...(parent ? [parent] : []), ...inside].map((entry) => (
            <li key={entry.id}>{link(entry)}</li>
          ))}
        </ul>
      )}
      {note.owned && (destinations.length > 0 || note.parent_id) && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void move();
          }}
        >
          <label className="field">
            {t("It sits inside")}
            <select
              className="input"
              value={target}
              disabled={busy}
              onChange={({ target }) => setChosen(target.value)}
            >
              <option value="">{t("No note")}</option>
              {note.parent_id &&
                !destinations.some(({ id }) => id === note.parent_id) && (
                  <option value={note.parent_id}>
                    {parent?.title ?? t("A note that isn’t available")}
                  </option>
                )}
              {destinations.map((entry) => (
                <option key={entry.id} value={entry.id}>
                  {entry.title}
                </option>
              ))}
            </select>
          </label>
          <Problem>{problem}</Problem>
          {target !== (note.parent_id ?? "") && (
            <div className="actions">
              <button className="button" disabled={busy}>
                {t("Move the note")}
              </button>
            </div>
          )}
        </form>
      )}
    </>
  );
}
