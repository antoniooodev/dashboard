import { useState } from "react";
import { localEventDay, request, type TaskStatus } from "../../model";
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

const freshReason =
  "Per cambiare le persone serve un accesso recente con doppia verifica. Conferma, poi ripeti la modifica.";
const durations = [
  [1, "24 ore"],
  [7, "7 giorni"],
  [30, "30 giorni"],
] as const;

function happened(
  { previous_role: from, role }: Change,
  who: string,
  whom: string,
) {
  if (role === "removed") return `${who} ha tolto ${whom}`;
  if (role === "lead") return `${whom} è responsabile`;
  if (role === "delegate")
    return from === "delegate"
      ? `${who} ha rinnovato l’incarico di ${whom}`
      : `${who} ha nominato manager ${whom}`;
  return from === "delegate"
    ? `${who} ha tolto l’incarico di manager a ${whom}`
    : `${who} ha aggiunto ${whom}`;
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
  const nameOf = (person: string) => names.get(person) ?? "Una persona";
  const roster = (data?.people ?? [])
    .filter(({ role }) => role !== "outside")
    .toSorted((a, b) => Number(b.role === "lead") - Number(a.role === "lead"));
  return (
    <Sheet
      title="Persone del progetto"
      kind={project?.name ?? "Progetto"}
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
            {fresh && <FreshSignIn reason={freshReason} confirmed={clear} />}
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
              I manager gestiscono persone, incarichi e piano del progetto. Solo
              chi è responsabile può nominarli.
            </p>
          </section>
          <Assignments tasks={data.tasks} {...{ roster, busy, save }} />
          {data.lead && <Guests path={path + "/guests"} />}
          {data.changes.length > 0 && (
            <section>
              <h3>Ultime modifiche</h3>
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
            ? "Responsabile"
            : manager
              ? "Manager" +
                (until
                  ? ` fino a ${fullDayLabel(localEventDay(until, zone))}, ${timeLabel(until, zone)}`
                  : "")
              : "Partecipa"}
          {!active && ", account sospeso"}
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
              {manager ? "Rinnova" : "Nomina manager"}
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
                  `${name} non è più manager.`,
                )
              }
            >
              Togli l’incarico
              <span className="visually-hidden"> a {name}</span>
            </button>
          )}
          <button
            type="button"
            className="button"
            onClick={() => setAsking("remove")}
          >
            Togli dal progetto
            {hidden}
          </button>
        </div>
      )}
      {asking === "manager" && (
        <div
          className="confirm"
          role="group"
          aria-label={"Durata dell’incarico di " + name}
        >
          <p>Per quanto tempo?</p>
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
                    `${name} è manager per ${label}.`,
                  )
                }
              >
                {label}
              </button>
            ))}
            <button
              type="button"
              className="button"
              onClick={() => setAsking(null)}
            >
              Annulla
            </button>
          </div>
        </div>
      )}
      {asking === "remove" && (
        <div className="confirm" role="group" aria-label={`Togliere ${name}?`}>
          <p>
            Non vedrà più ciò che è riservato al progetto. Le attività condivise
            che segue tornano da affidare.
          </p>
          <div className="actions">
            <button
              type="button"
              className="button"
              disabled={busy}
              onClick={() =>
                void change(
                  { role: "removed" },
                  `${name} non fa più parte del progetto.`,
                )
              }
            >
              Togli {name}
            </button>
            <button
              type="button"
              className="button"
              onClick={() => setAsking(null)}
            >
              Annulla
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
      <p className="quiet">Tutte le persone del workspace sono già qui.</p>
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
            `${person.name} fa parte del progetto.`,
          );
      }}
    >
      <label className="field">
        Aggiungi una persona
        <select
          className="input"
          required
          value={person ? chosen : ""}
          onChange={({ target }) => setChosen(target.value)}
        >
          <option value="">Scegli</option>
          {people.map(({ id, name }) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </select>
      </label>
      <button className="button" disabled={busy || !person}>
        Aggiungi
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
      <h3>Attività da affidare</h3>
      {!waiting.length && (
        <p className="quiet">Ogni attività condivisa ha chi la segue.</p>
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
            ? "Nascondi quelle già affidate"
            : `Mostra quelle già affidate (${followed.length})`}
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
            `Ora “${task.title}” è affidata a ${roster.find(({ id }) => id === chosen)?.name}.`,
          );
        }}
      >
        <select
          className="input"
          required
          aria-label={"Chi segue " + task.title}
          value={chosen}
          onChange={({ target }) => setChosen(target.value)}
        >
          <option value="" disabled>
            Scegli chi la segue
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
          Affida<span className="visually-hidden"> {task.title}</span>
        </button>
      </form>
    </li>
  );
}
