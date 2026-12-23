import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, request } from "./model";
import { NoteAttachments } from "./note-attachments";
import { FreshLogin } from "./project-team";
import { StorageQuota } from "./storage-quota";
import { storageCapacityNotice } from "./storage-capacity";
import { FilePurgeConfirmation } from "./file-purge-confirmation";
import {
  FolderPlus,
  FolderUp,
  Gauge,
  Layers3,
  Plus,
  SlidersHorizontal,
  Upload,
} from "./icons";
import { PropertyChip, SearchField } from "./composer-ui";
import { MenuButton, MenuItem, MenuNote } from "./menu";
import { useIsland } from "./island";

const uploadable = /\.(txt|md|png|pdf)$/i;
const uploadLimit = 2097152;

function base64(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1]);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

interface Folder {
  id: string;
  name: string;
  scope: string;
  project_id: string | null;
  access_mode: string;
  revision: number;
  classification: FolderClassification;
  owned: boolean;
  writable: boolean;
}
const folderClassifications = {
  internal: "Interno",
  confidential: "Riservato",
  restricted: "Ristretto",
};
type FolderClassification = keyof typeof folderClassifications;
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
  finance: "Giustificativi spese",
};

function byteCount(value: string | bigint) {
  return BigInt(value).toLocaleString("it");
}

type LibraryFile = {
  id: string;
  filename: string;
  folder_id: string;
  folder: string;
};
type TrashedLibraryFile = LibraryFile & {
  file_revision: number;
  size_bytes: number;
  trashed_at: string;
  can_purge: boolean;
};
type FileMatches = {
  files: (LibraryFile | TrashedLibraryFile)[];
  next: string | null;
};

