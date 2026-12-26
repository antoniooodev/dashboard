import { useState } from "react";
import { request } from "../../model";
import { Face } from "../person";
import { FreshSignIn, Problem } from "../sheet";
import { useAction, useResource } from "../workspace";

interface Option {
  id: string;
  name: string;
}
interface Audience {
  scope: "private" | "named" | "project" | "team" | "workspace";
  revision: number;
  readers: string[];
  editors: string[];
  project_id: string | null;
  team_id: string | null;
}
interface Settings {
  access: Audience;
  people: Option[];
  projects: Option[];
  teams: Option[];
}
const scopes = {
  private: "Solo tu",
  named: "Persone scelte",
  project: "Un progetto",
  team: "Un team",
  workspace: "Tutto il workspace",
} as const;

export function NoteAudience({
  path,
  changed,
}: {
  path: string;
  changed: () => void;
}) {
  const [saves, setSaves] = useState(0);
  const { data, error, retry } = useResource<Settings>(
    path + "/sharing",
    saves,
  );
  const [draft, setDraft] = useState<Audience | null>(null);
  const [done, setDone] = useState(false);
  const { run, busy, problem, fresh, clear } = useAction(() => {
    setSaves((count) => count + 1);
    setDraft(null);
  });
  if (!data)
    return error === undefined ? (
      <p role="status">Carico…</p>
    ) : (
      <p className="problem" role="alert">
        Non riesco a caricare chi può leggere la nota.{" "}
        <button type="button" className="link" onClick={retry}>
          Riprova
        </button>
      </p>
    );
  const access = draft ?? data.access;
  const change = (next: Partial<Audience>) => {
    setDone(false);
    setDraft({ ...access, ...next });
  };
  const target = access.scope === "team" ? "team_id" : "project_id";
  const options = access.scope === "team" ? data.teams : data.projects;
  const incomplete =
    (access.scope === "named" && !access.readers.length) ||
    ((access.scope === "project" || access.scope === "team") &&
      !access[target]);
  const role = (id: string) =>
    access.editors.includes(id)
      ? "edit"
      : access.readers.includes(id)
        ? "read"
        : "";
  async function save() {
    const saved = await run(() =>
      request(path + "/sharing", {
        method: "PUT",
        body: JSON.stringify(access),
      }),
    );
    if (!saved) return;
    setDone(true);
    changed();
  }
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <div className="choices" role="group" aria-label="Chi può leggerla">
        {(Object.keys(scopes) as Audience["scope"][]).map((scope) => (
          <button
            key={scope}
            type="button"
            aria-pressed={access.scope === scope}
            disabled={
              (scope === "project" && !data.projects.length) ||
              (scope === "team" && !data.teams.length)
            }
            onClick={() =>
              change({
                scope,
                readers: [],
                editors: [],
                project_id: null,
                team_id: null,
              })
            }
          >
            {scopes[scope]}
          </button>
        ))}
      </div>
      {access.scope === "named" && (
        <ul className="settings-list readers">
          {data.people.map((person) => (
            <li key={person.id}>
              <Face person={person} workspace="" />
              <label htmlFor={"reader-" + person.id}>{person.name}</label>
              <select
                id={"reader-" + person.id}
                className="filter"
                value={role(person.id)}
                onChange={({ target: { value } }) =>
                  change({
                    readers: [
                      ...access.readers.filter((id) => id !== person.id),
                      ...(value ? [person.id] : []),
                    ],
                    editors: [
                      ...access.editors.filter((id) => id !== person.id),
                      ...(value === "edit" ? [person.id] : []),
                    ],
                  })
                }
              >
                <option value="">Non la vede</option>
                <option value="read">Può leggere</option>
                <option value="edit">Può scrivere</option>
              </select>
            </li>
          ))}
          {!data.people.length && (
            <li className="quiet">Nel workspace non c’è nessun altro.</li>
          )}
        </ul>
      )}
      {(access.scope === "project" || access.scope === "team") && (
        <label className="field">
          {access.scope === "team" ? "Team" : "Progetto"}
          <select
            className="input"
            value={access[target] ?? ""}
            onChange={(event) =>
              change({ [target]: event.target.value || null })
            }
          >
            <option value="">Scegli</option>
            {options.map((option) => (
              <option key={option.id} value={option.id}>
                {option.name}
              </option>
            ))}
          </select>
        </label>
      )}
      {access.scope !== "named" && access.scope !== "private" && (
        <p className="quiet">
          Potranno leggerla e commentarla. Per farci scrivere qualcuno, scegli
          le persone una per una.
        </p>
      )}
      <Problem>{problem}</Problem>
      {fresh && <FreshSignIn confirmed={clear} />}
      <div className="actions">
        <button
          className="button primary"
          disabled={busy || !draft || incomplete}
        >
          Salva
        </button>
      </div>
      {done && !draft && <p role="status">Salvato.</p>}
    </form>
  );
}
