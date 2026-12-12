import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { Archive, ArrowDownUp, FolderTree } from "lucide-react";
import { PropertyChip, SearchField } from "./composer-ui";
import { PopoverButton } from "./menu";
import { NoteAttachments } from "./note-attachments";
import { NoteSharing } from "./note-sharing";
import { DraftTemplates } from "./draft-templates";
import { ResourceComments } from "./resource-comments";
import dynamic from "next/dynamic";
import { ApiError, request } from "./model";

const BlockEditor = dynamic(() => import("./note-block-editor"), {
  ssr: false,
});
const NoteCollaboration = dynamic(() => import("./note-collaboration"), {
  ssr: false,
});
const RevisionDocuments = dynamic(() => import("./note-revision-documents"), {
  ssr: false,
  loading: () => <p role="status">Caricamento del confronto…</p>,
});

interface Summary {
  owned: boolean;
  id: string;
  parent_id: string | null;
  title: string;
  tags: string[];
  favorite: boolean;
  archived: boolean;
  version: number;
  updated_at: string;
}
interface Note extends Summary {
  blocks: object | null;
  content: string;
  can_collaborate?: boolean;
}
type Revision = Pick<Note, "title" | "version" | "updated_at">;
type RevisionContent = Pick<Note, "title" | "content" | "tags" | "blocks">;
type HistoryPage = { items: Revision[]; next: number | null };
const titleLimit = 160;

function moveDestinations(items: Summary[], page: string) {
  const children = new Map<string, string[]>();
  const owned = items.filter((item) => item.owned);
  for (const { id, parent_id } of owned) {
    if (parent_id === null) continue;
    const siblings = children.get(parent_id);
    if (siblings) siblings.push(id);
    else children.set(parent_id, [id]);
  }
  const subtree = new Set([page]);
  for (const id of subtree) {
    for (const child of children.get(id) ?? []) subtree.add(child);
  }
  return owned
    .filter((item) => !item.archived && !subtree.has(item.id))
    .sort(
      (a, b) =>
        a.title.localeCompare(b.title, "it") || a.id.localeCompare(b.id),
    );
}

function noteDraft(parent: string | null = null, source?: Note) {
  return JSON.stringify({
    parent_id: parent,
    title: source
      ? ("Copia di " + source.title)
          .slice(0, titleLimit)
          .replace(/[\uD800-\uDBFF]$/u, "")
      : "Senza titolo",
    content: source?.blocks ? undefined : (source?.content ?? ""),
    blocks: source?.blocks ?? null,
    tags: source?.tags ?? [],
  });
}

export function createNotePage(
  workspace: string,
  key: string,
  body = noteDraft(),
  signal?: AbortSignal,
) {
  return request<Note>("workspaces/" + workspace + "/notes", {
    method: "POST",
    headers: { "Idempotency-Key": key },
    body,
    signal,
  });
}

type NoteListOptions = {
  titles: Map<string, string>;
  parentScope: string;
  onlyFavorites: boolean;
  sort: "recent" | "title";
  busy: boolean;
  open: (id: string) => void;
};

function NoteList({
  items,
  titles,
  parentScope,
  onlyFavorites,
  sort,
  busy,
  open,
  emptyLabel,
}: NoteListOptions & { items: Summary[]; emptyLabel?: string }) {
  const visible = items.filter(
    (note) =>
      (!onlyFavorites || note.favorite) &&
      (parentScope === "root"
        ? note.owned && note.parent_id === null
        : !parentScope || note.parent_id === parentScope),
  );
  if (sort === "title")
    visible.sort(
      (a, b) =>
        a.title.localeCompare(b.title, "it") || a.id.localeCompare(b.id),
    );
  return (
    <div className="list">
      {visible.map((n) => (
        <button
          key={n.id}
          className="agenda-row"
          disabled={busy}
          onClick={() => open(n.id)}
        >
          <span className="row-body">
            <strong>{n.title}</strong>
            {!n.owned && <small>Condivisa in lettura</small>}
            {n.tags.length > 0 && <small>{n.tags.join(" · ")}</small>}
            {n.parent_id && <small>{titles.get(n.parent_id)}</small>}
          </span>
        </button>
      ))}
      {!visible.length && emptyLabel && (
        <p role="status" className="empty">
          {emptyLabel}
        </p>
      )}
    </div>
  );
}

