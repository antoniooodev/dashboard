import { useId, useState } from "react";
import { request } from "../../model";
import { FreshSignIn, Problem, Sheet, SheetStatus } from "../sheet";
import { useAction, useResource, useWorkspace } from "../workspace";
import { freshReason, SectionStatus } from "./parts";

interface Team {
  id: string;
  name: string;
  revision: number;
  members: string[];
  department_id: string | null;
}
export interface TeamDirectory {
  teams: Team[];
  /** Active members. */
  people: { id: string; name: string }[];
  departments: { id: string; name: string }[];
}
interface Department {
  id: string;
  name: string;
  parent_id: string | null;
  revision: number;
}

function useTeams() {
  const { id, revision } = useWorkspace();
  return useResource<TeamDirectory>(
    `workspaces/${id}/teams?includeDepartments=true`,
    revision,
  );
}
function useDepartments() {
  const { id, revision } = useWorkspace();
  return useResource<Department[]>(
    `workspaces/${id}/teams/departments`,
    revision,
  );
}
const peopleCount = (count: number) =>
  count === 1
    ? "1 persona"
    : `${count || "Nessuna"} person${count ? "e" : "a"}`;

/** Teams gather people. Departments only describe the organization. */
export function Teams() {
  const { open } = useWorkspace();
  const teams = useTeams();
  const departments = useDepartments();
  const failed = teams.data ? departments : teams;
  if (!teams.data || !departments.data)
    return (
      <>
        <h1>Team e reparti</h1>
        <SectionStatus error={failed.error} retry={failed.retry} />
      </>
    );
  const names = new Map(departments.data.map(({ id, name }) => [id, name]));
  return (
    <>
      <div className="library-head">
        <h1>Team e reparti</h1>
        <div className="actions">
          <button
            type="button"
            className="button primary"
            data-opens="team:"
            onClick={() => open("team:")}
          >
            Nuovo team
          </button>
          <button
            type="button"
            className="button"
            data-opens="department:"
            onClick={() => open("department:")}
          >
            Nuovo reparto
          </button>
        </div>
      </div>
      <section aria-labelledby="teams-title">
        <h2 id="teams-title">Team</h2>
        {teams.data.teams.length ? (
          <ul className="settings-list">
            {teams.data.teams.map(({ id, name, members, department_id }) => (
              <li key={id}>
                <button
                  type="button"
                  className="settings-open"
                  data-opens={"team:" + id}
                  onClick={() => open("team:" + id)}
                >
                  <strong>{name}</strong>
                  <span>
                    {peopleCount(members.length)}
                    {department_id && `, ${names.get(department_id)}`}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="quiet">
            Nessun team. Un team si può scegliere nei progetti e per filtrare le
            persone.
          </p>
        )}
      </section>
      <section aria-labelledby="departments-title">
        <h2 id="departments-title">Reparti</h2>
        {departments.data.length ? (
          <Branch departments={departments.data} parent={null} />
        ) : (
          <p className="quiet">
            Nessun reparto. I reparti descrivono l’organizzazione e non danno
            permessi.
          </p>
        )}
      </section>
    </>
  );
}

function Branch({
  departments,
  parent,
}: {
  departments: Department[];
  parent: string | null;
}) {
  const { open } = useWorkspace();
  const children = departments.filter(({ parent_id }) => parent_id === parent);
  if (!children.length) return null;
  return (
    <ul className="settings-list">
      {children.map(({ id, name }) => (
        <li key={id}>
          <button
            type="button"
            className="settings-open"
            data-opens={"department:" + id}
            onClick={() => open("department:" + id)}
          >
            <strong>{name}</strong>
          </button>
          <Branch departments={departments} parent={id} />
        </li>
      ))}
    </ul>
  );
}

/** Typed text is never replaced without asking when the server has news. */
function useDraft<T extends { revision: number }>(latest: T) {
  const [base, setBase] = useState(latest);
  const [draft, setDraft] = useState(latest);
  const dirty =
    JSON.stringify({ ...draft, revision: 0 }) !==
    JSON.stringify({ ...base, revision: 0 });
  const outdated = latest.revision > base.revision;
  function adopt(next: T = latest) {
    setBase(next);
    setDraft(next);
  }
  if (outdated && !dirty) adopt();
  return { draft, setDraft, base, dirty, outdated, adopt };
}

const Outdated = ({ adopt }: { adopt: () => void }) => (
  <p>
    <button type="button" className="link" onClick={adopt}>
      Carica la versione aggiornata e lascia le mie modifiche
    </button>
  </p>
);

export function TeamSheet({
  id,
  created,
}: {
  id: string;
  created: (sheet: string) => void;
}) {
  const { data, error, retry } = useTeams();
  const team = data?.teams.find((other) => other.id === id);
  if (data && (team || !id))
    return <TeamForm directory={data} team={team} created={created} />;
  return (
    <Sheet title="Team" kind="Team" color="none">
      <SheetStatus error={data ? 404 : error} retry={retry} />
    </Sheet>
  );
}

function TeamForm({
  directory: { teams, people, departments },
  team,
  created,
}: {
  directory: TeamDirectory;
  team: Team | undefined;
  created: (sheet: string) => void;
}) {
  const { id: workspace, profile, refresh } = useWorkspace();
  const [empty] = useState<Team>(() => ({
    id: crypto.randomUUID(),
    name: "",
    revision: 0,
    members: [],
    department_id: null,
  }));
  const { draft, setDraft, base, dirty, outdated, adopt } = useDraft(
    team ?? empty,
  );
  const { run, busy, problem, fresh, clear } = useAction(refresh);
  const [filter, setFilter] = useState("");
  const [done, setDone] = useState(false);
  const warning = useId();
  const active = new Set(people.map(({ id }) => id));
  // The service only accepts active members, so a save drops the others.
  const absent = draft.members.filter((member) => !active.has(member)).length;
  const duplicate = teams.some(
    ({ id, name }) => id !== draft.id && name === draft.name.trim(),
  );
  const shown = people.filter(({ name }) =>
    name
      .toLocaleLowerCase("it")
      .includes(filter.trim().toLocaleLowerCase("it")),
  );
  function change(next: Partial<Team>) {
    setDraft({ ...draft, ...next });
    setDone(false);
  }
  async function save() {
    const saved = await run(
      () =>
        request<Team>(`workspaces/${workspace}/teams/${draft.id}`, {
          method: "PUT",
          body: JSON.stringify({
            name: draft.name.trim(),
            members: draft.members.filter((member) => active.has(member)),
            department_id: draft.department_id,
            revision: base.revision,
          }),
        }),
      {
        400: "Qualcuno nel team non ha più un accesso attivo. Controlla le persone e riprova.",
        404: "Il reparto scelto non esiste più. Scegline un altro.",
        409: "Il nome è già di un altro team, oppure qualcuno ha cambiato il team nel frattempo.",
      },
    );
    if (!saved) return;
    if (!team) return created("team:" + draft.id);
    adopt(saved.value);
    setDone(true);
  }
  return (
    <Sheet title={team?.name ?? "Nuovo team"} kind="Team" color="none">
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <label className="field">
          Nome
          <input
            className="input"
            required
            maxLength={100}
            value={draft.name}
            aria-invalid={duplicate || undefined}
            aria-describedby={duplicate ? warning : undefined}
            onChange={({ target }) => change({ name: target.value })}
          />
        </label>
        {duplicate && (
          <p id={warning} className="problem">
            Un altro team si chiama già così.
          </p>
        )}
        {(departments.length > 0 || draft.department_id) && (
          <label className="field">
            Reparto
            <select
              className="input"
              value={draft.department_id ?? ""}
              onChange={({ target }) =>
                change({ department_id: target.value || null })
              }
            >
              <option value="">Nessun reparto</option>
              {departments.map(({ id, name }) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
          </label>
        )}
        <fieldset className="plain">
          <legend>Persone ({draft.members.length - absent})</legend>
          {people.length > 8 && (
            <input
              type="search"
              className="input"
              aria-label="Cerca tra le persone"
              placeholder="Cerca per nome"
              value={filter}
              onChange={({ target }) => setFilter(target.value)}
            />
          )}
          <ul className="picks">
            {shown.map(({ id, name }) => {
              const chosen = draft.members.includes(id);
              // Managers cannot let themselves into an existing team.
              const barred =
                team !== undefined &&
                id === profile.account_id &&
                !base.members.includes(id);
              return (
                <li key={id}>
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={chosen}
                      disabled={barred}
                      onChange={() =>
                        change({
                          members: chosen
                            ? draft.members.filter((other) => other !== id)
                            : [...draft.members, id].toSorted(),
                        })
                      }
                    />
                    <span>
                      {name}
                      {barred && (
                        <span className="quiet">
                          {" "}
                          (non puoi aggiungerti da te)
                        </span>
                      )}
                    </span>
                  </label>
                </li>
              );
            })}
          </ul>
          {!shown.length && (
            <p role="status">Nessuna persona con questo nome.</p>
          )}
        </fieldset>
        {absent > 0 && (
          <p className="quiet">
            {absent === 1
              ? "Una persona del team non ha più accesso: salvando esce dal team."
              : `${absent} persone del team non hanno più accesso: salvando escono dal team.`}
          </p>
        )}
        <Problem>{problem}</Problem>
        {outdated && <Outdated adopt={() => adopt()} />}
        {fresh && <FreshSignIn reason={freshReason} confirmed={clear} />}
        {done && !dirty && <p role="status">Salvato.</p>}
        <div className="actions">
          <button
            className="button primary"
            disabled={busy || !dirty || duplicate || !draft.name.trim()}
          >
            {team ? "Salva le modifiche" : "Crea il team"}
          </button>
        </div>
      </form>
    </Sheet>
  );
}

export function DepartmentSheet({
  id,
  created,
}: {
  id: string;
  created: (sheet: string) => void;
}) {
  const { data, error, retry } = useDepartments();
  const department = data?.find((other) => other.id === id);
  if (data && (department || !id))
    return (
      <DepartmentForm all={data} department={department} created={created} />
    );
  return (
    <Sheet title="Reparto" kind="Reparto" color="none">
      <SheetStatus error={data ? 404 : error} retry={retry} />
    </Sheet>
  );
}

/** A department cannot sit inside itself or inside its own branch. */
function possibleParents(all: Department[], id: string) {
  const branch = new Set([id]);
  for (const member of branch)
    for (const { id: child, parent_id } of all)
      if (parent_id === member) branch.add(child);
  return all.filter((other) => !branch.has(other.id));
}

function DepartmentForm({
  all,
  department,
  created,
}: {
  all: Department[];
  department: Department | undefined;
  created: (sheet: string) => void;
}) {
  const { id: workspace, refresh } = useWorkspace();
  const [empty] = useState<Department>(() => ({
    id: crypto.randomUUID(),
    name: "",
    parent_id: null,
    revision: 0,
  }));
  const { draft, setDraft, base, dirty, outdated, adopt } = useDraft(
    department ?? empty,
  );
  const { run, busy, problem, fresh, clear } = useAction(refresh);
  const [done, setDone] = useState(false);
  const warning = useId();
  const duplicate = all.some(
    ({ id, name }) => id !== draft.id && name === draft.name.trim(),
  );
  function change(next: Partial<Department>) {
    setDraft({ ...draft, ...next });
    setDone(false);
  }
  async function save() {
    const saved = await run(
      () =>
        request<Department>(
          `workspaces/${workspace}/teams/departments/${draft.id}`,
          {
            method: "PUT",
            body: JSON.stringify({
              name: draft.name.trim(),
              parent_id: draft.parent_id,
              revision: base.revision,
            }),
          },
        ),
      {
        404: "Il reparto superiore non esiste più. Scegline un altro.",
        409: "Il nome è già di un altro reparto, oppure qualcuno ha cambiato l’organizzazione nel frattempo.",
      },
    );
    if (!saved) return;
    if (!department) return created("department:" + draft.id);
    adopt(saved.value);
    setDone(true);
  }
  return (
    <Sheet
      title={department?.name ?? "Nuovo reparto"}
      kind="Reparto"
      color="none"
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <label className="field">
          Nome
          <input
            className="input"
            required
            maxLength={100}
            value={draft.name}
            aria-invalid={duplicate || undefined}
            aria-describedby={duplicate ? warning : undefined}
            onChange={({ target }) => change({ name: target.value })}
          />
        </label>
        {duplicate && (
          <p id={warning} className="problem">
            Un altro reparto si chiama già così.
          </p>
        )}
        <label className="field">
          Fa parte di
          <select
            className="input"
            value={draft.parent_id ?? ""}
            onChange={({ target }) =>
              change({ parent_id: target.value || null })
            }
          >
            <option value="">Nessun reparto superiore</option>
            {possibleParents(all, draft.id).map(({ id, name }) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <Problem>{problem}</Problem>
        {outdated && <Outdated adopt={() => adopt()} />}
        {fresh && <FreshSignIn reason={freshReason} confirmed={clear} />}
        {done && !dirty && <p role="status">Salvato.</p>}
        <div className="actions">
          <button
            className="button primary"
            disabled={busy || !dirty || duplicate || !draft.name.trim()}
          >
            {department ? "Salva le modifiche" : "Crea il reparto"}
          </button>
        </div>
      </form>
    </Sheet>
  );
}
