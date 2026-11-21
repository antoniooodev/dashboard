import { useEffect, useState } from "react";
import { ApiError, request } from "./model";
import { NoteAttachments } from "./note-attachments";
import { FreshLogin } from "./project-team";
import { StorageQuota } from "./storage-quota";

interface Folder {
  id: string;
  name: string;
  scope: string;
  project_id: string | null;
  access_mode: string;
  revision: number;
  owned: boolean;
  writable: boolean;
}
interface Directory {
  canViewUsage?: boolean;
  canManageQuota?: boolean;
  folders: Folder[];
  projects: { id: string; name: string }[];
}
const scopes: Record<string, string> = {
  personal: "Personale",
  workspace: "Workspace",
  project: "Progetto",
};
const categoryLabels = {
  notes: "Allegati note",
  tasks: "Allegati attività",
  library: "File in cartella",
};

function byteCount(value: string | bigint) {
  return BigInt(value).toLocaleString("it");
}

function StorageUsage({
  workspace,
  refresh,
}: {
  workspace: string;
  refresh: number;
}) {
  const [usage, setUsage] = useState<{
      used_bytes: string;
      quota_bytes: string;
      days: { day: string; used_bytes: string }[];
      categories?: {
        category: keyof typeof categoryLabels;
        used_bytes: string;
        active_bytes: string;
        reserved_bytes: string;
        trash_bytes: string;
      }[];
    } | null>(null),
    [error, setError] = useState(false);
  useEffect(() => {
    const abort = new AbortController();
    request<NonNullable<typeof usage>>(
      "workspaces/" + workspace + "/storage/usage",
      { signal: abort.signal },
    ).then(
      (v) => {
        if (!abort.signal.aborted) {
          setUsage(v);
          setError(false);
        }
      },
      () => {
        if (!abort.signal.aborted) {
          setUsage(null);
          setError(true);
        }
      },
    );
    return () => abort.abort();
  }, [workspace, refresh]);
  const used = BigInt(usage?.used_bytes ?? "0");
  const quota = BigInt(usage?.quota_bytes ?? "0");
  return (
    <section aria-label="Consumo del workspace">
      {error && <p role="alert">Consumo non disponibile.</p>}
      {usage && (
        <>
          <p role="status">
            {byteCount(used)} di {byteCount(quota)} byte utilizzati.{" "}
            {used >= quota
              ? "Quota raggiunta."
              : used * 5n >= quota * 4n
                ? "Soglia dell’80% raggiunta."
                : ""}
          </p>
          {usage.categories && (
            <table className="storage-usage-table">
              <caption>Consumo per categoria (byte)</caption>
              <thead>
                <tr>
                  <th scope="col">Categoria</th>
                  <th scope="col">Attivi</th>
                  <th scope="col">Riservati</th>
                  <th scope="col">Cestino</th>
                  <th scope="col">Totale</th>
                </tr>
              </thead>
              <tbody>
                {usage.categories.map((row) => (
                  <tr key={row.category}>
                    <th scope="row">{categoryLabels[row.category]}</th>
                    <td>{byteCount(row.active_bytes)}</td>
                    <td>{byteCount(row.reserved_bytes)}</td>
                    <td>{byteCount(row.trash_bytes)}</td>
                    <td>{byteCount(row.used_bytes)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {usage.days.length > 0 && (
            <table>
              <caption>
                Consumo nei giorni con variazioni · ultimi 30 giorni (UTC)
              </caption>
              <thead>
                <tr>
                  <th>Data</th>
                  <th>Byte utilizzati</th>
                </tr>
              </thead>
              <tbody>
                {usage.days.map((d) => (
                  <tr key={d.day}>
                    <td>{d.day}</td>
                    <td>{byteCount(d.used_bytes)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </>
      )}
    </section>
  );
}
export function StorageLibrary({
  workspace,
  expire,
  refresh,
  openUsage = false,
  quotaChanged,
}: {
  workspace: string;
  expire: () => void;
  refresh: number;
  openUsage?: boolean;
  quotaChanged: () => void;
}) {
  const path = "workspaces/" + workspace + "/storage/folders";
  const [directory, setDirectory] = useState<Directory>({
      folders: [],
      projects: [],
    }),
    [selected, setSelected] = useState(""),
    [draft, setDraft] = useState<Folder | null>(null),
    [message, setMessage] = useState(""),
    [busy, setBusy] = useState(false),
    [fresh, setFresh] = useState(false),
    [reload, setReload] = useState(0);
  const [showUsage, setShowUsage] = useState(openUsage),
    [usageRefresh, setUsageRefresh] = useState(0);
  const [showQuota, setShowQuota] = useState(false);
  const current = directory.folders.find((f) => f.id === selected);
  useEffect(() => {
    const abort = new AbortController();
    request<Directory>(path, { signal: abort.signal }).then(
      (d) => {
        if (!abort.signal.aborted) setDirectory(d);
      },
      (e) => {
        if (!abort.signal.aborted) {
          setDirectory({ folders: [], projects: [] });
          setMessage("Libreria non disponibile.");
          if (e instanceof ApiError && e.status === 401) expire();
        }
      },
    );
    return () => abort.abort();
  }, [path, expire, reload, refresh]);
  useEffect(() => {
    const update = () => setReload((v) => v + 1);
    window.addEventListener("focus", update);
    return () => window.removeEventListener("focus", update);
  }, []);
  async function save() {
    if (!draft) return;
    setBusy(true);
    setMessage("");
    try {
      await request(path + "/" + draft.id, {
        method: "PUT",
        body: JSON.stringify(draft),
      });
      setSelected(draft.id);
      setDraft(null);
      setReload((v) => v + 1);
      setMessage("Cartella salvata.");
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) expire();
      else if (e instanceof ApiError && e.status === 428) setFresh(true);
      else {
        setMessage(
          "Salvataggio non riuscito. Riapri la cartella per caricare la versione corrente.",
        );
        setReload((v) => v + 1);
      }
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="card note-pages" aria-label="Libreria file">
      <header className="card-header">
        <h2>Cartelle</h2>
        <button
          className="primary"
          onClick={() => {
            setMessage("");
            setDraft({
              id: crypto.randomUUID(),
              name: "",
              scope: "personal",
              access_mode: "read",
              revision: 0,
              project_id: null,
              owned: true,
              writable: true,
            });
          }}
        >
          Nuova cartella
        </button>
      </header>
      {(directory.canViewUsage || directory.canManageQuota) && (
        <div className="toolbar">
          {directory.canViewUsage && (
            <button
              className="secondary"
              aria-expanded={showUsage}
              onClick={() => setShowUsage(!showUsage)}
            >
              Consumo del workspace
            </button>
          )}
          {directory.canManageQuota && (
            <button
              className="secondary"
              aria-expanded={showQuota}
              onClick={() => setShowQuota(!showQuota)}
            >
              Gestisci quota
            </button>
          )}
        </div>
      )}
      {directory.canViewUsage && showUsage && (
        <StorageUsage
          workspace={workspace}
          refresh={refresh + reload + usageRefresh}
        />
      )}
      {directory.canManageQuota && showQuota && (
        <StorageQuota
          workspace={workspace}
          expire={expire}
          changed={quotaChanged}
        />
      )}
      {directory.folders.length === 0 && !draft && (
        <p>Nessuna cartella disponibile.</p>
      )}
      <ul>
        {directory.folders.map((f) => (
          <li key={f.id}>
            <button
              className="secondary"
              aria-pressed={selected === f.id}
              onClick={() => {
                setSelected(f.id);
                setDraft(null);
                setMessage("");
              }}
            >
              {f.name}
            </button>{" "}
            {scopes[f.scope]}
            {f.project_id &&
              " · " +
                (directory.projects.find((p) => p.id === f.project_id)?.name ??
                  "Progetto")}
          </li>
        ))}
      </ul>
      {draft ? (
        <form
          className="note-controls"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <fieldset disabled={busy}>
            <legend>
              {draft.revision ? "Impostazioni cartella" : "Nuova cartella"}
            </legend>
            <label>
              Nome cartella
              <input
                required
                maxLength={100}
                value={draft.name}
                onChange={(e) => setDraft({ ...draft, name: e.target.value })}
              />
            </label>
            <label>
              Visibilità cartella
              <select
                value={draft.scope}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    scope: e.target.value,
                    project_id: null,
                    access_mode: "read",
                  })
                }
              >
                {Object.entries(scopes).map(([value, name]) => (
                  <option
                    key={value}
                    value={value}
                    disabled={value === "project" && !directory.projects.length}
                  >
                    {name}
                  </option>
                ))}
              </select>
            </label>
            {draft.scope === "project" && (
              <label>
                Progetto della cartella
                <select
                  required
                  value={draft.project_id ?? ""}
                  onChange={(e) =>
                    setDraft({ ...draft, project_id: e.target.value })
                  }
                >
                  <option value="">Seleziona</option>
                  {directory.projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {draft.scope !== "personal" && (
              <p>
                Il permesso si applica anche ai file già presenti nella
                cartella.
              </p>
            )}
            {draft.scope !== "personal" && (
              <label>
                Permessi dei membri
                <select
                  value={draft.access_mode}
                  onChange={(e) =>
                    setDraft({ ...draft, access_mode: e.target.value })
                  }
                >
                  <option value="read">Lettura</option>
                  <option value="edit">Lettura e modifica</option>
                </select>
              </label>
            )}
            <button className="primary" disabled={!draft.name.trim()}>
              Salva cartella
            </button>
            <button
              type="button"
              className="secondary"
              onClick={() => setDraft(null)}
            >
              Annulla
            </button>
          </fieldset>
        </form>
      ) : (
        current && (
          <section>
            <h3>{current.name}</h3>
            {current.owned && (
              <button className="secondary" onClick={() => setDraft(current)}>
                Impostazioni cartella
              </button>
            )}
            <NoteAttachments
              key={current.id + ":" + current.revision}
              path={path + "/" + current.id}
              owned={current.writable}
              folder
              changed={() => setUsageRefresh((n) => n + 1)}
              refresh={reload + refresh}
            />
          </section>
        )
      )}
      {fresh && <FreshLogin confirmed={() => setFresh(false)} />}
      <p role="status">{message}</p>
    </section>
  );
}
