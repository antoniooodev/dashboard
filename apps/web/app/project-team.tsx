import { useEffect, useState } from "react";
import { ApiError, request } from "./model";

export function FreshLogin({ confirmed }: { confirmed: () => void }) {
  const [error, setError] = useState("");
  async function confirm() {
    try {
      const { local } = await request<{ local: boolean }>("auth/mode");
      if (!local) {
        location.assign("/api/v1/auth/login?fresh=1");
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
        Per modificare i permessi o le assegnazioni serve un accesso recente.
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
}: {
  path: string;
  expire: () => void;
  changed: () => void;
}) {
  const [team, setTeam] = useState<Team | null>(null);
  const [generation, refresh] = useState(0);
  const [busy, setBusy] = useState(false),
    [fresh, setFresh] = useState(false);
  const [error, setError] = useState(""),
    [status, setStatus] = useState("");
  const [candidate, setCandidate] = useState("");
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
          setBusy(false);
        }
      },
      (e) => {
        if (controller.signal.aborted) return;
        setTeam(null);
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
          {team.tasks.length ? (
            <ul>
              {team.tasks.map((t) => (
                <li key={t.id}>
                  <span>{t.title}</span>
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
          ) : (
            <p>Nessuna attività condivisa.</p>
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
