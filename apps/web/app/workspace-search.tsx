import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Layers3, ListFilter, Search } from "lucide-react";
import { PropertyChip } from "./composer-ui";
import {
  ApiError,
  request,
  type Overview,
  type Profile,
  type Task,
} from "./model";

// Migration 039 derives a default code from the internal identifier. Only a
// code chosen by people is shown; the derived one is a technical value.
const derivedProjectCode = /^PRJ-[0-9A-F]{32}$/;
function projectLabel(code: string) {
  return derivedProjectCode.test(code) ? "Progetto" : "Progetto · " + code;
}

export type TaskMatch = Task & { kind: "task"; editable: boolean };
type Match =
  | TaskMatch
  | { kind: "project"; id: string; title: string; code: string }
  | { kind: "note"; id: string; title: string; owned: boolean }
  | { kind: "meeting"; id: string; title: string }
  | {
      kind: "message";
      id: string;
      title: string;
      thread_id: string;
      sequence: number;
      thread_title: string;
    }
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
  ["meetings", "Riunioni", "Mostra altre riunioni"],
  ["messages", "Messaggi", "Mostra altri messaggi"],
] as const;
type SearchType = "all" | (typeof types)[number][0];
type SearchModules = Pick<
  Overview["modules"],
  "projects" | "tasks" | "notes" | "storage" | "meetings" | "chat"
>;
type Actions = {
  openProject: (id: string) => void;
  openNote: (id: string) => void;
  openMeeting: (id: string) => void;
  openMessage: (thread: string, sequence: number) => void;
  renderTask: (task: TaskMatch) => React.ReactNode;
};

function SearchResults({
  path,
  moreLabel,
  expire,
  openProject,
  openNote,
  openMeeting,
  openMessage,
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
        const [label, open] =
          match.kind === "project"
            ? [projectLabel(match.code), openProject]
            : match.kind === "meeting"
              ? ["Riunione", openMeeting]
              : match.kind === "message"
                ? [
                    match.thread_title,
                    () => openMessage(match.thread_id, match.sequence),
                  ]
                : [
                    match.owned ? "Pagina personale" : "Pagina condivisa",
                    openNote,
                  ];
        return (
          <button
            type="button"
            className="agenda-row"
            key={match.kind + ":" + match.id}
            onClick={() => open(match.id)}
          >
            <span className="row-body">
              <strong>{match.title}</strong>
              <small>{label}</small>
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
  workspaces,
  refresh,
  modules,
  expire,
  openProject,
  openNote,
  openMeeting,
  openMessage,
  renderTask,
}: {
  workspace: string;
  workspaces: Profile["workspaces"];
  refresh: number;
  modules: SearchModules;
  expire: () => void;
  openProject: (id: string, scope: string) => void;
  openNote: (id: string, scope: string) => void;
  openMeeting: (id: string, scope: string) => void;
  openMessage: (thread: string, sequence: number, scope: string) => void;
  renderTask: (task: TaskMatch, scope: string) => React.ReactNode;
}) {
  const [selectedWorkspace, setSelectedWorkspace] = useState(workspace);
  const [query, setQuery] = useState("");
  const [selectedType, setSelectedType] = useState<SearchType>("all");
  const [loadedScope, setLoadedScope] = useState<{
    workspace: string;
    refresh: number;
    modules: SearchModules | null;
  } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const typeId = useId();
  const scopeId = useId();
  const scope = workspaces.some(({ id }) => id === selectedWorkspace)
    ? selectedWorkspace
    : workspace;
  const currentScope =
    loadedScope?.workspace === scope && loadedScope.refresh === refresh
      ? loadedScope
      : null;
  const scopeModules = scope === workspace ? modules : currentScope?.modules;
  useEffect(() => {
    if (scope === workspace) return;
    const controller = new AbortController();
    request<Pick<Overview, "modules" | "meetingsAvailable">>(
      "workspaces/" + scope + "/overview",
      {
        signal: controller.signal,
      },
    ).then(
      ({ modules, meetingsAvailable }) => {
        if (!controller.signal.aborted)
          setLoadedScope({
            workspace: scope,
            refresh,
            modules: { ...modules, meetings: meetingsAvailable === true },
          });
      },
      (reason: unknown) => {
        if (controller.signal.aborted) return;
        if (reason instanceof ApiError && reason.status === 401) expire();
        else setLoadedScope({ workspace: scope, refresh, modules: null });
      },
    );
    return () => controller.abort();
  }, [scope, workspace, refresh, expire, attempt]);
  const available = types.filter(
    ([type]) =>
      scopeModules?.[
        type === "files" ? "storage" : type === "messages" ? "chat" : type
      ],
  );
  const filter = available.find(([value]) => value === selectedType);
  const path =
    "workspaces/" +
    scope +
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
      <div className="filter-bar search-filters">
        {workspaces.length > 1 && (
          <PropertyChip icon={<Layers3 />} label="Workspace di ricerca">
            <select
              id={scopeId}
              value={scope}
              onChange={(event) => {
                setLoadedScope(null);
                setSelectedWorkspace(event.target.value);
              }}
            >
              {workspaces.map(({ id, name }) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
          </PropertyChip>
        )}
        <PropertyChip icon={<ListFilter />} label="Tipo di risultato">
          <select
            id={typeId}
            value={filter?.[0] ?? "all"}
            disabled={!scopeModules}
            onChange={(event) =>
              setSelectedType(event.target.value as SearchType)
            }
          >
            <option value="all">Tutti i risultati</option>
            {available.map(([type, label]) => (
              <option key={type} value={type}>
                {label}
              </option>
            ))}
          </select>
        </PropertyChip>
      </div>
      {scopeModules ? (
        <SearchResults
          key={path + ":" + refresh}
          path={path}
          moreLabel={filter?.[2] ?? "Mostra altri risultati"}
          expire={expire}
          openProject={(id) => openProject(id, scope)}
          openNote={(id) => openNote(id, scope)}
          openMeeting={(id) => openMeeting(id, scope)}
          openMessage={(thread, sequence) =>
            openMessage(thread, sequence, scope)
          }
          renderTask={(task) => renderTask(task, scope)}
        />
      ) : currentScope ? (
        <p role="alert">
          Ricerca non disponibile in questo workspace.{" "}
          <button
            type="button"
            onClick={() => {
              setLoadedScope(null);
              setAttempt((count) => count + 1);
            }}
          >
            Riprova
          </button>
        </p>
      ) : (
        <p role="status">Caricamento del workspace…</p>
      )}
    </>
  );
}
