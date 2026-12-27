import { useState } from "react";
import { localEventDay, request, type TaskStatus } from "../../model";
import { msg, rich, t } from "../../text";
import { FreshSignIn, Problem, Sheet, SheetStatus } from "../sheet";
import { Face } from "../person";
import { fullDayLabel, timeLabel } from "../week";
import { useAction, useResource, useWorkspace } from "../workspace";
import { Guests } from "./guests";

type Role = "lead" | "delegate" | "member";
interface Member {
  id: string;
  name: string;
  active: boolean;
  role: Role | "outside";
  expires_at?: string | null;
}
interface SharedTask {
  id: string;
  title: string;
  version: number;
  assignee_id: string | null;
  status: TaskStatus;
}
interface Change {
  revision: number;
  actor_id: string;
  member_id: string;
  previous_role: Role | "removed";
  role: Role | "removed";
  occurred_at: string;
}
interface Team {
  /** The reader is the project lead. */
  lead: boolean;
  version: number;
  people: Member[];
  tasks: SharedTask[];
  changes: Change[];
}
type Save = (route: string, body: object, done: string) => Promise<boolean>;

const freshReason = msg(
  "To change the people, you need a recent sign-in with two-step verification. Confirm, then make the change again.",
);
const durations = [
  [1, msg("24 hours")],
  [7, msg("7 days")],
  [30, msg("30 days")],
] as const;

function happened(
  { previous_role: from, role }: Change,
  who: string,
  whom: string,
) {
  if (role === "removed") return t("{who} removed {whom}", { who, whom });
  if (role === "lead") return t("{whom} is the lead", { whom });
  if (role === "delegate")
    return from === "delegate"
      ? t("{who} renewed the assignment of {whom}", { who, whom })
      : t("{who} made {whom} a manager", { who, whom });
  return from === "delegate"
    ? t("{who} removed {whom} as a manager", { who, whom })
    : t("{who} added {whom}", { who, whom });
}