function StorageFileMatches({
  path,
  folderBase,
  expire,
  restored,
  timezone,
}: {
  path: string;
  folderBase: string;
  expire: () => void;
  restored?: (viewChanged: boolean) => void;
  timezone?: string;
}) {
  const [page, setPage] = useState<FileMatches | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [changing, setChanging] = useState<string | null>(null);
  const [actionError, setActionError] = useState("");
  const [pendingPurge, setPendingPurge] = useState<TrashedLibraryFile | null>(
    null,
  );
  const [fresh, setFresh] = useState(false);
  const [status, setStatus] = useState("");
  const lookup = useRef<AbortController | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const purgeTrigger = useRef<HTMLButtonElement>(null);
  const Heading = restored ? "h2" : "h3";
  const clock = restored
    ? new Intl.DateTimeFormat("it-IT", {
        dateStyle: "short",
        timeStyle: "medium",
        timeZone: timezone,
      })
    : null;
  const load = useCallback(
    async (signal: AbortSignal, after?: string) => {
      setLoading(true);
      setError(false);
      try {
        const next = await request<FileMatches>(
          path + (after ? "&after=" + encodeURIComponent(after) : ""),
          { signal },
        );
        if (signal.aborted) return;
        setPage((previous) => ({
          ...next,
          files:
            after && previous ? [...previous.files, ...next.files] : next.files,
        }));
      } catch (reason) {
        if (signal.aborted) return;
        setPage(null);
        if (reason instanceof ApiError && reason.status === 401) expire();
        else setError(true);
      } finally {
        if (!signal.aborted) setLoading(false);
      }
    },
    [expire, path],
  );

  useEffect(() => {
    const abort = new AbortController();
    lookup.current = abort;
    const timer = window.setTimeout(() => void load(abort.signal), 150);
    return () => {
      window.clearTimeout(timer);
      abort.abort();
    };
  }, [load]);

  async function change(
    file: TrashedLibraryFile,
    action: "restore" | "purge",
    button?: HTMLButtonElement,
  ) {
    const signal = lookup.current?.signal;
    if (!signal || loading || changing) return;
    setChanging(file.id);
    setActionError("");
    setStatus("");
    setFresh(false);
    const purging = action === "purge";
    const filePath = folderBase + "/" + file.folder_id + "/files/" + file.id;
    const removeRow = () => {
      if (purging || document.activeElement === button)
        heading.current?.focus();
      setPage(
        (current) =>
          current && {
            ...current,
            files: current.files.filter(({ id }) => id !== file.id),
          },
      );
    };
    try {
      await request(
        filePath +
          (purging ? "/purge?revision=" + file.file_revision : "/restore"),
        { method: purging ? "DELETE" : "POST" },
      );
      restored?.(signal.aborted);
      if (!signal.aborted) {
        removeRow();
        setPendingPurge(null);
        setStatus(
          purging ? "File eliminato definitivamente." : "File ripristinato.",
        );
      }
    } catch (reason) {
      if (signal.aborted) return;
      if (reason instanceof ApiError && reason.status === 401) expire();
      else if (purging && reason instanceof ApiError && reason.status === 428) {
        setFresh(true);
      } else if (
        purging &&
        reason instanceof ApiError &&
        reason.status === 409
      ) {
        setPendingPurge(null);
        heading.current?.focus();
        setActionError(
          "Il file o le regole di conservazione sono cambiati. Verifica il cestino.",
        );
        await load(signal);
      } else if (reason instanceof ApiError && reason.status === 404) {
        if (purging || document.activeElement === button)
          heading.current?.focus();
        setPendingPurge(null);
        setPage(null);
        setActionError("Il file non è più disponibile nel cestino.");
        void load(signal);
      } else if (reason instanceof ApiError && reason.status === 403) {
        if (purging || document.activeElement === button)
          heading.current?.focus();
        setPendingPurge(null);
        setPage(null);
        setActionError("Il cestino non è più disponibile.");
      } else {
        setActionError(
          purging
            ? "Eliminazione non riuscita. Riprova."
            : "Ripristino non riuscito. Riprova.",
        );
      }
    } finally {
      if (!signal.aborted) setChanging(null);
    }
  }

  return (
    <section aria-label={restored ? "Risultati cestino" : "Risultati file"}>
      <Heading ref={heading} tabIndex={restored ? -1 : undefined}>
        {restored ? "File nel cestino" : "File corrispondenti"}
      </Heading>
      {error && (
        <p role="alert">
          {restored
            ? "Cestino non disponibile."
            : "Ricerca file non disponibile."}{" "}
          <button
            onClick={() => lookup.current && void load(lookup.current.signal)}
          >
            Riprova
          </button>
        </p>
      )}
      {loading && (
        <p role="status">
          {restored ? "Caricamento cestino…" : "Ricerca file in corso…"}
        </p>
      )}
      {actionError && <p role="alert">{actionError}</p>}
      {status && <p role="status">{status}</p>}
      {pendingPurge && (
        <FilePurgeConfirmation
          filename={pendingPurge.filename}
          busy={Boolean(changing)}
          cancel={() => {
            setPendingPurge(null);
            setFresh(false);
            setActionError("");
            purgeTrigger.current?.focus();
          }}
          purge={() => void change(pendingPurge, "purge")}
        />
      )}
      {fresh && (
        <FreshLogin
          newTab
          confirmed={() => setFresh(false)}
          description="Conferma l’accesso in un’altra scheda, quindi torna al cestino e conferma l’eliminazione."
        />
      )}
      {page &&
        (page.files.length ? (
          <ul>
            {page.files.map((file) => (
              <li key={file.id}>
                {restored && "trashed_at" in file ? (
                  <>
                    <span className="row-body">
                      <strong title={file.filename}>{file.filename}</strong>
                      <span id={"trash-details-" + file.id}>
                        <small title={file.folder}>{file.folder}</small>
                        {clock && (
                          <>
                            <small>
                              Versione {file.file_revision} ·{" "}
                              {file.size_bytes.toLocaleString("it-IT")} byte
                            </small>
                            <small>
                              Nel cestino dal{" "}
                              <time dateTime={file.trashed_at}>
                                {clock.format(new Date(file.trashed_at))}
                              </time>
                            </small>
                          </>
                        )}
                      </span>
                    </span>
                    <div className="file-trash-actions">
                      <button
                        className="secondary"
                        aria-label={"Ripristina " + file.filename}
                        aria-describedby={"trash-details-" + file.id}
                        aria-disabled={
                          loading || Boolean(changing || pendingPurge)
                        }
                        onClick={(event) =>
                          !pendingPurge &&
                          void change(file, "restore", event.currentTarget)
                        }
                      >
                        {changing === file.id && !pendingPurge
                          ? "Ripristino…"
                          : "Ripristina"}
                      </button>
                      {file.can_purge && (
                        <button
                          className="secondary"
                          type="button"
                          aria-label={
                            "Elimina definitivamente " + file.filename
                          }
                          aria-describedby={"trash-details-" + file.id}
                          aria-disabled={
                            loading || Boolean(changing || pendingPurge)
                          }
                          onClick={(event) => {
                            if (loading || changing || pendingPurge) return;
                            purgeTrigger.current = event.currentTarget;
                            setActionError("");
                            setStatus("");
                            setPendingPurge(file);
                          }}
                        >
                          Elimina
                        </button>
                      )}
                    </div>
                  </>
                ) : (
                  <>
                    <a
                      href={
                        "/api/v1/" +
                        folderBase +
                        "/" +
                        file.folder_id +
                        "/files/" +
                        file.id
                      }
                      download={file.filename}
                    >
                      {file.filename}
                    </a>{" "}
                    <small>{file.folder}</small>
                  </>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <p role="status">
            {restored
              ? "Nessun file da ripristinare."
              : "Nessun file corrispondente."}
          </p>
        ))}
      {page?.next && (
        <button
          className="secondary"
          disabled={loading || Boolean(changing || pendingPurge)}
          onClick={() => {
            if (lookup.current && page.next)
              void load(lookup.current.signal, page.next);
          }}
        >
          Mostra altri file
        </button>
      )}
    </section>
  );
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
            {storageCapacityNotice(used, quota)}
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
  timezone = "UTC",
  openUsage = false,
  quotaChanged,
}: {
  workspace: string;
  expire: () => void;
  refresh: number;
  timezone?: string;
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
  const [folderScope, setFolderScope] = useState("");
  const [query, setQuery] = useState("");
  const [showTrash, setShowTrash] = useState(false);
  const [trashScope, setTrashScope] = useState("");
  const [trashQuery, setTrashQuery] = useState("");
  const [trashRefresh, setTrashRefresh] = useState(0);
  const term = query.trim().toLocaleLowerCase("it");
  const visibleFolders = directory.folders.filter(
    (folder) =>
      (!folderScope || folder.scope === folderScope) &&
      folder.name.toLocaleLowerCase("it").includes(term),
  );
  const current = term
    ? undefined
    : visibleFolders.find((f) => f.id === selected);
  const scope = showTrash ? trashScope : folderScope;
  const dropTarget =
    !showTrash && !draft && current?.writable ? current.name : "";
  const island = useIsland();
  const folderInput = useRef<HTMLInputElement>(null);
  const dragDepth = useRef(0);
  const [over, setOver] = useState(false);
  const searchQuery = new URLSearchParams({
    q: (showTrash ? trashQuery : query).trim(),
  });
  if (scope) searchQuery.set("scope", scope);
  const searchPath =
    "workspaces/" +
    workspace +
    "/storage/" +
    (showTrash ? "trash?" : "search?") +
    searchQuery;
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
  /**
   * "Carica una cartella": a new personal folder named after the chosen
   * directory, holding its supported files. Subfolders are flattened.
   */
  async function uploadFolder(list: File[]) {
    if (!list.length) return;
    const name = (list[0].webkitRelativePath.split("/")[0] || "Cartella")
      .trim()
      .slice(0, 100);
    const id = crypto.randomUUID();
    setBusy(true);
    setMessage("");
    try {
      await request(path + "/" + id, {
        method: "PUT",
        body: JSON.stringify({
          id,
          name,
          scope: "personal",
          access_mode: "read",
          revision: 0,
          project_id: null,
          owned: true,
          writable: true,
        }),
      });
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) expire();
      else setMessage("Impossibile creare la cartella " + name + ".");
      setBusy(false);
      return;
    }
    let saved = 0;
    for (const file of list) {
      const activity = island?.start(file.name, "Caricamento in " + name + "…");
      if (
        !uploadable.test(file.name) ||
        !file.size ||
        file.size > uploadLimit
      ) {
        if (activity)
          island?.update(activity, {
            state: "error",
            detail: "Solo TXT, MD, PNG o PDF fino a 2 MiB",
          });
        continue;
      }
      try {
        await request(path + "/" + id + "/files/" + crypto.randomUUID(), {
          method: "PUT",
          body: JSON.stringify({
            filename: file.name,
            data: await base64(file),
          }),
        });
        saved += 1;
        if (activity)
          island?.update(activity, {
            state: "done",
            detail: "Verificato e salvato in " + name,
          });
      } catch {
        if (activity)
          island?.update(activity, {
            state: "error",
            detail: "Caricamento non riuscito",
          });
      }
    }
    setBusy(false);
    setSelected(id);
    setReload((v) => v + 1);
    setUsageRefresh((n) => n + 1);
    setMessage(
      "Cartella " +
        name +
        " creata con " +
        saved +
        " di " +
        list.length +
        " file.",
    );
  }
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
      if (folderScope && draft.scope !== folderScope) setFolderScope("");
      setQuery("");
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
    <section
      className="card note-pages library"
      aria-label="Libreria file"
      onDragEnter={(event) => {
        if (!dropTarget || !event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        dragDepth.current += 1;
        setOver(true);
      }}
      onDragOver={(event) => {
        if (!dropTarget || !event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
      }}
      onDragLeave={() => {
        dragDepth.current = Math.max(0, dragDepth.current - 1);
        if (!dragDepth.current) setOver(false);
      }}
      onDrop={(event) => {
        dragDepth.current = 0;
        setOver(false);
        // The open folder's own drop zone handles drops on itself.
        if (!dropTarget || (event.target as Element).closest(".file-drop"))
          return;
        event.preventDefault();
        const input = document.querySelector<HTMLInputElement>(
          ".library-folder .file-drop input[type=file]",
        );
        if (!input) return;
        input.files = event.dataTransfer.files;
        input.dispatchEvent(new Event("change", { bubbles: true }));
      }}
    >
      <input
        ref={folderInput}
        type="file"
        multiple
        className="visually-hidden"
        tabIndex={-1}
        aria-label="Cartella da caricare"
        {...{ webkitdirectory: "" }}
        onChange={(event) => {
          const files = Array.from(event.target.files ?? []);
          event.target.value = "";
          void uploadFolder(files);
        }}
      />
      {over && dropTarget && (
        <div className="library-drop" aria-hidden="true">
          <strong>Rilascia per caricare in {dropTarget}</strong>
          <span>TXT, MD, PNG o PDF fino a 2 MiB ciascuno</span>
        </div>
      )}
      <div className="tabs" role="group" aria-label="Vista libreria">
        <button
          type="button"
          aria-pressed={!showTrash}
          onClick={() => setShowTrash(false)}
        >
          Cartelle
        </button>
        <button
          type="button"
          aria-pressed={showTrash}
          onClick={() => setShowTrash(true)}
        >
          Cestino
        </button>
      </div>
      {!showTrash && (
        <header className="card-header">
          <h2>Cartelle</h2>
          <MenuButton
            label="Aggiungi"
            className="primary"
            placement="bottom-end"
            content={
              <>
                <MenuItem
                  icon={<Upload size={16} />}
                  disabled={!current?.writable || Boolean(draft)}
                  hint={
                    current?.writable && !draft
                      ? "In " +
                        current.name +
                        " · TXT, MD, PNG o PDF fino a 2 MiB"
                      : "Apri prima una cartella in cui puoi scrivere"
                  }
                  onSelect={() =>
                    document
                      .querySelector<HTMLInputElement>(
                        ".library-folder .file-drop input[type=file]",
                      )
                      ?.click()
                  }
                >
                  Carica file
                </MenuItem>
                <MenuItem
                  icon={<FolderUp size={16} />}
                  hint="Crea una cartella personale con i suoi file"
                  onSelect={() => folderInput.current?.click()}
                >
                  Carica una cartella
                </MenuItem>
                <MenuItem
                  icon={<FolderPlus size={16} />}
                  hint="Personale, di progetto o del workspace"
                  onSelect={() => {
                    setMessage("");
                    setDraft({
                      id: crypto.randomUUID(),
                      name: "",
                      scope: "personal",
                      access_mode: "read",
                      revision: 0,
                      classification: "internal",
                      project_id: null,
                      owned: true,
                      writable: true,
                    });
                  }}
                >
                  Nuova cartella
                </MenuItem>
                <MenuNote>
                  Puoi anche trascinare i file nella cartella aperta.
                </MenuNote>
              </>
            }
          >
            <Plus size={16} aria-hidden="true" />
            Aggiungi
          </MenuButton>
        </header>
      )}
      {(directory.canViewUsage || directory.canManageQuota) && (
        <div className="quiet-tools">
          {directory.canViewUsage && (
            <button
              type="button"
              aria-expanded={showUsage}
              onClick={() => setShowUsage(!showUsage)}
            >
              <Gauge size={15} aria-hidden="true" />
              Consumo del workspace
            </button>
          )}
          {directory.canManageQuota && (
            <button
              type="button"
              aria-expanded={showQuota}
              onClick={() => setShowQuota(!showQuota)}
            >
              <SlidersHorizontal size={15} aria-hidden="true" />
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
      <div className="note-controls filter-bar">
        <SearchField
          label={showTrash ? "Cerca nel cestino" : "Cerca nella libreria"}
          placeholder={
            showTrash ? "Cerca nel cestino" : "Cerca cartelle e file"
          }
          maxLength={160}
          value={showTrash ? trashQuery : query}
          onChange={(event) =>
            (showTrash ? setTrashQuery : setQuery)(event.target.value)
          }
        />
        <PropertyChip
          icon={<Layers3 />}
          label="Ambito cartelle e file"
          placeholder="Tutti gli ambiti"
        >
          <select
            value={scope}
            onChange={(event) =>
              (showTrash ? setTrashScope : setFolderScope)(event.target.value)
            }
          >
            <option value="">Tutti</option>
            {Object.entries(scopes).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </PropertyChip>
      </div>
      {showTrash ? (
        <StorageFileMatches
          key={searchPath + ":" + (refresh + reload + trashRefresh)}
          path={searchPath}
          folderBase={path}
          expire={expire}
          timezone={timezone}
          restored={(viewChanged) => {
            setUsageRefresh((n) => n + 1);
            if (viewChanged) setTrashRefresh((n) => n + 1);
          }}
        />
      ) : (
        <>
          <div className="library-split">
            <div className="library-folders">
              {!visibleFolders.length && !draft && (
                <p className="empty">
                  {term || folderScope
                    ? "Nessuna cartella corrispondente."
                    : "Nessuna cartella disponibile."}
                </p>
              )}
              <ul>
                {visibleFolders.map((f) => (
                  <li key={f.id}>
                    <button
                      className="secondary"
                      aria-pressed={selected === f.id}
                      onClick={() => {
                        setSelected(f.id);
                        setDraft(null);
                        setMessage("");
                        setQuery("");
                      }}
                    >
                      {f.name}
                    </button>{" "}
                    {scopes[f.scope]}
                    {f.project_id &&
                      " · " +
                        (directory.projects.find((p) => p.id === f.project_id)
                          ?.name ?? "Progetto")}
                  </li>
                ))}
              </ul>
            </div>
            <div className="library-detail">
              {term && (
                <StorageFileMatches
                  key={searchPath + ":" + (refresh + reload + usageRefresh)}
                  path={searchPath}
                  folderBase={path}
                  expire={expire}
                />
              )}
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
                      {draft.revision
                        ? "Impostazioni cartella"
                        : "Nuova cartella"}
                    </legend>
                    <label>
                      Nome cartella
                      <input
                        required
                        maxLength={100}
                        value={draft.name}
                        onChange={(e) =>
                          setDraft({ ...draft, name: e.target.value })
                        }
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
                            disabled={
                              value === "project" && !directory.projects.length
                            }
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
                    <label>
                      Classificazione della cartella
                      <select
                        value={draft.classification}
                        onChange={(event) =>
                          setDraft({
                            ...draft,
                            classification: event.target
                              .value as FolderClassification,
                          })
                        }
                        aria-describedby="folder-classification-hint"
                      >
                        {Object.entries(folderClassifications).map(
                          ([value, name]) => (
                            <option key={value} value={value}>
                              {name}
                            </option>
                          ),
                        )}
                      </select>
                    </label>
                    <p id="folder-classification-hint">
                      {draft.classification === "restricted"
                        ? "Disattiva i link esterni e la ricerca nel contenuto di tutti i file della cartella."
                        : draft.classification === "confidential"
                          ? "Disattiva i link esterni per tutti i file della cartella."
                          : "I link esterni richiedono l’abilitazione del workspace."}
                    </p>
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
                  <section className="library-folder">
                    <h3>{current.name}</h3>
                    <p>
                      Classificazione{" "}
                      {folderClassifications[current.classification]}
                    </p>
                    {current.owned && (
                      <button
                        className="secondary"
                        onClick={() => setDraft(current)}
                      >
                        Impostazioni cartella
                      </button>
                    )}
                    <NoteAttachments
                      key={current.id + ":" + current.revision}
                      path={path + "/" + current.id}
                      owned={current.writable}
                      expire={expire}
                      folder
                      indexAllowed={current.classification !== "restricted"}
                      changed={() => setUsageRefresh((n) => n + 1)}
                      refresh={reload + refresh}
                    />
                  </section>
                )
              )}
            </div>
          </div>
        </>
      )}
      {fresh && <FreshLogin confirmed={() => setFresh(false)} />}
      {!showTrash && <p role="status">{message}</p>}
    </section>
  );
}