function NoteSearchResults({
  path,
  expire,
  ...options
}: NoteListOptions & {
  path: string;
  expire: () => void;
}) {
  const [results, setResults] = useState<Summary[] | null>(null);
  const [error, setError] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const abort = new AbortController();
    const timer = setTimeout(() => {
      request<Summary[]>(path, { signal: abort.signal }).then(
        (rows) => {
          if (!abort.signal.aborted) setResults(rows);
        },
        (e) => {
          if (abort.signal.aborted) return;
          if (e instanceof ApiError && e.status === 401) expire();
          else setError(true);
        },
      );
    }, 150);
    return () => {
      clearTimeout(timer);
      abort.abort();
    };
  }, [path, expire, retry]);

  if (error)
    return (
      <p role="alert">
        Ricerca non disponibile.{" "}
        <button
          onClick={() => {
            setError(false);
            setRetry((n) => n + 1);
          }}
        >
          Riprova
        </button>
      </p>
    );
  if (!results) return <p role="status">Ricerca in corso…</p>;
  return (
    <NoteList
      {...options}
      items={results}
      emptyLabel="Nessuna pagina corrispondente."
    />
  );
}

export function NotePages({
  workspace,
  timezone,
  refresh,
  expire,
  requested,
}: {
  requested: string;
  workspace: string;
  timezone: string;
  refresh: number;
  expire: () => void;
}) {
  const path = "workspaces/" + workspace + "/notes";
  const [items, setItems] = useState<Summary[]>([]);
  const [archived, setArchived] = useState(false);
  const [onlyFavorites, setOnlyFavorites] = useState(false),
    [sort, setSort] = useState<NoteListOptions["sort"]>("recent");
  const [filter, setFilter] = useState("");
  const [parentScope, setParentScope] = useState("");
  const [note, setNote] = useState<Note | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [unavailable, setUnavailable] = useState(false);
  const [reload, setReload] = useState(0);
  const searchInput = useRef<HTMLInputElement>(null);
  const markdownInput = useRef<HTMLInputElement>(null);
  const importRetry = useRef<{ body: string; key: string } | null>(null);
  const retry = useRef<{ intent: string; body: string; key: string } | null>(
    null,
  );
  useEffect(() => {
    const abort = new AbortController();
    request<Summary[]>(path, { signal: abort.signal }).then(
      (rows) => {
        if (abort.signal.aborted) return;
        setItems(rows);
        setError("");
        setNote((n) => (n && !rows.some((r) => r.id === n.id) ? null : n));
      },
      (e) => {
        if (abort.signal.aborted) return;
        setItems([]);
        if (e instanceof ApiError && [401, 403, 404].includes(e.status))
          setNote(null);
        setError("Impossibile caricare le pagine.");
        if (e instanceof ApiError && e.status === 401) expire();
      },
    );
    return () => abort.abort();
  }, [path, reload, refresh, expire]);
  useEffect(() => {
    setUnavailable(false);
    if (!requested) return;
    const controller = new AbortController();
    request<Note>(path + "/" + requested, { signal: controller.signal }).then(
      (n) => {
        if (!controller.signal.aborted) setNote(n);
      },
      (e) => {
        if (controller.signal.aborted) return;
        if (e instanceof ApiError && e.status === 401) expire();
        else setUnavailable(true);
      },
    );
    return () => controller.abort();
  }, [path, requested, expire]);
  const readerPage = note && !note.owned ? note.id : null;
  useEffect(() => {
    if (!readerPage) return;
    const abort = new AbortController();
    const update = () => {
      request<Note>(path + "/" + readerPage, { signal: abort.signal }).then(
        (page) => {
          if (!abort.signal.aborted)
            setNote((current) => (current?.id === page.id ? page : current));
        },
        (e) => {
          if (abort.signal.aborted) return;
          setNote((current) => (current?.id === readerPage ? null : current));
          setReload((v) => v + 1);
          if (e instanceof ApiError && e.status === 401) expire();
        },
      );
    };
    window.addEventListener("focus", update);
    return () => {
      abort.abort();
      window.removeEventListener("focus", update);
    };
  }, [path, readerPage, expire, refresh]);
  async function show(
    action: () => Promise<Note>,
    failure = "Impossibile aprire la pagina. Riprova.",
  ) {
    setBusy(true);
    setError("");
    setUnavailable(false);
    try {
      setNote(await action());
      setReload((n) => n + 1);
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) expire();
      else setError(failure);
    } finally {
      setBusy(false);
    }
  }
  function importMarkdown(file: File) {
    if (busy) return;
    if (file.size > 65536) {
      setError("Il file Markdown supera 64 KiB.");
      return;
    }
    void show(async () => {
      const title =
        file.name
          .replace(/\.(?:md|markdown)$/i, "")
          .trim()
          .slice(0, 160)
          .replace(/[\uD800-\uDFFF]$/u, "") || "Pagina importata";
      const body = JSON.stringify({ title, markdown: await file.text() });
      if (importRetry.current?.body !== body)
        importRetry.current = { body, key: crypto.randomUUID() };
      const page = await request<Note>(path + "/import", {
        method: "POST",
        headers: { "Idempotency-Key": importRetry.current.key },
        body,
      });
      importRetry.current = null;
      setArchived(false);
      setParentScope("");
      return page;
    }, "Importazione non riuscita. Verifica che il file contenga una pagina Markdown valida.");
  }
  function create(parent: string | null = null, source?: Note) {
    const intent = noteDraft(parent, source);
    const rootCopy = source && parent ? noteDraft(null, source) : null;
    if (retry.current?.intent !== intent)
      retry.current = { intent, body: intent, key: crypto.randomUUID() };
    const attempt = retry.current;
    void show(async () => {
      const created = await createNotePage(
        workspace,
        attempt.key,
        attempt.body,
      ).catch((error: unknown) => {
        if (
          !rootCopy ||
          rootCopy === attempt.body ||
          !(error instanceof ApiError) ||
          error.status !== 404
        )
          throw error;
        // A rejected parent rolls back the receipt. Keep the key for the retry.
        attempt.body = rootCopy;
        return createNotePage(workspace, attempt.key, attempt.body);
      });
      retry.current = null;
      setArchived(false);
      setParentScope((scope) => (scope ? (created.parent_id ?? "root") : ""));
      return created;
    });
  }
  const query = filter.trim();
  const searchPath =
    path + "?" + new URLSearchParams({ q: query, archived: String(archived) });
  const parentIds = new Set(items.map((item) => item.parent_id));
  const parents = items
    .filter(
      (item) =>
        item.owned && (parentIds.has(item.id) || item.id === parentScope),
    )
    .sort(
      (a, b) =>
        a.title.localeCompare(b.title, "it") || a.id.localeCompare(b.id),
    );
  const parent = parents.find((item) => item.id === parentScope);
  const listOptions = {
    titles: new Map(items.map((n) => [n.id, n.title])),
    parentScope: parentScope === "root" ? "root" : (parent?.id ?? ""),
    onlyFavorites,
    sort,
    busy,
    open: (id: string) => void show(() => request<Note>(path + "/" + id)),
  };
  return (
    <section className="card note-pages" aria-label="Pagine del workspace">
      <header className="card-header">
        <h2>Pagine del workspace</h2>
        <div className="toolbar">
          <input
            ref={markdownInput}
            type="file"
            accept=".md,.markdown,text/markdown"
            hidden
            aria-label="File Markdown da importare"
            onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              event.currentTarget.value = "";
              if (file) importMarkdown(file);
            }}
          />
          <button
            type="button"
            className="secondary"
            disabled={busy}
            onClick={() => markdownInput.current?.click()}
          >
            Importa Markdown
          </button>
          <button className="primary" disabled={busy} onClick={() => create()}>
            Nuova pagina
          </button>
        </div>
      </header>
      <div className="note-controls filter-bar">
        <SearchField
          ref={searchInput}
          label="Cerca nelle pagine"
          placeholder="Cerca per titolo, contenuto o tag"
          maxLength={160}
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        />
        <PropertyChip icon={<Archive />} label="Stato delle pagine">
          <select
            value={archived ? "archived" : "active"}
            onChange={(e) => setArchived(e.target.value === "archived")}
          >
            <option value="active">Attive</option>
            <option value="archived">Archiviate</option>
          </select>
        </PropertyChip>
        <PropertyChip icon={<ArrowDownUp />} label="Ordine delle pagine">
          <select
            value={sort}
            onChange={(e) =>
              setSort(e.target.value === "title" ? "title" : "recent")
            }
          >
            <option value="recent">Ultima modifica</option>
            <option value="title">Titolo A–Z</option>
          </select>
        </PropertyChip>
        <PropertyChip
          icon={<FolderTree />}
          label="Posizione della pagina"
          placeholder="Tutte le pagine"
        >
          <select
            value={listOptions.parentScope}
            onChange={(event) => setParentScope(event.target.value)}
          >
            <option value="">Tutte le pagine</option>
            <option value="root">Le mie pagine principali</option>
            {parents.length > 0 && (
              <optgroup label="Sottopagine di">
                {parents.map((page) => (
                  <option key={page.id} value={page.id}>
                    {page.title}
                    {page.archived ? " (archiviata)" : ""}
                  </option>
                ))}
              </optgroup>
            )}
          </select>
        </PropertyChip>
        {parent && (
          <button
            className="secondary"
            disabled={busy}
            onClick={() => listOptions.open(parent.id)}
          >
            Apri pagina padre
          </button>
        )}
        <button
          className="secondary"
          aria-pressed={onlyFavorites}
          onClick={() => setOnlyFavorites(!onlyFavorites)}
        >
          Solo preferite
        </button>
      </div>
      {unavailable && <p role="alert">La pagina non è disponibile.</p>}
      {error && (
        <p role="alert">
          {error}{" "}
          <button onClick={() => setReload((n) => n + 1)}>Riprova</button>
        </p>
      )}
      {query ? (
        <NoteSearchResults
          key={searchPath + ":" + refresh + ":" + reload}
          path={searchPath}
          expire={expire}
          {...listOptions}
        />
      ) : (
        <NoteList
          items={items.filter((n) => n.archived === archived)}
          emptyLabel={error ? undefined : "Nessuna pagina."}
          {...listOptions}
        />
      )}
      {note && (
        <NoteEditor
          key={note.owned ? note.id : note.id + ":" + note.version}
          initial={note}
          path={path + "/" + note.id}
          workspace={workspace}
          timezone={timezone}
          refresh={refresh}
          busy={busy}
          expire={expire}
          close={() => {
            setNote(null);
            setReload((n) => n + 1);
            if (query) searchInput.current?.focus();
          }}
          create={create}
          report={error}
          pages={items}
          hierarchyChanged={() => setReload((n) => n + 1)}
        />
      )}
    </section>
  );
}
function NoteHistory({
  id,
  path,
  current,
  readOnly,
  recoveryDisabled,
  expire,
  recover,
}: {
  id: string;
  path: string;
  current: Note;
  readOnly: boolean;
  recoveryDisabled: boolean;
  expire: () => void;
  recover: (version: number) => void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const [cursors, setCursors] = useState<number[]>([]);
  const [page, setPage] = useState<HistoryPage | null>(null);
  const [error, setError] = useState(false);
  const [retry, setRetry] = useState(0);
  const [comparison, setComparison] = useState<number | null>(null);
  const [snapshot, setSnapshot] = useState<{
    version: number;
    data: RevisionContent | null;
  } | null>(null);
  const before = cursors.at(-1);
  const currentVersion = current.version;

  useEffect(() => {
    if (comparison === null) return;
    const abort = new AbortController();
    request<RevisionContent>(path + "/versions/" + comparison, {
      signal: abort.signal,
    }).then(
      (data) => {
        if (!abort.signal.aborted) setSnapshot({ version: comparison, data });
      },
      (reason) => {
        if (abort.signal.aborted) return;
        if (reason instanceof ApiError && reason.status === 401) expire();
        else setSnapshot({ version: comparison, data: null });
      },
    );
    return () => abort.abort();
  }, [path, comparison, expire]);

  useEffect(() => {
    const controller = new AbortController();
    request<HistoryPage>(
      path + "/history" + (before ? "?before=" + before : ""),
      {
        signal: controller.signal,
      },
    ).then(
      (data) => {
        if (!controller.signal.aborted) setPage(data);
      },
      (failure) => {
        if (controller.signal.aborted) return;
        if (failure instanceof ApiError && failure.status === 401) expire();
        else setError(true);
      },
    );
    return () => controller.abort();
  }, [path, before, expire, retry]);

  useEffect(() => {
    heading.current?.focus();
  }, []);

  useEffect(() => {
    const target = heading.current;
    if (page && target && target === document.activeElement)
      target.scrollIntoView({ block: "center" });
  }, [page]);

  function go(nextCursors: number[]) {
    heading.current?.focus();
    setPage(null);
    setCursors(nextCursors);
  }

  const next = page?.next;
  return (
    <section id={id} aria-labelledby={id + "-heading"}>
      <h3 id={id + "-heading"} tabIndex={-1} ref={heading}>
        Versioni della pagina
      </h3>
      {!page && !error && <p role="status">Caricamento cronologia…</p>}
      {error && (
        <p role="alert">
          Impossibile caricare la cronologia.{" "}
          <button
            type="button"
            onClick={() => {
              heading.current?.focus();
              setError(false);
              setRetry((value) => value + 1);
            }}
          >
            Riprova
          </button>
        </p>
      )}
      {page && (
        <>
          {(before || next) && (
            <div
              className="toolbar"
              role="group"
              aria-label="Pagine della cronologia"
            >
              <button
                className="secondary"
                disabled={!before}
                onClick={() => go(cursors.slice(0, -1))}
              >
                Versioni più recenti
              </button>
              <button
                className="secondary"
                disabled={!next}
                onClick={() => {
                  if (next) go([...cursors, next]);
                }}
              >
                Versioni precedenti
              </button>
            </div>
          )}
          {page.items.length ? (
            <ul>
              {page.items.map((revision) => (
                <li key={revision.version}>
                  <span>
                    Versione {revision.version} · {revision.title}
                  </span>
                  {revision.version !== currentVersion && (
                    <button
                      type="button"
                      className="secondary"
                      aria-pressed={comparison === revision.version}
                      aria-controls={id + "-comparison"}
                      onClick={() => {
                        setSnapshot(null);
                        setComparison((selected) =>
                          selected === revision.version
                            ? null
                            : revision.version,
                        );
                      }}
                    >
                      Confronta versione {revision.version}
                    </button>
                  )}
                  {revision.version !== currentVersion && !readOnly && (
                    <button
                      className="secondary"
                      disabled={recoveryDisabled}
                      onClick={() => recover(revision.version)}
                    >
                      Recupera versione {revision.version}
                    </button>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <p>Nessuna versione precedente.</p>
          )}
        </>
      )}
      <div id={id + "-comparison"} hidden={comparison === null}>
        {comparison !== null && (
          <section aria-label="Confronto versioni">
            <h4>Confronto con la versione attuale</h4>
            {snapshot?.version !== comparison ? (
              <p role="status">Caricamento della versione…</p>
            ) : snapshot.data === null ? (
              <p role="alert">Versione non disponibile.</p>
            ) : (
              <RevisionDocuments
                before={{ ...snapshot.data, version: comparison }}
                after={current}
              />
            )}
          </section>
        )}
      </div>
    </section>
  );
}

function NoteEditor({
  initial,
  path,
  workspace,
  timezone,
  refresh,
  busy,
  expire,
  close: onClose,
  create,
  report,
  pages,
  hierarchyChanged,
}: {
  initial: Note;
  path: string;
  workspace: string;
  timezone: string;
  refresh: number;
  busy: boolean;
  expire: () => void;
  close: () => void;
  create: (parent: string | null, source?: Note) => void;
  report: string;
  pages: Summary[];
  hierarchyChanged: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleInput = useRef<HTMLInputElement>(null);
  const historyId = useId();
  const commentsId = useId();
  const [commentsOpen, setCommentsOpen] = useState(false);
  const [linkFeedback, setLinkFeedback] = useState("");
  const pageLink = new URL(
    "/?" + new URLSearchParams({ w: workspace, note: initial.id }),
    window.location.origin,
  ).href;
  const [sharing, setSharing] = useState(false);
  const [collaborating, setCollaborating] = useState(false);
  const [canCollaborate, setCanCollaborate] = useState(
    initial.can_collaborate === true,
  );
  const readOnly = initial.archived || !initial.owned;
  const mounted = useRef(false);
  const [printDocument, setPrintDocument] = useState<{
    html: string;
    key: string;
  } | null>(null);
  const [stored, setStored] = useState(initial),
    [title, setTitle] = useState(initial.title),
    [content, setContent] = useState(initial.content),
    [blocks, setBlocks] = useState(initial.blocks),
    [editorKey, setEditorKey] = useState(0),
    [tagText, setTagText] = useState(initial.tags.join(", ")),
    [favorite, setFavorite] = useState(initial.favorite);
  const [saving, setSaving] = useState(false),
    [error, setError] = useState(""),
    [conflict, setConflict] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [moveTarget, setMoveTarget] = useState<string | null>(null);
  const [moved, setMoved] = useState(false);
  const destinations =
    moveTarget === null ? [] : moveDestinations(pages, stored.id);
  const missingDestination = Boolean(
    moveTarget && !destinations.some((page) => page.id === moveTarget),
  );
  const tags = [
    ...new Set(
      tagText
        .split(",")
        .map((t) => t.trim())
        .filter(Boolean),
    ),
  ];
  const tagError = tags.length > 12 || tags.some((t) => t.length > 40);
  const dirty =
    title !== stored.title ||
    content !== stored.content ||
    blocks !== stored.blocks ||
    JSON.stringify(tags) !== JSON.stringify(stored.tags) ||
    favorite !== stored.favorite;
  const draftChanged = useRef(false);
  useLayoutEffect(() => {
    draftChanged.current = dirty;
  }, [dirty]);
  const locked = busy || saving;
  useEffect(() => {
    mounted.current = true;
    const el = dialog.current;
    el?.showModal();
    return () => {
      mounted.current = false;
      el?.close();
    };
  }, []);
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);
  function close() {
    dialog.current?.close();
    onClose();
  }
  function failure(e: unknown) {
    if (e instanceof ApiError && e.status === 401) {
      expire();
      return;
    }
    if (e instanceof ApiError && (e.status === 403 || e.status === 404)) {
      close();
      return;
    }
    const stale = e instanceof ApiError && e.status === 409;
    setConflict(stale);
    setError(
      stale
        ? "La pagina è cambiata. La bozza è ancora aperta."
        : "Operazione non riuscita. Riprova.",
    );
  }
  async function save(
    nextTitle: string,
    nextContent: string,
    archive: boolean,
  ) {
    setMoved(false);
    setSaving(true);
    try {
      const saved = await request<Note>(path, {
        method: "PUT",
        body: JSON.stringify({
          title: nextTitle,
          content: blocks ? undefined : nextContent,
          blocks,
          archived: archive,
          tags,
          favorite,
          version: stored.version,
        }),
      });
      if (!mounted.current) return;
      setStored({ ...saved, blocks });
      setTitle((t) => (t === nextTitle ? saved.title : t));
      setHistoryOpen(false);
      if (archive !== stored.archived) close();
    } catch (e) {
      if (mounted.current) failure(e);
    } finally {
      if (mounted.current) setSaving(false);
    }
  }
  useEffect(() => {
    if (collaborating || !dirty || locked || error || tagError || !title.trim())
      return;
    const timer = setTimeout(
      () => void save(title, content, stored.archived),
      500,
    );
    return () => clearTimeout(timer);
  }, [
    collaborating,
    dirty,
    locked,
    error,
    title,
    content,
    stored,
    tagText,
    favorite,
    blocks,
  ]);
  async function action(work: () => Promise<void>) {
    setError("");
    setSaving(true);
    try {
      await work();
    } catch (e) {
      if (mounted.current) failure(e);
    } finally {
      if (mounted.current) setSaving(false);
    }
  }
  function reset(n: RevisionContent) {
    setTitle(n.title);
    setContent(n.content);
    setBlocks(n.blocks);
    setEditorKey((i) => i + 1);
    setTagText(n.tags.join(", "));
    setHistoryOpen(false);
  }
  async function recover(version: number) {
    if (dirty || locked || conflict || readOnly) return;
    await action(async () => {
      const revision = await request<RevisionContent>(
        path + "/versions/" + version,
      );
      if (!mounted.current || draftChanged.current) return;
      reset(revision);
      titleInput.current?.focus();
    });
  }
  async function move() {
    if (
      moveTarget === null ||
      missingDestination ||
      dirty ||
      locked ||
      conflict ||
      readOnly
    )
      return;
    await action(async () => {
      try {
        const saved = await request<Note>(path + "/parent", {
          method: "PUT",
          body: JSON.stringify({
            parent_id: moveTarget || null,
            version: stored.version,
          }),
        });
        if (!mounted.current) return;
        setStored({ ...saved, blocks });
        setHistoryOpen(false);
        setMoveTarget(null);
        setMoved(true);
        hierarchyChanged();
      } catch (reason) {
        if (!mounted.current) return;
        if (!(reason instanceof ApiError) || reason.status !== 404)
          throw reason;
        setError("Destinazione non disponibile. Scegli un’altra pagina.");
        hierarchyChanged();
      }
    });
  }
  async function download(format: "markdown" | "html" | "pdf") {
    const exported = await request<
      { filename: string } & ({ markdown: string } | { html: string })
    >(path + "/export" + (format === "markdown" ? "" : "?format=html"));
    if (!mounted.current) return;
    if (format === "pdf" && "html" in exported) {
      setPrintDocument({ html: exported.html, key: crypto.randomUUID() });
      return;
    }
    const url = URL.createObjectURL(
      new Blob(["html" in exported ? exported.html : exported.markdown], {
        type: "text/" + format + ";charset=utf-8",
      }),
    );
    const a = document.createElement("a");
    a.href = url;
    a.download = exported.filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  function pageContent() {
    return (
      <>
        <label>
          Titolo pagina
          <input
            ref={titleInput}
            value={title}
            maxLength={titleLimit}
            readOnly={readOnly}
            onChange={(e) => setTitle(e.target.value)}
          />
        </label>
        {blocks ? (
          <BlockEditor
            key={editorKey}
            initial={blocks}
            readOnly={readOnly}
            onEdit={(doc, text) => {
              setBlocks(doc);
              setContent(text);
            }}
          />
        ) : (
          <>
            <label>
              Contenuto pagina
              <textarea
                rows={8}
                value={content}
                maxLength={50000}
                readOnly={readOnly}
                onChange={(e) => setContent(e.target.value)}
              />
            </label>
            {!readOnly && (
              <button
                className="secondary"
                onClick={() =>
                  setBlocks({
                    type: "doc",
                    content: [
                      {
                        type: "paragraph",
                        ...(content
                          ? { content: [{ type: "text", text: content }] }
                          : {}),
                      },
                    ],
                  })
                }
              >
                Usa editor a blocchi
              </button>
            )}
          </>
        )}
        <label>
          Tag separati da virgole
          <input
            value={tagText}
            maxLength={550}
            readOnly={readOnly}
            onChange={(e) => setTagText(e.target.value)}
          />
        </label>
        {tagError && (
          <p role="alert">Usa al massimo 12 tag di 40 caratteri ciascuno.</p>
        )}
        {initial.owned && (
          <button
            className="secondary"
            aria-pressed={favorite}
            onClick={() => setFavorite(!favorite)}
          >
            Preferita
          </button>
        )}
        <p role="status">
          {saving
            ? "Salvataggio in corso…"
            : dirty
              ? title.trim()
                ? "Modifiche da salvare"
                : "Inserisci un titolo"
              : "Salvata · versione " + stored.version}
        </p>
        {moved && <p role="status">Pagina spostata.</p>}
        {(error || report) && <p role="alert">{error || report}</p>}
        {error && !conflict && (
          <button className="secondary" onClick={() => setError("")}>
            Riprova
          </button>
        )}
        {(dirty || conflict) && (
          <button
            className="secondary"
            disabled={locked}
            onClick={() =>
              void action(async () => {
                const n = await request<Note>(path);
                setStored(n);
                setFavorite(n.favorite);
                reset(n);
                setConflict(false);
              })
            }
          >
            Scarta la bozza e ricarica
          </button>
        )}
        <div className="note-controls">
          {canCollaborate && !initial.archived && (
            <button
              type="button"
              className="secondary"
              disabled={locked || dirty}
              onClick={() => setCollaborating(true)}
            >
              Modifica insieme
            </button>
          )}
          {!initial.archived && (
            <PopoverButton
              label="Link alla pagina"
              onOpenChange={() => setLinkFeedback("")}
              content={() => (
                <>
                  <label>
                    Indirizzo della pagina
                    <input
                      value={pageLink}
                      readOnly
                      onFocus={(event) => event.target.select()}
                    />
                  </label>
                  {window.isSecureContext && navigator.clipboard && (
                    <button
                      type="button"
                      className="secondary"
                      onClick={() => {
                        void navigator.clipboard.writeText(pageLink).then(
                          () => setLinkFeedback("Link copiato."),
                          () =>
                            setLinkFeedback("Seleziona e copia l’indirizzo."),
                        );
                      }}
                    >
                      Copia link
                    </button>
                  )}
                  {linkFeedback && <p role="status">{linkFeedback}</p>}
                </>
              )}
            >
              Link alla pagina
            </PopoverButton>
          )}
          {!initial.archived && (
            <button
              type="button"
              className="secondary"
              aria-expanded={commentsOpen}
              aria-controls={commentsOpen ? commentsId : undefined}
              onClick={() => setCommentsOpen(!commentsOpen)}
            >
              Commenti
            </button>
          )}
          {!readOnly && !locked && !dirty && !conflict && (
            <DraftTemplates
              workspace={workspace}
              kind="note"
              expire={expire}
              draft={() => ({
                name: stored.title,
                fields: {
                  title: stored.title,
                  content: stored.blocks ? "" : stored.content,
                  blocks: stored.blocks,
                  tags: stored.tags,
                },
              })}
            />
          )}
          {!readOnly && (
            <button
              className="secondary"
              disabled={dirty || locked}
              onClick={() => create(stored.id)}
            >
              Nuova sottopagina
            </button>
          )}
          {initial.owned && (
            <>
              {" "}
              <button
                className="secondary"
                disabled={dirty || locked}
                onClick={() => create(stored.parent_id, stored)}
              >
                Duplica pagina
              </button>
              <button
                className="secondary"
                disabled={dirty || locked}
                onClick={() => void save(title, content, !stored.archived)}
              >
                {stored.archived ? "Ripristina pagina" : "Archivia pagina"}
              </button>
            </>
          )}
          <button
            className="secondary"
            disabled={dirty || locked}
            onClick={() => void action(() => download("markdown"))}
          >
            Esporta Markdown
          </button>
          <button
            className="secondary"
            disabled={dirty || locked}
            onClick={() => void action(() => download("html"))}
          >
            Esporta HTML
          </button>
          <button
            className="secondary"
            disabled={dirty || locked}
            onClick={() => void action(() => download("pdf"))}
          >
            Stampa o salva PDF
          </button>
          {printDocument && (
            <iframe
              key={printDocument.key}
              title="Copia stampabile della pagina"
              hidden
              sandbox="allow-same-origin allow-modals"
              srcDoc={printDocument.html}
              onLoad={(event) => {
                const frame = event.currentTarget.contentWindow;
                frame?.print();
              }}
            />
          )}
          {initial.owned && (
            <>
              <button
                className="secondary"
                disabled={dirty || locked}
                aria-expanded={sharing}
                onClick={() => setSharing(!sharing)}
              >
                Condividi pagina
              </button>
              <button
                className="secondary"
                disabled={dirty || locked}
                aria-expanded={historyOpen}
                aria-controls={historyOpen ? historyId : undefined}
                onClick={() => setHistoryOpen((open) => !open)}
              >
                Cronologia versioni
              </button>
            </>
          )}
        </div>
        {!readOnly && (
          <>
            <button
              className="secondary"
              disabled={dirty || locked || conflict}
              aria-expanded={moveTarget !== null}
              onClick={() => {
                setMoved(false);
                const parent = pages.find(
                  (page) =>
                    page.id === stored.parent_id &&
                    page.owned &&
                    !page.archived,
                );
                setMoveTarget(moveTarget === null ? (parent?.id ?? "") : null);
              }}
            >
              Sposta pagina
            </button>
            {moveTarget !== null && (
              <fieldset disabled={dirty || locked || conflict}>
                <legend>Posizione della pagina</legend>
                <label>
                  Pagina di destinazione
                  <select
                    value={moveTarget}
                    onChange={(e) => setMoveTarget(e.target.value)}
                  >
                    <option value="">Livello principale</option>
                    {missingDestination && (
                      <option value={moveTarget} disabled>
                        Destinazione non disponibile
                      </option>
                    )}
                    {destinations.map((page) => (
                      <option key={page.id} value={page.id}>
                        {page.title}
                      </option>
                    ))}
                  </select>
                </label>
                <button
                  className="primary"
                  disabled={
                    missingDestination ||
                    moveTarget === (stored.parent_id ?? "")
                  }
                  onClick={() => void move()}
                >
                  Conferma spostamento
                </button>
              </fieldset>
            )}
          </>
        )}
        {!initial.archived && (
          <NoteAttachments path={path} owned={initial.owned} expire={expire} />
        )}
        {commentsOpen && !initial.archived && (
          <div id={commentsId}>
            <ResourceComments
              canMention
              path={path}
              timezone={timezone}
              refresh={refresh}
              expire={expire}
            />
          </div>
        )}
        {sharing && initial.owned && (
          <NoteSharing
            path={path}
            expire={expire}
            changed={setCanCollaborate}
          />
        )}
        {historyOpen && initial.owned && (
          <NoteHistory
            id={historyId}
            path={path}
            current={stored}
            readOnly={readOnly}
            recoveryDisabled={dirty || locked || conflict}
            expire={expire}
            recover={(version) => void recover(version)}
          />
        )}
      </>
    );
  }
  return (
    <dialog
      ref={dialog}
      className="dialog-wide"
      aria-label={initial.owned ? "Pagina personale" : "Pagina condivisa"}
      onCancel={(e) => {
        e.preventDefault();
        if (!collaborating && !dirty && !locked) close();
      }}
    >
      <div className="dialog-inner">
        <header>
          <h2>{initial.owned ? "Pagina personale" : "Pagina condivisa"}</h2>
          <button
            className="secondary"
            disabled={collaborating || dirty || locked}
            onClick={close}
          >
            Chiudi
          </button>
        </header>
        {collaborating ? (
          <NoteCollaboration
            path={path + "/collaboration"}
            expire={expire}
            back={() => {
              void action(async () => {
                const latest = await request<Note>(path);
                if (!mounted.current) return;
                setStored(latest);
                setFavorite(latest.favorite);
                reset(latest);
                setCanCollaborate(latest.can_collaborate === true);
                setCollaborating(false);
              });
            }}
          />
        ) : (
          pageContent()
        )}
      </div>
    </dialog>
  );
}
