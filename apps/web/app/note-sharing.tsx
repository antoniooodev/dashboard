import { useEffect, useState } from "react";
import { ApiError, request } from "./model";
import { FreshLogin } from "./project-team";
interface Option {
  id: string;
  name: string;
}
interface Audience {
  scope: string;
  revision: number;
  readers: string[];
  project_id: string | null;
  team_id: string | null;
}
interface Settings {
  access: Audience;
  people: Option[];
  projects: Option[];
  teams: Option[];
}
const labels = {
  private: "Privata",
  named: "Persone selezionate",
  team: "Team",
  project: "Progetto",
  workspace: "Intero workspace",
};
export function NoteSharing({
  path,
  expire,
}: {
  path: string;
  expire: () => void;
}) {
  const [settings, setSettings] = useState<Settings | null>(null),
    [draft, setDraft] = useState<Audience | null>(null),
    [error, setError] = useState(""),
    [status, setStatus] = useState(""),
    [busy, setBusy] = useState(false),
    [fresh, setFresh] = useState(false),
    [refresh, setRefresh] = useState(0);
  useEffect(() => {
    const abort = new AbortController();
    request<Settings>(path + "/sharing", { signal: abort.signal }).then(
      (s) => {
        if (!abort.signal.aborted) {
          setSettings(s);
          setDraft(s.access);
        }
      },
      (e) => {
        if (!abort.signal.aborted) {
          if (e instanceof ApiError && e.status === 401) expire();
          else setError("Condivisione non disponibile.");
        }
      },
    );
    return () => abort.abort();
  }, [path, expire, refresh]);
  async function save() {
    if (!draft) return;
    setBusy(true);
    setError("");
    setStatus("");
    try {
      const saved = await request<Audience>(path + "/sharing", {
        method: "PUT",
        body: JSON.stringify(draft),
      });
      setDraft(saved);
      setSettings((s) => s && { ...s, access: saved });
      setStatus("Permessi salvati.");
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) expire();
      else if (e instanceof ApiError && e.status === 428) setFresh(true);
      else {
        setError(
          e instanceof ApiError && e.status === 409
            ? "Permessi cambiati. Controlla la configurazione aggiornata."
            : "Impossibile salvare i permessi.",
        );
        setRefresh((v) => v + 1);
      }
    } finally {
      setBusy(false);
    }
  }
  return (
    <fieldset disabled={busy}>
      <legend>Condivisione in lettura</legend>
      {draft && settings && (
        <>
          <label>
            Visibilità pagina
            <select
              value={draft.scope}
              onChange={(e) => {
                setStatus("");
                setDraft({
                  ...draft,
                  scope: e.target.value,
                  readers: [],
                  project_id: null,
                  team_id: null,
                });
              }}
            >
              {Object.entries(labels).map(([value, label]) => (
                <option
                  value={value}
                  key={value}
                  disabled={
                    (value === "project" && !settings.projects.length) ||
                    (value === "team" && !settings.teams.length)
                  }
                >
                  {label}
                </option>
              ))}
            </select>
          </label>
          {draft.scope === "named" && (
            <label>
              Persone autorizzate
              <select
                multiple
                value={draft.readers}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    readers: Array.from(
                      e.target.selectedOptions,
                      (o) => o.value,
                    ),
                  })
                }
              >
                {settings.people.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          {(draft.scope === "project" || draft.scope === "team") && (
            <label>
              {draft.scope === "project"
                ? "Progetto autorizzato"
                : "Team autorizzato"}
              <select
                value={
                  (draft.scope === "project"
                    ? draft.project_id
                    : draft.team_id) ?? ""
                }
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    [draft.scope === "project" ? "project_id" : "team_id"]:
                      e.target.value,
                  })
                }
              >
                <option value="">Seleziona</option>
                {(draft.scope === "project"
                  ? settings.projects
                  : settings.teams
                ).map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          <button
            className="secondary"
            disabled={
              JSON.stringify(draft) === JSON.stringify(settings.access) ||
              (draft.scope === "named" && !draft.readers.length) ||
              (draft.scope === "project" && !draft.project_id) ||
              (draft.scope === "team" && !draft.team_id)
            }
            onClick={() => void save()}
          >
            Salva permessi
          </button>
        </>
      )}
      {fresh && <FreshLogin confirmed={() => setFresh(false)} />}
      {error && <p role="alert">{error}</p>}
      {status && <p role="status">{status}</p>}
    </fieldset>
  );
}
