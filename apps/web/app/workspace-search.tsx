import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Search } from "lucide-react";
import { ApiError, request, type Task } from "./model";

export type TaskMatch = Task & { kind: "task"; editable: boolean };
type Match =
  | TaskMatch
  | { kind: "project"; id: string; title: string; code: string }
  | { kind: "note"; id: string; title: string; owned: boolean }
  | {
      kind: "file";
      id: string;
      title: string;
      folder: string | null;
      downloadPath: string;
    };
interface SearchPage {
  items: Match[];
  next: string | null;
}
const types = [
  ["projects", "Progetti", "Mostra altri progetti"],
  ["tasks", "Attività", "Mostra altre attività"],
  ["notes", "Pagine", "Mostra altre pagine"],
  ["files", "File", "Mostra altri file"],
] as const;
type SearchType = "all" | (typeof types)[number][0];
type Actions = {
  openProject: (id: string) => void;
  openNote: (id: string) => void;
  renderTask: (task: TaskMatch) => React.ReactNode;
};

function SearchResults({
  path,
  moreLabel,
  expire,
  openProject,
  openNote,
  renderTask,
}: Actions & { path: string; moreLabel: string; expire: () => void }) {
  const [page, setPage] = useState<SearchPage | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState(false);
  const search = useRef<AbortController | null>(null);

  const load = useCallback(
    async (signal: AbortSignal, after?: string) => {
      setBusy(true);
      setError(false);
      try {
        const result = await request<SearchPage>(
          path + (after ? "&after=" + encodeURIComponent(after) : ""),
          { signal },
        );
        if (!signal.aborted)
          setPage((current) => ({
            items:
              after && current
                ? [...current.items, ...result.items]
                : result.items,
            next: result.next,
          }));
      } catch (reason) {
        if (signal.aborted) return;
        if (reason instanceof ApiError && reason.status === 401) expire();
        else setError(true);
      } finally {
        if (!signal.aborted) setBusy(false);
      }
    },
    [path, expire],
  );

  useEffect(() => {
    const controller = new AbortController();
    search.current = controller;
    const timer = setTimeout(() => void load(controller.signal), 150);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [load]);

  return (
    <div className="results">
      {!page && busy && <p role="status">Ricerca in corso…</p>}
      {error && <p role="alert">Ricerca non disponibile.</p>}
      {page && !page.items.length && <p role="status">Nessun risultato.</p>}
      {page?.items.map((match) => {
        if (match.kind === "task") return renderTask(match);
        if (match.kind === "file")
          return (
            <a
              className="agenda-row"
              key={"file:" + match.id}
              href={match.downloadPath}
              download={match.title}
            >
              <span className="row-body">
                <strong>{match.title}</strong>
                <small>{match.folder ?? "Allegato"}</small>
              </span>
            </a>
          );
        const project = match.kind === "project";
        return (
          <button
            type="button"
            className="agenda-row"
            key={match.kind + ":" + match.id}
            onClick={() =>
              project ? openProject(match.id) : openNote(match.id)
            }
          >
            <span className="row-body">
              <strong>{match.title}</strong>
              <small>
                {project
                  ? match.code
                  : match.owned
                    ? "Pagina personale"
                    : "Pagina condivisa"}
              </small>
            </span>
          </button>
        );
      })}
      {page?.next && (
        <button
          type="button"
          className="secondary"
          disabled={busy}
          onClick={() => {
            if (search.current && page.next)
              void load(search.current.signal, page.next);
          }}
        >
          {moreLabel}
        </button>
      )}
    </div>
  );
}

export function WorkspaceSearch({
  workspace,
  refresh,
  modules,
  expire,
  ...actions
}: Actions & {
  workspace: string;
  refresh: number;
  modules: {
    projects: boolean;
    tasks: boolean;
    notes: boolean;
    storage: boolean;
  };
  expire: () => void;
}) {
  const [query, setQuery] = useState("");
  const [selectedType, setSelectedType] = useState<SearchType>("all");
  const typeId = useId();
  const available = types.filter(
    ([type]) => modules[type === "files" ? "storage" : type],
  );
  const filter = available.find(([value]) => value === selectedType);
  const path =
    "workspaces/" +
    workspace +
    "/search?" +
    new URLSearchParams({
      q: query.trim(),
      type: filter?.[0] ?? "all",
    });
  return (
    <>
      <label className="search-field">
        <Search size={18} />
        <input
          aria-label="Cerca nel workspace"
          maxLength={160}
          autoFocus
          data-autofocus
          placeholder="Cerca nel workspace…"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      </label>
      <label htmlFor={typeId}>
        Tipo di risultato
        <select
          id={typeId}
          value={filter?.[0] ?? "all"}
          onChange={(event) =>
            setSelectedType(event.target.value as SearchType)
          }
        >
          <option value="all">Tutti</option>
          {available.map(([type, label]) => (
            <option key={type} value={type}>
              {label}
            </option>
          ))}
        </select>
      </label>
      <SearchResults
        key={path + ":" + refresh}
        path={path}
        moreLabel={filter?.[2] ?? "Mostra altri risultati"}
        expire={expire}
        {...actions}
      />
    </>
  );
}