/** Who works on the project, for its lead and its managers. */
export function PeopleSheet({ id }: { id: string }) {
  const { id: workspace, projects, revision, refresh, zone } = useWorkspace();
  const path = `workspaces/${workspace}/projects/${id}`;
  const { data, error, retry } = useResource<Team>(path + "/team", revision);
  const { run, busy, problem, fresh, clear } = useAction(refresh);
  const [done, setDone] = useState("");
  const project = projects.get(id);
  const save: Save = async (route, body, message) => {
    setDone("");
    const saved = await run(() =>
      request(`${path}/${route}`, {
        method: "PUT",
        body: JSON.stringify(body),
      }),
    );
    if (saved) setDone(message);
    return Boolean(saved);
  };
  const names = new Map(data?.people.map((person) => [person.id, person.name]));
  const nameOf = (person: string) => names.get(person) ?? t("Someone::person");
  const roster = (data?.people ?? [])
    .filter(({ role }) => role !== "outside")
    .toSorted((a, b) => Number(b.role === "lead") - Number(a.role === "lead"));
  return (
    <Sheet
      place="center"
      title={t("People in the project")}
      kind={project?.name ?? t("Project")}
      project={project}
      object="projects"
    >
      {!data ? (
        <SheetStatus error={error} retry={retry} />
      ) : (
        <>
          <section>
            <div role="status">{done && <p>{done}</p>}</div>
            <Problem>{problem}</Problem>
            {fresh && <FreshSignIn reason={t(freshReason)} confirmed={clear} />}
            <ul className="roster">
              {roster.map((person) => (
                <MemberRow
                  key={person.id}
                  {...{ person, busy, save }}
                  lead={data.lead}
                  version={data.version}
                />
              ))}
            </ul>
            <AddMember
              people={data.people.filter(
                ({ role, active }) => role === "outside" && active,
              )}
              version={data.version}
              {...{ busy, save }}
            />
            <p className="quiet">
              {t(
                "Managers handle people, assignments and the plan of the project. Only the lead can appoint them.",
              )}
            </p>
          </section>
          <Assignments tasks={data.tasks} {...{ roster, busy, save }} />
          {data.lead && <Guests path={path + "/guests"} />}
          {data.changes.length > 0 && (
            <section>
              <h3>{t("Latest changes")}</h3>
              <ul className="trail">
                {data.changes.slice(0, 5).map((change) => (
                  <li key={change.revision}>
                    <strong>
                      {happened(
                        change,
                        nameOf(change.actor_id),
                        nameOf(change.member_id),
                      )}
                    </strong>
                    <span>
                      {fullDayLabel(localEventDay(change.occurred_at, zone))},{" "}
                      {timeLabel(change.occurred_at, zone)}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      )}
    </Sheet>
  );
}

function MemberRow({
  person,
  lead,
  version,
  busy,
  save,
}: {
  person: Member;
  lead: boolean;
  version: number;
  busy: boolean;
  save: Save;
}) {
  const { id: workspace, zone } = useWorkspace();
  const [asking, setAsking] = useState<"manager" | "remove" | null>(null);
  const { id, name, role, active, expires_at: until } = person;
  const manager = role === "delegate";
  // Only the lead can change a manager, and nobody can change the lead here.
  const fixed = role === "lead" || (manager && !lead);
  const hidden = <span className="visually-hidden"> {name}</span>;
  async function change(body: object, message: string) {
    if (await save("members/" + id, { ...body, version }, message))
      setAsking(null);
  }
  return (
    <li>
      <Face person={person} workspace={workspace} />
      <div>
        <strong>{name}</strong>
        <span className="quiet">
          {role === "lead"
            ? t("Lead")
            : manager
              ? until
                ? t("Manager until {day}, {time}", {
                    day: fullDayLabel(localEventDay(until, zone)),
                    time: timeLabel(until, zone),
                  })
                : t("Manager")
              : t("Takes part")}
          {!active && ", " + t("account suspended")}
        </span>
      </div>
      {!fixed && asking === null && (
        <div className="actions">
          {lead && active && (
            <button
              type="button"
              className="button"
              onClick={() => setAsking("manager")}
            >
              {manager ? t("Renew") : t("Make manager")}
              {hidden}
            </button>
          )}
          {manager && (
            <button
              type="button"
              className="button"
              disabled={busy}
              onClick={() =>
                void change(
                  { role: "member", expires_at: null },
                  t("{name} is no longer a manager.", { name }),
                )
              }
            >
              {t("Remove the role")}
              <span className="visually-hidden">
                {" "}
                {t("from {name}", { name })}
              </span>
            </button>
          )}
          <button
            type="button"
            className="button"
            onClick={() => setAsking("remove")}
          >
            {rich("Remove{hidden} from the project", { hidden })}
          </button>
        </div>
      )}
      {asking === "manager" && (
        <div
          className="confirm"
          role="group"
          aria-label={t("Duration of the role of {name}", { name })}
        >
          <p>{t("For how long?")}</p>
          <div className="choices">
            {durations.map(([days, label]) => (
              <button
                key={days}
                type="button"
                disabled={busy}
                onClick={() =>
                  void change(
                    {
                      role: "delegate",
                      expires_at: new Date(
                        Date.now() + days * 86_400_000,
                      ).toISOString(),
                    },
                    t("{name} is a manager for {label}.", {
                      name,
                      label: t(label),
                    }),
                  )
                }
              >
                {t(label)}
              </button>
            ))}
            <button
              type="button"
              className="button"
              onClick={() => setAsking(null)}
            >
              {t("Cancel")}
            </button>
          </div>
        </div>
      )}
      {asking === "remove" && (
        <div
          className="confirm"
          role="group"
          aria-label={t("Remove {name}?", { name })}
        >
          <p>
            {t(
              "They no longer see what is reserved for the project. The shared tasks they follow go back to being unassigned.",
            )}
          </p>
          <div className="actions">
            <button
              type="button"
              className="button"
              disabled={busy}
              onClick={() =>
                void change(
                  { role: "removed" },
                  t("{name} is no longer in the project.", { name }),
                )
              }
            >
              {t("Remove {name}", { name })}
            </button>
            <button
              type="button"
              className="button"
              onClick={() => setAsking(null)}
            >
              {t("Cancel")}
            </button>
          </div>
        </div>
      )}
    </li>
  );
}

function AddMember({
  people,
  version,
  busy,
  save,
}: {
  people: Member[];
  version: number;
  busy: boolean;
  save: Save;
}) {
  const [chosen, setChosen] = useState("");
  const person = people.find(({ id }) => id === chosen);
  if (!people.length)
    return (
      <p className="quiet">{t("Everyone in the workspace is already here.")}</p>
    );
  return (
    <form
      className="part with-button"
      onSubmit={(event) => {
        event.preventDefault();
        if (person)
          void save(
            "members/" + person.id,
            { role: "member", version },
            t("{name} is in the project.", { name: person.name }),
          );
      }}
    >
      <label className="field">
        {t("Add a person")}
        <select
          className="input"
          required
          value={person ? chosen : ""}
          onChange={({ target }) => setChosen(target.value)}
        >
          <option value="">{t("Choose")}</option>
          {people.map(({ id, name }) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </select>
      </label>
      <button className="button" disabled={busy || !person}>
        {t("Add")}
      </button>
    </form>
  );
}

/** Shared tasks, starting from those that nobody follows. */
function Assignments({
  tasks,
  roster,
  busy,
  save,
}: {
  tasks: SharedTask[];
  roster: Member[];
  busy: boolean;
  save: Save;
}) {
  const [all, setAll] = useState(false);
  const active = tasks.filter(
    ({ status }) => status !== "done" && status !== "cancelled",
  );
  const waiting = active.filter(({ assignee_id }) => !assignee_id);
  const followed = active.filter(({ assignee_id }) => assignee_id);
  if (!active.length) return null;
  return (
    <section>
      <h3>{t("Tasks to assign")}</h3>
      {!waiting.length && (
        <p className="quiet">
          {t("Every shared task has someone who follows it.")}
        </p>
      )}
      <ul className="roster">
        {(all ? [...waiting, ...followed] : waiting).map((task) => (
          <AssignmentRow
            // A new version starts again from the current person.
            key={task.id + task.version}
            {...{ task, roster, busy, save }}
          />
        ))}
      </ul>
      {followed.length > 0 && (
        <button type="button" className="button" onClick={() => setAll(!all)}>
          {all
            ? t("Hide the ones already assigned")
            : t("Show the ones already assigned ({count})", {
                count: followed.length,
              })}
        </button>
      )}
    </section>
  );
}

function AssignmentRow({
  task,
  roster,
  busy,
  save,
}: {
  task: SharedTask;
  roster: Member[];
  busy: boolean;
  save: Save;
}) {
  const { open } = useWorkspace();
  const [chosen, setChosen] = useState(task.assignee_id ?? "");
  const sheet = "task:" + task.id;
  return (
    <li>
      <button
        type="button"
        className="link"
        data-opens={sheet}
        onClick={() => open(sheet)}
      >
        {task.title}
      </button>
      <form
        className="with-button"
        onSubmit={(event) => {
          event.preventDefault();
          void save(
            "assignments/" + task.id,
            { assignee_id: chosen, version: task.version },
            t("“{title}” is now assigned to {name}.", {
              title: task.title,
              name: roster.find(({ id }) => id === chosen)?.name ?? "",
            }),
          );
        }}
      >
        <select
          className="input"
          required
          aria-label={t("Who follows {title}", { title: task.title })}
          value={chosen}
          onChange={({ target }) => setChosen(target.value)}
        >
          <option value="" disabled>
            {t("Choose who follows it")}
          </option>
          {roster
            .filter(({ id, active }) => active || id === task.assignee_id)
            .map(({ id, name, active }) => (
              <option key={id} value={id} disabled={!active}>
                {name}
              </option>
            ))}
        </select>
        <button
          className="button"
          disabled={busy || !chosen || chosen === task.assignee_id}
        >
          {t("Assign::task")}
          <span className="visually-hidden"> {task.title}</span>
        </button>
      </form>
    </li>
  );
}
