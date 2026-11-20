import { useEffect, useState } from "react";
import { ApiError, request } from "./model";
import { FreshLogin } from "./project-team";
interface Team {
  id: string;
  name: string;
  revision: number;
  members: string[];
}
interface Directory {
  canManage: boolean;
  teams: Team[];
  people: { id: string; name: string }[];
}
export function WorkspaceTeams({
  workspace,
  name,
}: {
  workspace: string;
  name: string;
}) {
  const base = "workspaces/" + workspace + "/teams";
  const [directory, setDirectory] = useState<Directory | null>(null),
    [draft, setDraft] = useState<Team | null>(null),
    [message, setMessage] = useState(""),
    [reload, setReload] = useState(0),
    [fresh, setFresh] = useState(false),
    [busy, setBusy] = useState(false);
  useEffect(() => {
    const abort = new AbortController();
    request<Directory>(base, { signal: abort.signal }).then(
      (d) => {
        if (!abort.signal.aborted) setDirectory(d);
      },
      () => {
        if (!abort.signal.aborted) setMessage("Elenco team non disponibile.");
      },
    );
    return () => abort.abort();
  }, [base, reload]);
  async function save() {
    if (!draft) return;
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
      if (e instanceof ApiError && e.status === 428) setFresh(true);
      else {
        setMessage(
          "Impossibile salvare il team. Controlla nome e membri e riapri il team per aggiornare i dati.",
        );
        setReload((v) => v + 1);
      }
    } finally {
      setBusy(false);
    }
  }
  if (!directory) return message ? <p role="status">{message}</p> : null;
  if (!directory.canManage && !directory.teams.length) return null;
  return (
    <details>
      <summary>Team di {name}</summary>
      <ul>
        {directory.teams.map((t) => (
          <li key={t.id}>
            {directory.canManage ? (
              <button
                className="secondary"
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
          </li>
        ))}
      </ul>
      {directory.canManage && (
        <button
          className="secondary"
          onClick={() => {
            setMessage("");
            setDraft({
              id: crypto.randomUUID(),
              revision: 0,
              name: "",
              members: [],
            });
          }}
        >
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
      {fresh && <FreshLogin confirmed={() => setFresh(false)} />}
      <p role="status">{message}</p>
    </details>
  );
}
