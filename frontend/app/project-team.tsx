import { useEffect, useState } from "react";
import {
  ApiError,
  priorities,
  request,
  statusLabels,
  type Task,
} from "./model";
import { CircleDot, Flag, UserRound } from "./icons";
import { FreshLogin } from "./fresh-login";
import { ProjectGuestSettings } from "./project-guest-settings";
import { PropertyChip } from "./composer-ui";

export { FreshLogin } from "./fresh-login";

type Role = "lead" | "delegate" | "member" | "outside";
const labels = {
  lead: "Responsabile",
  delegate: "Manager",
  member: "Membro",
  outside: "Fuori dal team",
  removed: "Fuori dal team",
};
const unassignedFilter = "unassigned";
interface Person {
  id: string;
  name: string;
  role: Role;
  active: boolean;
  expires_at?: string | null;
}
interface Team {
  lead: boolean;
  version: number;
  people: Person[];
  tasks: (Pick<Task, "id" | "title" | "version" | "priority" | "status"> & {
    assignee_id: string | null;
  })[];
  changes: {
    revision: number;
    actor_id: string;
    member_id: string;
    role: keyof typeof labels;
  }[];
}
export function ProjectTeam({
  path,
  expire,
  changed,
  openDiscussion,
}: {
  path: string;
  expire: () => void;
  changed: () => void;
  openDiscussion: (task: { id: string; title: string }) => void;
}) {
  const [team, setTeam] = useState<Team | null>(null);
  const [generation, refresh] = useState(0);
  const [busy, setBusy] = useState(false),
    [fresh, setFresh] = useState(false);
  const [error, setError] = useState(""),
    [status, setStatus] = useState("");
  const [candidate, setCandidate] = useState("");
  const [managerDays, setManagerDays] = useState(7);
  const [assigneeFilter, setAssigneeFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [priorityFilter, setPriorityFilter] = useState("");
  useEffect(() => {
    const recheck = () => refresh((n) => n + 1);
    window.addEventListener("focus", recheck);
    return () => window.removeEventListener("focus", recheck);
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    request<Team>(path + "/team", { signal: controller.signal }).then(
      (data) => {
        if (!controller.signal.aborted) {
          setTeam(data);
          setAssigneeFilter((filter) =>
            filter === unassignedFilter ||
            data.people.some(
              (person) => person.id === filter && person.role !== "outside",
            )
              ? filter
              : "",
          );
          setBusy(false);
        }
      },
      (e) => {
        if (controller.signal.aborted) return;
        setTeam(null);
        setAssigneeFilter("");
        setBusy(false);
        if (e instanceof ApiError && e.status === 401) expire();
        else
          setError(
            "Impossibile aprire il team. Verifica i permessi e riprova.",
          );
      },
    );
    return () => controller.abort();
  }, [path, generation, expire]);
  async function save(route: string, body: object) {
    if (busy) return;
    setBusy(true);
    setError("");
    setStatus("");
    try {
      await request(path + "/" + route, {
        method: "PUT",
        body: JSON.stringify(body),
      });
      setCandidate("");
      setStatus("Modifica salvata.");
      changed();
      refresh((n) => n + 1);
    } catch (e) {
      setBusy(false);
      if (e instanceof ApiError && e.status === 401) expire();
      else if (e instanceof ApiError && e.status === 428) setFresh(true);
      else {
        setError(
          e instanceof ApiError && e.status === 409
            ? "I dati sono cambiati. Verifica la versione aggiornata."
            : "Modifica non consentita o risorsa non disponibile.",
        );
        setBusy(true);
        refresh((n) => n + 1);
        changed();
      }
    }
  }
  const roster = team?.people.filter((p) => p.role !== "outside") ?? [];
  const candidates =
    team?.people.filter((p) => p.role === "outside" && p.active) ?? [];
  const tasks = team?.tasks ?? [];
  const assignee = assigneeFilter === unassignedFilter ? null : assigneeFilter;
  const visibleTasks = tasks.filter(
    (task) =>
      (!assigneeFilter || task.assignee_id === assignee) &&
      (!statusFilter || task.status === statusFilter) &&
      (!priorityFilter || task.priority === priorityFilter),
  );
  return (
    <div className="project-team">
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {!team && error && (
        <button
          className="secondary"
          onClick={() => {
            setError("");
            refresh((n) => n + 1);
          }}
        >
          Riprova
        </button>
      )}
      {fresh && (
        <FreshLogin
          confirmed={() => {
            setFresh(false);
            setStatus("Accesso confermato. Puoi ripetere la modifica.");
          }}
        />
      )}
      <p role="status">
        {status || (!team && !error ? "Caricamento team…" : "")}
      </p>
      {team && (
        <>
          <h3>Membri del progetto</h3>
          <p>
            I Manager gestiscono il team e le assegnazioni. Rimuovendo un
            membro, le sue attività condivise tornano da assegnare.
          </p>
          {team.lead && (
            <label>
              Durata delle deleghe Manager
              <select
                value={managerDays}
                onChange={(event) => setManagerDays(Number(event.target.value))}
              >
                <option value={1}>24 ore</option>
                <option value={7}>7 giorni</option>
                <option value={30}>30 giorni</option>
              </select>
            </label>
          )}
          <ul>
            {roster.map((p) => (
              <li key={p.id}>
                <span>
                  {p.name}
                  {!p.active && " · Sospeso"}
                </span>
                {p.role === "lead" || (!team.lead && p.role === "delegate") ? (
                  <small>{labels[p.role]}</small>
                ) : (
                  <select
                    aria-label={"Ruolo di " + p.name}
                    value={p.role}
                    disabled={busy || fresh}
                    onChange={(e) =>
                      save("members/" + p.id, {
                        role: e.target.value,
                        version: team.version,
                        expires_at:
                          e.target.value === "delegate"
                            ? new Date(
                                Date.now() + managerDays * 86400000,
                              ).toISOString()
                            : null,
                      })
                    }
                  >
                    <option value="member">Membro</option>
                    {team.lead && (
                      <option value="delegate" disabled={!p.active}>
                        Manager
                      </option>
                    )}
                    <option value="removed">Rimuovi dal team</option>
                  </select>
                )}
                {p.role === "delegate" && p.expires_at && (
                  <>
                    <small>
                      Scadenza {new Date(p.expires_at).toLocaleString("it-IT")}
                    </small>
                    {team.lead && p.active && (
                      <button
                        type="button"
                        className="secondary"
                        disabled={busy || fresh}
                        onClick={() =>
                          void save("members/" + p.id, {
                            role: "delegate",
                            version: team.version,
                            expires_at: new Date(
                              Date.now() + managerDays * 86400000,
                            ).toISOString(),
                          })
                        }
                      >
                        Rinnova Manager
                      </button>
                    )}
                  </>
                )}
              </li>
            ))}
          </ul>
          {team.lead && <ProjectGuestSettings key={path} path={path} />}
          {candidates.length > 0 && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void save("members/" + candidate, {
                  role: "member",
                  version: team.version,
                });
              }}
            >
              <label>
                Membro del workspace
                <select
                  required
                  value={candidate}
                  onChange={(e) => setCandidate(e.target.value)}
                >
                  <option value="">Seleziona una persona</option>
                  {candidates.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </label>
              <button
                className="secondary"
                disabled={!candidate || busy || fresh}
              >
                Aggiungi al team
              </button>
            </form>
          )}
          <h3>Attività condivise</h3>
          {tasks.length > 0 && (
            <div
              className="task-filters filter-bar"
              role="group"
              aria-label="Filtri attività condivise"
            >
              <PropertyChip
                icon={<UserRound />}
                label="Filtra per assegnatario"
                placeholder="Tutti gli assegnatari"
              >
                <select
                  value={assigneeFilter}
                  onChange={(event) => setAssigneeFilter(event.target.value)}
                >
                  <option value="">Tutti</option>
                  <option value={unassignedFilter}>Da assegnare</option>
                  {roster.map((person) => (
                    <option key={person.id} value={person.id}>
                      {person.name}
                      {!person.active && " · Sospeso"}
                    </option>
                  ))}
                </select>
              </PropertyChip>
              <PropertyChip
                icon={<CircleDot />}
                label="Stato"
                placeholder="Tutti gli stati"
              >
                <select
                  value={statusFilter}
                  onChange={(event) => setStatusFilter(event.target.value)}
                >
                  <option value="">Tutti</option>
                  {Object.entries(statusLabels).map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
              </PropertyChip>
              <PropertyChip
                icon={<Flag />}
                label="Priorità"
                placeholder="Tutte le priorità"
              >
                <select
                  value={priorityFilter}
                  onChange={(event) => setPriorityFilter(event.target.value)}
                >
                  <option value="">Tutte</option>
                  {priorities.map((value) => (
                    <option key={value}>{value}</option>
                  ))}
                </select>
              </PropertyChip>
            </div>
          )}
          <p
            role="status"
            className={visibleTasks.length ? "visually-hidden" : undefined}
          >
            {visibleTasks.length > 0
              ? `${visibleTasks.length} ${visibleTasks.length === 1 ? "attività condivisa" : "attività condivise"}`
              : tasks.length > 0
                ? "Nessuna attività corrisponde ai filtri."
                : "Nessuna attività condivisa."}
          </p>
          {visibleTasks.length > 0 && (
            <ul>
              {visibleTasks.map((t) => (
                <li key={t.id}>
                  <button
                    className="text-btn"
                    type="button"
                    aria-label={"Commenti di " + t.title}
                    onClick={() => openDiscussion(t)}
                  >
                    {t.title}
                  </button>
                  <select
                    aria-label={"Assegnatario di " + t.title}
                    value={t.assignee_id ?? ""}
                    disabled={busy || fresh}
                    onChange={(e) =>
                      save("assignments/" + t.id, {
                        assignee_id: e.target.value,
                        version: t.version,
                      })
                    }
                  >
                    <option value="" disabled>
                      Da assegnare
                    </option>
                    {roster
                      .filter((p) => p.active || p.id === t.assignee_id)
                      .map((p) => (
                        <option key={p.id} disabled={!p.active} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                  </select>
                </li>
              ))}
            </ul>
          )}
          {team.changes.length > 0 && (
            <section className="team-changes">
              <h3>Ultime modifiche al team</h3>
              <ol>
                {team.changes.map((c) => (
                  <li key={c.revision}>
                    {team.people.find((p) => p.id === c.member_id)?.name ??
                      "Membro"}{" "}
                    · {labels[c.role]}
                  </li>
                ))}
              </ol>
            </section>
          )}
        </>
      )}
    </div>
  );
}
