import { useEffect, useState } from "react";
import { ApiError, request } from "./model";

export function FreshLogin({
  confirmed,
  membership = false,
  bindSession = false,
  description,
  beforeRedirect,
}: {
  confirmed: () => void;
  membership?: boolean;
  bindSession?: boolean;
  description?: string;
  beforeRedirect?: () => void;
}) {
  const [error, setError] = useState("");
  async function confirm() {
    try {
      const { local } = await request<{ local: boolean }>("auth/mode");
      if (!local) {
        beforeRedirect?.();
        location.assign(
          "/api/v1/auth/login?fresh=1" +
            (membership ? "&membership=1" : "") +
            (bindSession ? "&bind=1" : ""),
        );
        return;
      }
      await request("auth/local/confirm", { method: "POST" });
      confirmed();
    } catch {
      setError("Conferma dell’accesso non riuscita.");
    }
  }
  return (
    <div>
      <p>
        {description ??
          (membership
            ? "Per proseguire, conferma l’accesso con autenticazione a più fattori."
            : "Per modificare i permessi o le assegnazioni serve un accesso recente.")}
      </p>
      <button className="secondary" type="button" onClick={confirm}>
        Conferma accesso
      </button>
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
type Role = "lead" | "delegate" | "member" | "outside";
const labels = {
  lead: "Responsabile",
  delegate: "Delegato",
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
}
interface Team {
  lead: boolean;
  version: number;
  people: Person[];
  tasks: {
    id: string;
    title: string;
    version: number;
    assignee_id: string | null;
  }[];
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
  const [assigneeFilter, setAssigneeFilter] = useState("");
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
  const visibleTasks = assigneeFilter
    ? tasks.filter(
        (task) =>
          task.assignee_id ===
          (assigneeFilter === unassignedFilter ? null : assigneeFilter),
      )
    : tasks;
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
            I delegati gestiscono il team e le assegnazioni. Rimuovendo un
            membro, le sue attività condivise tornano da assegnare.
          </p>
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
                      })
                    }
                  >
                    <option value="member">Membro</option>
                    {team.lead && (
                      <option value="delegate" disabled={!p.active}>
                        Delegato
                      </option>
                    )}
                    <option value="removed">Rimuovi dal team</option>
                  </select>
                )}
              </li>
            ))}
          </ul>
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
            <label className="project-team-assignee-filter">
              Filtra per assegnatario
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
            </label>
          )}
          <p
            role="status"
            className={visibleTasks.length ? "visually-hidden" : undefined}
          >
            {visibleTasks.length > 0
              ? `${visibleTasks.length} ${visibleTasks.length === 1 ? "attività condivisa" : "attività condivise"}`
              : tasks.length > 0
                ? "Nessuna attività corrisponde al filtro."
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
            <details>
              <summary>Ultime modifiche al team</summary>
              <ol>
                {team.changes.map((c) => (
                  <li key={c.revision}>
                    {team.people.find((p) => p.id === c.member_id)?.name ??
                      "Membro"}{" "}
                    · {labels[c.role]}
                  </li>
                ))}
              </ol>
            </details>
          )}
        </>
      )}
    </div>
  );
}
