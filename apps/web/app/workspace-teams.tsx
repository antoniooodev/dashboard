import { useEffect, useState } from "react";
import { Plus } from "lucide-react";
import { ApiError, request } from "./model";
import { FreshLogin } from "./project-team";
interface Team {
  id: string;
  name: string;
  revision: number;
  members: string[];
  department_id?: string | null;
}
interface Directory {
  canManage: boolean;
  teams: Team[];
  people: { id: string; name: string }[];
  departments?: { id: string; name: string }[];
}
export function WorkspaceTeams({
  workspace,
  name,
  expire,
  administration = false,
}: {
  workspace: string;
  name: string;
  expire: () => void;
  administration?: boolean;
}) {
  const base = "workspaces/" + workspace + "/teams";
  const directoryPath =
    base + (administration ? "?includeDepartments=true" : "");
  const [directory, setDirectory] = useState<Directory | null>(null),
    [draft, setDraft] = useState<Team | null>(null),
    [message, setMessage] = useState(""),
    [reload, setReload] = useState(0),
    [fresh, setFresh] = useState(false),
    [busy, setBusy] = useState(false);
  useEffect(() => {
    const abort = new AbortController();
    request<Directory>(directoryPath, { signal: abort.signal }).then(
      (d) => {
        if (abort.signal.aborted) return;
        setDirectory(d);
        if (!d.canManage) {
          setDraft(null);
          setFresh(false);
        }
      },
      (reason) => {
        if (abort.signal.aborted) return;
        setDirectory(null);
        setDraft(null);
        setFresh(false);
        if (reason instanceof ApiError && reason.status === 401) expire();
        else setMessage("Elenco team non disponibile.");
      },
    );
    return () => abort.abort();
  }, [directoryPath, expire, reload]);
  async function save() {
    if (!draft || busy) return;
    setBusy(true);
    try {
      await request(base + "/" + draft.id, {
        method: "PUT",
        body: JSON.stringify(draft),
      });
      setDraft(null);
      setReload((v) => v + 1);
      setMessage("Team salvato.");
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) expire();
      else if (e instanceof ApiError && e.status === 428) setFresh(true);
      else if (e instanceof ApiError && e.status === 404) {
        setDraft(null);
        setMessage(
          "Dipartimento non disponibile. Riapri il team per sceglierne uno.",
        );
        setReload((v) => v + 1);
      } else {
        setMessage(
          "Impossibile salvare il team. Controlla nome e membri e riapri il team per aggiornare i dati.",
        );
        setReload((v) => v + 1);
      }
    } finally {
      setBusy(false);
    }
  }
  if (!directory)
    return message || administration ? (
      <p role="status">{message || "Caricamento team…"}</p>
    ) : null;
  if (administration && !directory.canManage)
    return <p role="status">Gestione dei team non disponibile.</p>;
  if (!directory.canManage && !directory.teams.length) return null;
  const departments = directory.departments ?? [];
  const departmentNames = new Map(
    departments.map(({ id, name }) => [id, name]),
  );
  const content = (
    <>
      {directory.teams.length ? (
        <ul>
          {directory.teams.map((t) => (
            <li key={t.id}>
              {directory.canManage ? (
                <button
                  className="secondary"
                  disabled={busy}
                  onClick={() => {
                    setDraft(t);
                    setMessage("");
                  }}
                >
                  {t.name}
                </button>
              ) : (
                t.name
              )}
              {administration && t.department_id && (
                <small>{departmentNames.get(t.department_id)}</small>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="empty">Nessun team nel workspace.</p>
      )}
      {directory.canManage && (
        <button
          className="secondary"
          disabled={busy}
          onClick={() => {
            setMessage("");
            setDraft({
              id: crypto.randomUUID(),
              revision: 0,
              name: "",
              members: [],
              ...(administration && { department_id: null }),
            });
          }}
        >
          <Plus size={15} aria-hidden="true" />
          Nuovo team
        </button>
      )}
      {draft && (
        <fieldset disabled={busy}>
          <legend>Configurazione team</legend>
          <label>
            Nome team
            <input
              maxLength={100}
              value={draft.name}
              onChange={(e) => setDraft({ ...draft, name: e.target.value })}
            />
          </label>
          {administration && (
            <label>
              Dipartimento del team
              <select
                value={draft.department_id ?? ""}
                onChange={(e) =>
                  setDraft({ ...draft, department_id: e.target.value || null })
                }
              >
                <option value="">Nessun dipartimento</option>
                {departments.map(({ id, name }) => (
                  <option key={id} value={id}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label>
            Membri del team
            <select
              multiple
              value={draft.members}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  members: Array.from(e.target.selectedOptions, (o) => o.value),
                })
              }
            >
              {directory.people.map((p) => (
                <option value={p.id} key={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
          <button
            className="primary"
            disabled={!draft.name.trim()}
            onClick={() => void save()}
          >
            Salva team
          </button>
        </fieldset>
      )}
      {fresh && (
        <FreshLogin membership bindSession confirmed={() => setFresh(false)} />
      )}
      <p role="status">{message}</p>
    </>
  );
  return administration ? (
    <section className="member-directory" aria-label="Team del workspace">
      <h3>Team di {name}</h3>
      {content}
    </section>
  ) : (
    <section className="member-directory" aria-label={"Team di " + name}>
      <h3>Team di {name}</h3>
      {content}
    </section>
  );
}
