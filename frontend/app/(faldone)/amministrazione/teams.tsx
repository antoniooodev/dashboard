import { useId, useState } from "react";
import { request } from "../../model";
import { locale, msg, t } from "../../text";
import { TitleField } from "../form-parts";
import { Icon } from "../icons";
import { Face } from "../person";
import { AreaSection } from "../places";
import { FreshSignIn, Problem, Sheet, SheetStatus } from "../sheet";
import { useAction, useResource, useWorkspace } from "../workspace";
import { Outdated, useDraft } from "../draft";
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
    ? t("1 person")
    : count
      ? t("{count} people", { count })
      : t("No people");

/** Teams gather people. Departments only describe the organization. */
export function Teams() {
  const { id: workspace, open } = useWorkspace();
  const teams = useTeams();
  const departments = useDepartments();
  const failed = teams.data ? departments : teams;
  if (!teams.data || !departments.data)
    return (
      <AreaSection object="rings" title={t("Teams and departments")}>
        <SectionStatus error={failed.error} retry={failed.retry} />
      </AreaSection>
    );
  const people = new Map(teams.data.people.map(({ id, name }) => [id, name]));
  const names = new Map(departments.data.map(({ id, name }) => [id, name]));
  return (
    <AreaSection
      object="rings"
      title={t("Teams and departments")}
      summary={t(
        "A team brings people together. A department describes the organization and gives no permissions.",
      )}
      actions={
        <>
          <button
            type="button"
            className="button"
            data-opens="department:"
            onClick={() => open("department:")}
          >
            {t("New department")}
          </button>
          <button
            type="button"
            className="button primary"
            data-opens="team:"
            onClick={() => open("team:")}
          >
            <Icon name="plus" size={16} />
            {t("New team")}
          </button>
        </>
      }
    >
      <section aria-labelledby="teams-title">
        <div className="list-head">
          <h2 id="teams-title">{t("Team")}</h2>
        </div>
        {teams.data.teams.length ? (
          <ul className="team-cards">
            {teams.data.teams.map(({ id, name, members, department_id }) => (
              <li key={id}>
                <button
                  type="button"
                  data-opens={"team:" + id}
                  onClick={() => open("team:" + id)}
                >
                  <strong>{name}</strong>
                  <span>
                    {peopleCount(members.length)}
                    {department_id && `, ${names.get(department_id)}`}
                  </span>
                  <Faces
                    names={members.flatMap((id) => people.get(id) ?? [])}
                    workspace={workspace}
                  />
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="quiet">
            {t(
              "No teams. You can choose a team in projects and use it to filter people.",
            )}
          </p>
        )}
      </section>
      <section aria-labelledby="departments-title">
        <div className="list-head">
          <h2 id="departments-title">{t("Departments")}</h2>
        </div>
        {departments.data.length ? (
          <Branch departments={departments.data} parent={null} />
        ) : (
          <p className="quiet">
            {t("No departments. You can put one inside another.")}
          </p>
        )}
      </section>
    </AreaSection>
  );
}

const facesShown = 5;
function Faces({ names, workspace }: { names: string[]; workspace: string }) {
  const more = names.length - facesShown;
  return (
    <span className="team-faces" aria-hidden="true">
      {names.slice(0, facesShown).map((name, index) => (
        <Face key={index} person={{ name }} workspace={workspace} />
      ))}
      {more > 0 && <span className="face">+{more}</span>}
    </span>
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
    <ul className="branch">
      {children.map(({ id, name }) => (
        <li key={id}>
          <button
            type="button"
            data-opens={"department:" + id}
            onClick={() => open("department:" + id)}
          >
            {name}
          </button>
          <Branch departments={departments} parent={id} />
        </li>
      ))}
    </ul>
  );
}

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
    <Sheet place="center" title={t("Team")} kind={t("Team")} object="rings">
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
  const form = useId();
  const warning = useId();
  const active = new Set(people.map(({ id }) => id));
  // The service only accepts active members, so a save drops the others.
  const absent = draft.members.filter((member) => !active.has(member)).length;
  const duplicate = teams.some(
    ({ id, name }) => id !== draft.id && name === draft.name.trim(),
  );
  const shown = people.filter(({ name }) =>
    name
      .toLocaleLowerCase(locale())
      .includes(filter.trim().toLocaleLowerCase(locale())),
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
        400: msg(
          "Someone in the team no longer has active access. Check the people and try again.",
        ),
        404: msg("The chosen department no longer exists. Choose another one."),
        409: msg(
          "Another team already has this name, or someone has changed the team meanwhile.",
        ),
      },
    );
    if (!saved) return;
    if (!team) return created("team:" + draft.id);
    adopt(saved.value);
    setDone(true);
  }
  return (
    <Sheet
      place="center"
      title={team?.name ?? t("New team")}
      kind={t("Team")}
      object="rings"
      field={
        <TitleField
          form={form}
          label={t("Name")}
          placeholder={t("What is it called?")}
          maxLength={100}
          value={draft.name}
          problem={duplicate ? warning : undefined}
          change={(name) => change({ name })}
        />
      }
      foot={
        <button
          form={form}
          className="button primary"
          disabled={busy || !dirty || duplicate || !draft.name.trim()}
        >
          {team ? t("Save the changes") : t("Create the team")}
        </button>
      }
    >
      <form
        id={form}
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        {duplicate && (
          <p id={warning} className="problem">
            {t("Another team already has this name.")}
          </p>
        )}
        {(departments.length > 0 || draft.department_id) && (
          <label className="line-field">
            <span>{t("Department")}</span>
            <select
              className="filter"
              value={draft.department_id ?? ""}
              onChange={({ target }) =>
                change({ department_id: target.value || null })
              }
            >
              <option value="">{t("No department")}</option>
              {departments.map(({ id, name }) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
          </label>
        )}
        <fieldset className="plain">
          <legend>
            {t("People ({count})", { count: draft.members.length - absent })}
          </legend>
          {people.length > 8 && (
            <input
              type="search"
              className="input"
              aria-label={t("Search people")}
              placeholder={t("Search by name")}
              value={filter}
              onChange={({ target }) => setFilter(target.value)}
            />
          )}
          <ul className="steps people">
            {shown.map(({ id, name }) => {
              const chosen = draft.members.includes(id);
              // Managers cannot let themselves into an existing team.
              const barred =
                team !== undefined &&
                id === profile.account_id &&
                !base.members.includes(id);
              return (
                <li key={id}>
                  <label>
                    <Face person={{ name }} workspace={workspace} />
                    <span>
                      {name}
                      {barred && (
                        <span className="quiet">
                          {t("You can’t add yourself")}
                        </span>
                      )}
                    </span>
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
                  </label>
                </li>
              );
            })}
          </ul>
          {!shown.length && <p role="status">{t("No one with this name.")}</p>}
        </fieldset>
        {absent > 0 && (
          <p className="quiet">
            {absent === 1
              ? t(
                  "One person in the team no longer has access: saving removes them from the team.",
                )
              : t(
                  "{count} people in the team no longer have access: saving removes them from the team.",
                  { count: absent },
                )}
          </p>
        )}
        <Problem>{problem}</Problem>
        {outdated && <Outdated adopt={() => adopt()} />}
        {fresh && <FreshSignIn reason={t(freshReason)} confirmed={clear} />}
        {done && !dirty && <p role="status">{t("Saved.")}</p>}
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
    <Sheet
      place="center"
      title={t("Department")}
      kind={t("Department")}
      object="building"
    >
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
  const form = useId();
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
        404: msg("The parent department no longer exists. Choose another one."),
        409: msg(
          "Another department already has this name, or someone has changed the organization meanwhile.",
        ),
      },
    );
    if (!saved) return;
    if (!department) return created("department:" + draft.id);
    adopt(saved.value);
    setDone(true);
  }
  return (
    <Sheet
      place="center"
      title={department?.name ?? t("New department")}
      kind={t("Department")}
      object="building"
      field={
        <TitleField
          form={form}
          label={t("Name")}
          placeholder={t("What is it called?")}
          maxLength={100}
          value={draft.name}
          problem={duplicate ? warning : undefined}
          change={(name) => change({ name })}
        />
      }
      foot={
        <button
          form={form}
          className="button primary"
          disabled={busy || !dirty || duplicate || !draft.name.trim()}
        >
          {department ? t("Save the changes") : t("Create the department")}
        </button>
      }
    >
      <form
        id={form}
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        {duplicate && (
          <p id={warning} className="problem">
            {t("Another department already has this name.")}
          </p>
        )}
        <label className="line-field">
          <span>{t("Part of")}</span>
          <select
            className="filter"
            value={draft.parent_id ?? ""}
            onChange={({ target }) =>
              change({ parent_id: target.value || null })
            }
          >
            <option value="">{t("No parent department")}</option>
            {possibleParents(all, draft.id).map(({ id, name }) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <Problem>{problem}</Problem>
        {outdated && <Outdated adopt={() => adopt()} />}
        {fresh && <FreshSignIn reason={t(freshReason)} confirmed={clear} />}
        {done && !dirty && <p role="status">{t("Saved.")}</p>}
      </form>
    </Sheet>
  );
}
