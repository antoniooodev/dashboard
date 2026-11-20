import { useEffect, useRef, useState } from "react";
import { NoteAttachments } from "./note-attachments";
import { NoteSharing } from "./note-sharing";
import dynamic from "next/dynamic";
import { ApiError, request } from "./model";

const BlockEditor = dynamic(() => import("./note-block-editor"), {
  ssr: false,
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
}
type Revision = Pick<Note, "title" | "version" | "updated_at">;

export function NotePages({
  workspace,
  refresh,
  expire,
  requested,
}: {
  requested: string;
  workspace: string;
  refresh: number;
  expire: () => void;
}) {
  const path = "workspaces/" + workspace + "/notes";
  const [items, setItems] = useState<Summary[]>([]);
  const [archived, setArchived] = useState(false);
  const [onlyFavorites, setOnlyFavorites] = useState(false),
    [sort, setSort] = useState("recent");
  const [filter, setFilter] = useState("");
  const [note, setNote] = useState<Note | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  const retry = useRef<{ body: string; key: string } | null>(null);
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
    if (!requested) return;
    const controller = new AbortController();
    request<Note>(path + "/" + requested, { signal: controller.signal }).then(
      (n) => {
        if (!controller.signal.aborted) setNote(n);
      },
      (e) => {
        if (controller.signal.aborted) return;
        if (e instanceof ApiError && e.status === 401) expire();
        else setError("La pagina non è disponibile.");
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
  async function show(action: () => Promise<Note>) {
    setBusy(true);
    setError("");
    try {
      setNote(await action());
      setReload((n) => n + 1);
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) expire();
      else setError("Impossibile aprire la pagina. Riprova.");
    } finally {
      setBusy(false);
    }
  }
  function create(parent: string | null = null, source?: Note) {
    const body = JSON.stringify({
      parent_id: parent,
      title: source
        ? ("Copia di " + source.title).slice(0, 160)
        : "Senza titolo",
      content: source?.blocks ? undefined : (source?.content ?? ""),
      blocks: source?.blocks ?? null,
      tags: source?.tags ?? [],
    });
    if (retry.current?.body !== body)
      retry.current = { body, key: crypto.randomUUID() };
    const key = retry.current.key;
    void show(async () => {
      const created = await request<Note>(path, {
        method: "POST",
        headers: { "Idempotency-Key": key },
        body,
      });
      retry.current = null;
      setArchived(false);
      return created;
    });
  }
  const visible = items.filter(
    (n) =>
      n.archived === archived &&
      (!onlyFavorites || n.favorite) &&
      [n.title, ...n.tags]
        .join(" ")
        .toLocaleLowerCase("it")
        .includes(filter.trim().toLocaleLowerCase("it")),
  );
  if (sort === "title")
    visible.sort(
      (a, b) =>
        a.title.localeCompare(b.title, "it") || a.id.localeCompare(b.id),
    );
  const titles = new Map(items.map((n) => [n.id, n.title]));
  return (
    <section className="card note-pages" aria-label="Pagine del workspace">
      <header className="card-header">
        <h2>Pagine del workspace</h2>
        <button className="primary" disabled={busy} onClick={() => create()}>
          Nuova pagina
        </button>
      </header>
      <div className="note-controls">
        <input
          aria-label="Cerca titolo o tag"
          placeholder="Cerca per titolo o tag"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        />
        <select
          aria-label="Stato delle pagine"
          value={archived ? "archived" : "active"}
          onChange={(e) => setArchived(e.target.value === "archived")}
        >
          <option value="active">Attive</option>
          <option value="archived">Archiviate</option>
        </select>
        <select
          aria-label="Ordine delle pagine"
          value={sort}
          onChange={(e) => setSort(e.target.value)}
        >
          <option value="recent">Ultima modifica</option>
          <option value="title">Titolo A–Z</option>
        </select>
        <button
          className="secondary"
          aria-pressed={onlyFavorites}
          onClick={() => setOnlyFavorites(!onlyFavorites)}
        >
          Solo preferite
        </button>
      </div>
      {error && (
        <p role="alert">
          {error}{" "}
          <button onClick={() => setReload((n) => n + 1)}>Riprova</button>
        </p>
      )}
      <div className="list">
        {visible.map((n) => (
          <button
            key={n.id}
            className="agenda-row"
            disabled={busy}
            onClick={() => void show(() => request<Note>(path + "/" + n.id))}
          >
            <span className="row-body">
              <strong>{n.title}</strong>
              {!n.owned && <small>Condivisa in lettura</small>}
              {n.tags.length > 0 && <small>{n.tags.join(" · ")}</small>}
              {n.parent_id && <small>{titles.get(n.parent_id)}</small>}
            </span>
          </button>
        ))}
        {!visible.length && !error && <p>Nessuna pagina.</p>}
      </div>
      {note && (
        <NoteEditor
          key={note.owned ? note.id : note.id + ":" + note.version}
          initial={note}
          path={path + "/" + note.id}
          busy={busy}
          expire={expire}
          close={() => {
            setNote(null);
            setReload((n) => n + 1);
          }}
          create={create}
          report={error}
        />
      )}
    </section>
  );
}
function NoteEditor({
  initial,
  path,
  busy,
  expire,
  close,
  create,
  report,
}: {
  initial: Note;
  path: string;
  busy: boolean;
  expire: () => void;
  close: () => void;
  create: (parent: string | null, source?: Note) => void;
  report: string;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [sharing, setSharing] = useState(false);
  const readOnly = initial.archived || !initial.owned;
  const mounted = useRef(false);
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
  const [history, setHistory] = useState<Revision[] | null>(null);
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
      setHistory(null);
      if (archive !== stored.archived) close();
    } catch (e) {
      if (mounted.current) failure(e);
    } finally {
      if (mounted.current) setSaving(false);
    }
  }
  useEffect(() => {
    if (!dirty || locked || error || tagError || !title.trim()) return;
    const timer = setTimeout(
      () => void save(title, content, stored.archived),
      500,
    );
    return () => clearTimeout(timer);
  }, [dirty, locked, error, title, content, stored, tagText, favorite, blocks]);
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
  function reset(n: Pick<Note, "title" | "content" | "tags" | "blocks">) {
    setTitle(n.title);
    setContent(n.content);
    setBlocks(n.blocks);
    setEditorKey((i) => i + 1);
    setTagText(n.tags.join(", "));
    setHistory(null);
  }
  async function download() {
    const exported = await request<{ filename: string; markdown: string }>(
      path + "/export",
    );
    if (!mounted.current) return;
    const url = URL.createObjectURL(
      new Blob([exported.markdown], {
        type: "text/markdown;charset=utf-8",
      }),
    );
    const a = document.createElement("a");
    a.href = url;
    a.download = exported.filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return (
    <dialog
      ref={dialog}
      aria-label={initial.owned ? "Pagina personale" : "Pagina condivisa"}
      onCancel={(e) => {
        e.preventDefault();
        if (!dirty && !locked) close();
      }}
    >
      <div className="dialog-inner">
        <header>
          <h2>{initial.owned ? "Pagina personale" : "Pagina condivisa"}</h2>
          <button
            className="secondary"
            disabled={dirty || locked}
            onClick={close}
          >
            Chiudi
          </button>
        </header>
        <label>
          Titolo pagina
          <input
            value={title}
            maxLength={160}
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
            onClick={() => void action(download)}
          >
            Esporta Markdown
          </button>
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
                onClick={() =>
                  void action(async () =>
                    setHistory(await request<Revision[]>(path + "/versions")),
                  )
                }
              >
                Cronologia versioni
              </button>
            </>
          )}
        </div>
        {!initial.archived && (
          <NoteAttachments path={path} owned={initial.owned} />
        )}
        {sharing && initial.owned && (
          <NoteSharing path={path} expire={expire} />
        )}
        {history && (
          <ul>
            {history.map((v) => (
              <li key={v.version}>
                Versione {v.version} · {v.title}{" "}
                {v.version !== stored.version && !readOnly && (
                  <button
                    className="secondary"
                    disabled={dirty || locked}
                    onClick={() =>
                      void action(async () =>
                        reset(
                          await request<Note>(path + "/versions/" + v.version),
                        ),
                      )
                    }
                  >
                    Recupera versione {v.version}
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </dialog>
  );
}

interface FileMatch {
  id: string;
  filename: string;
  folder_id: string;
  folder: string;
}
interface FileMatches {
  files: FileMatch[];
  next: string | null;
}
export function WorkspaceDocumentResults({
  workspace,
  query,
  notes,
  files,
  otherwiseEmpty,
  open,
  expire,
}: {
  workspace: string;
  query: string;
  notes: boolean;
  files: boolean;
  otherwiseEmpty: boolean;
  open: (id: string) => void;
  expire: () => void;
}) {
  const root = "workspaces/" + workspace,
    filter = "?q=" + encodeURIComponent(query.trim()),
    search = root + "/storage/search" + filter;
  const key = JSON.stringify([root, filter, notes, files]);
  const [result, setResult] = useState<{
      key: string;
      pages: Summary[];
      matches: FileMatches;
      errors: string[];
    } | null>(null),
    [loading, setLoading] = useState(false);
  useEffect(() => {
    const controller = new AbortController(),
      opts = { signal: controller.signal };
    const timer = setTimeout(async () => {
      const [pages, matches] = await Promise.allSettled([
        notes
          ? request<Summary[]>(root + "/notes" + filter, opts)
          : Promise.resolve([]),
        files
          ? request<FileMatches>(search, opts)
          : Promise.resolve({ files: [], next: null }),
      ]);
      if (controller.signal.aborted) return;
      for (const entry of [pages, matches])
        if (
          entry.status === "rejected" &&
          entry.reason instanceof ApiError &&
          entry.reason.status === 401
        ) {
          expire();
          return;
        }
      setLoading(false);
      setResult({
        key,
        pages: pages.status === "fulfilled" ? pages.value : [],
        matches:
          matches.status === "fulfilled"
            ? matches.value
            : { files: [], next: null },
        errors: [
          ...(pages.status === "rejected"
            ? ["Ricerca pagine non disponibile."]
            : []),
          ...(matches.status === "rejected"
            ? ["Ricerca file non disponibile."]
            : []),
        ],
      });
    }, 150);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [root, filter, key, notes, files, search, expire]);
  async function more() {
    if (!result?.matches.next) return;
    setLoading(true);
    try {
      const next = await request<FileMatches>(
        search + "&after=" + result.matches.next,
      );
      setResult((r) =>
        r?.key === key
          ? {
              ...r,
              matches: {
                files: [...r.matches.files, ...next.files],
                next: next.next,
              },
            }
          : r,
      );
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) expire();
      else
        setResult((r) =>
          r?.key === key
            ? { ...r, errors: ["Ricerca file non disponibile."] }
            : r,
        );
    } finally {
      setLoading(false);
    }
  }
  if (result?.key !== key) return <p role="status">Ricerca in corso…</p>;
  return (
    <>
      {result.errors.map((message) => (
        <p role="alert" key={message}>
          {message}
        </p>
      ))}
      {otherwiseEmpty &&
        !result.errors.length &&
        !result.pages.length &&
        !result.matches.files.length && <p>Nessun risultato.</p>}
      {result.pages.map((n) => (
        <button className="agenda-row" key={n.id} onClick={() => open(n.id)}>
          <span className="row-body">
            <strong>{n.title}</strong>
            <small>{n.owned ? "Pagina personale" : "Pagina condivisa"}</small>
          </span>
        </button>
      ))}
      {result.matches.files.map((f) => (
        <a
          className="agenda-row"
          key={f.folder_id + "/" + f.id}
          href={
            "/api/v1/" +
            root +
            "/storage/folders/" +
            f.folder_id +
            "/files/" +
            f.id
          }
          download={f.filename}
        >
          <span className="row-body">
            <strong>{f.filename}</strong>
            <small>{f.folder}</small>
          </span>
        </a>
      ))}
      {result.matches.next && (
        <button
          className="secondary"
          disabled={loading}
          onClick={() => void more()}
        >
          Mostra altri file
        </button>
      )}
    </>
  );
}
