"use client";

import type { ProjectLook } from "../art";
import dynamic from "next/dynamic";
import { useCallback, useEffect, useRef, useState } from "react";
import { localEventDay, request } from "../../model";
import { useNoteCollaboration } from "../../use-note-collaboration";
import { AttachedFiles } from "../attachments";
import { Comments } from "../comments";
import {
  noteBlocks,
  noteTitle,
  noteTitleLimit,
  type Note,
} from "../note/model";
import { NoteAudience } from "../note/note-audience";
import { NoteBody } from "../note/note-body";
import { NoteExport } from "../note/note-export";
import { NotePlace } from "../note/note-place";
import { NoteVersions } from "../note/note-versions";
import type { RevisionContent } from "../note/revision-changes";
import { useNoteDraft, type DraftState } from "../note/use-note-draft";
import { Problem, Sheet, SheetStatus } from "../sheet";
import { TemplateManager } from "../templates";
import { fullDayLabel } from "../week";
import { signIn } from "../../sign-in";
import { useAction, useReceipt, useResource, useWorkspace } from "../workspace";

const NoteEditor = dynamic(() => import("../note/note-editor"), {
  ssr: false,
  loading: () => <p role="status">Carico l’editor…</p>,
});

type Details = Partial<Pick<Note, "title" | "tags" | "favorite" | "archived">>;

/** Changes the page around a body that other people may be editing. */
async function changeDetails(path: string, details: Details) {
  for (let attempt = 0; ; attempt++) {
    const latest = await request<Note>(path);
    try {
      return await request<Note>(path, {
        method: "PUT",
        body: JSON.stringify({
          title: latest.title,
          ...(latest.blocks
            ? { blocks: latest.blocks }
            : { content: latest.content, blocks: null }),
          tags: latest.tags,
          favorite: latest.favorite,
          archived: latest.archived,
          ...details,
          version: latest.version,
        }),
      });
    } catch (reason) {
      const stale =
        reason instanceof Error && "status" in reason && reason.status === 409;
      if (!stale || attempt === 2) throw reason;
    }
  }
}

function TitleField({
  value,
  change,
  leave,
}: {
  value: string;
  change: (title: string) => void;
  leave?: () => void;
}) {
  const field = useRef<HTMLTextAreaElement>(null);
  // A new note starts from its title.
  useEffect(() => {
    if (field.current?.value === "Senza titolo") {
      field.current.focus();
      field.current.select();
    }
  }, []);
  return (
    <textarea
      ref={field}
      className="title-input"
      aria-label="Titolo della nota"
      rows={1}
      maxLength={noteTitleLimit}
      value={value}
      // A title has one line, even when it wraps.
      onChange={(event) => change(event.target.value.replace(/\n/g, " "))}
      onKeyDown={(event) => {
        if (event.key === "Enter") event.preventDefault();
      }}
      onBlur={leave}
    />
  );
}

function TagField({
  tags,
  change,
}: {
  tags: string[];
  change: (tags: string[]) => void;
}) {
  const [text, setText] = useState(tags.join(", "));
  const [problem, setProblem] = useState("");
  const joined = tags.join(", ");
  useEffect(() => setText(joined), [joined]);
  return (
    <>
      <label className="field">
        Etichette, separate da virgole
        <input
          className="input"
          value={text}
          maxLength={550}
          onChange={(event) => setText(event.target.value)}
          onBlur={() => {
            const next = [
              ...new Set(
                text
                  .split(",")
                  .map((tag) => tag.trim())
                  .filter(Boolean),
              ),
            ];
            const valid =
              next.length <= 12 && next.every((tag) => tag.length <= 40);
            setProblem(
              valid ? "" : "Usa al massimo 12 etichette di 40 caratteri.",
            );
            if (valid && next.join(", ") !== joined) change(next);
          }}
        />
      </label>
      <Problem>{problem}</Problem>
    </>
  );
}

const panels = {
  comments: "Commenti",
  files: "File",
  audience: "Chi la vede",
  versions: "Versioni",
  more: "Altro",
} as const;
type Panel = keyof typeof panels;

function Panels({
  note,
  path,
  current,
  now,
  restore,
  settle,
  tags,
  setTags,
}: {
  note: Note;
  path: string;
  current: number;
  now: () => RevisionContent;
  restore?: (revision: RevisionContent) => void;
  /** Saves pending changes before an action reads the note again. */
  settle: () => Promise<void>;
  tags: string[];
  setTags: (tags: string[]) => void;
}) {
  const { id: workspace, overview, refresh, open } = useWorkspace();
  const [panel, setPanel] = useState<Panel>("comments");
  const { run, busy, problem } = useAction(refresh);
  const receipt = useReceipt();
  const notes = `workspaces/${workspace}/notes`;
  const shown = (Object.keys(panels) as Panel[]).filter((name) =>
    name === "files"
      ? overview.modules.storage
      : note.owned || name === "comments" || name === "more",
  );

  async function create(body: object) {
    const text = JSON.stringify(body);
    const created = await run(() =>
      request<Note>(notes, {
        method: "POST",
        headers: receipt(text),
        body: text,
      }),
    );
    if (!created) return;
    // The same action again must make another note.
    receipt("");
    open("note:" + created.value.id);
  }
  async function copy() {
    await settle();
    const latest = await run(() => request<Note>(path));
    if (!latest) return;
    const { title, blocks, content, tags: labels } = latest.value;
    await create({
      parent_id: null,
      title: noteTitle("Copia di " + title),
      ...(blocks ? { blocks } : { content, blocks: null }),
      tags: labels,
    });
  }
  return (
    <div className="note-panels">
      <div className="choices" role="group" aria-label="Sulla nota">
        {shown.map((name) => (
          <button
            key={name}
            type="button"
            aria-pressed={panel === name}
            onClick={() => setPanel(name)}
          >
            {panels[name]}
          </button>
        ))}
      </div>
      <section aria-label={panels[panel]}>
        {panel === "comments" && <Comments path={path} mention />}
        {panel === "files" && (
          <AttachedFiles
            kind="note"
            parent={note.id}
            canUpload={note.owned}
            audience="chi legge la nota"
          />
        )}
        {panel === "audience" && <NoteAudience path={path} changed={refresh} />}
        {panel === "versions" && (
          <NoteVersions {...{ path, current, now, restore }} />
        )}
        {panel === "more" && (
          <>
            {note.owned && <TagField tags={tags} change={setTags} />}
            <div className="actions">
              <button
                type="button"
                className="button"
                disabled={busy}
                onClick={() => void copy()}
              >
                Duplica
              </button>
              {note.owned && (
                <button
                  type="button"
                  className="button"
                  disabled={busy}
                  onClick={() =>
                    void create({
                      parent_id: note.id,
                      title: "Senza titolo",
                      content: "",
                      tags: [],
                    })
                  }
                >
                  Nuova sottopagina
                </button>
              )}
              {note.owned && (
                <button
                  type="button"
                  className="button"
                  disabled={busy}
                  onClick={() =>
                    void settle().then(() =>
                      run(() => changeDetails(path, { archived: true })),
                    )
                  }
                >
                  Archivia
                </button>
              )}
            </div>
            <Problem>{problem}</Problem>
            <NotePlace note={note} path={path} settle={settle} />
            <NoteExport path={path} settle={settle} />
            {note.owned && (
              <TemplateManager
                kind="note"
                name={note.title}
                fields={() => {
                  const { title, blocks, content, tags } = now();
                  return {
                    title,
                    ...(blocks ? { blocks } : { content, blocks: null }),
                    tags,
                  };
                }}
              />
            )}
          </>
        )}
      </section>
    </div>
  );
}

function FavoriteButton({
  active,
  change,
}: {
  active: boolean;
  change: (favorite: boolean) => void;
}) {
  return (
    <button
      type="button"
      className="button"
      aria-pressed={active}
      onClick={() => change(!active)}
    >
      Preferita
    </button>
  );
}

const draftLabels: Record<DraftState, string> = {
  saved: "Salvata",
  waiting: "Salvo…",
  offline: "Non riesco a salvare. Riprovo tra poco: tieni aperta la pagina.",
  conflict: "",
  rejected: "",
  gone: "",
};

function OwnNote({
  note,
  path,
  project,
}: {
  note: Note;
  path: string;
  project?: ProjectLook;
}) {
  const { refresh } = useWorkspace();
  const work = useNoteDraft(path, note, refresh);
  const { draft, state, edition, edit } = work;
  const { run, busy, problem } = useAction(refresh);
  const title = draft.title.trim() || "Senza titolo";
  return (
    <Sheet
      title={title}
      kind="Nota"
      project={project}
      object="documents"
      field={
        <TitleField
          value={draft.title}
          change={(next) => edit({ title: next })}
        />
      }
    >
      <div>
        <div className="note-state">
          <p role="status">
            {state === "waiting" && !draft.title.trim()
              ? "Scrivi un titolo per salvarla"
              : draftLabels[state]}
          </p>
          <FavoriteButton
            active={draft.favorite}
            change={(favorite) => edit({ favorite })}
          />
        </div>
        {state === "conflict" && (
          <div className="problem" role="alert">
            <p>
              La nota è stata salvata altrove, forse da un’altra scheda. Se
              tieni il tuo testo, l’altro resta tra le versioni.
            </p>
            <div className="actions">
              <button
                type="button"
                className="button"
                disabled={busy}
                onClick={() => void run(work.keepMine)}
              >
                Tieni il mio
              </button>
              <button
                type="button"
                className="button"
                disabled={busy}
                onClick={() => void run(work.takeTheirs)}
              >
                Usa l’altro e perdi il mio
              </button>
            </div>
          </div>
        )}
        {state === "rejected" && (
          <Problem>
            La nota è troppo lunga o contiene qualcosa che non si può salvare.
            Accorciala per continuare.
          </Problem>
        )}
        {state === "gone" && (
          <Problem>
            Non puoi più salvare questa nota. Copia il testo se ti serve.
          </Problem>
        )}
        <Problem>{problem}</Problem>
        <NoteEditor
          key={edition}
          document={noteBlocks(draft)}
          edited={(blocks, content) => edit({ blocks, content })}
        />
      </div>
      <Panels
        note={note}
        path={path}
        current={work.version()}
        now={() => draft}
        restore={work.restore}
        settle={work.settle}
        tags={draft.tags}
        setTags={(tags) => edit({ tags })}
      />
    </Sheet>
  );
}

function SharedNote({
  note,
  path,
  project,
}: {
  note: Note;
  path: string;
  project?: ProjectLook;
}) {
  const { refresh } = useWorkspace();
  const shared = useNoteCollaboration(path + "/collaboration", signIn);
  const { document, dirty, paused, conflict, invalid, gone } = shared;
  const { run, problem } = useAction(refresh);
  const [title, setTitle] = useState(note.title);
  useEffect(() => setTitle(note.title), [note.title]);
  // Without unsaved words, the sheet shows what this person can still see.
  useEffect(() => {
    if (gone && !dirty) refresh();
  }, [gone, dirty, refresh]);
  const change = (details: Details) =>
    void run(() => changeDetails(path, details));
  const settle = useCallback(async () => {
    // The shared draft is sent about once a second.
    if (dirty) await new Promise((resolve) => setTimeout(resolve, 1500));
  }, [dirty]);
  return (
    <Sheet
      title={note.title}
      kind="Nota scritta insieme"
      project={project}
      object="documents"
      field={
        note.owned ? (
          <TitleField
            value={title}
            change={setTitle}
            leave={() => {
              const next = title.trim();
              if (!next) setTitle(note.title);
              else if (next !== note.title) change({ title: next });
            }}
          />
        ) : undefined
      }
    >
      <div>
        <div className="note-state">
          <p role="status">
            {paused
              ? "Connessione interrotta. Riprovo tra poco."
              : gone && dirty
                ? "Non salvata"
                : dirty
                  ? "Salvo…"
                  : document
                    ? "Salvata. Le modifiche degli altri compaiono qui."
                    : "Carico la nota…"}
          </p>
          {note.owned && (
            <FavoriteButton
              active={note.favorite}
              change={(favorite) => change({ favorite })}
            />
          )}
        </div>
        {gone && dirty && (
          <Problem>
            Non puoi più modificare questa nota. Copia le ultime parole, se ti
            servono.
          </Problem>
        )}
        {(conflict || invalid) && (
          <div className="problem" role="alert">
            <p>
              {conflict
                ? "Qualcuno ha cambiato lo stesso punto mentre scrivevi. Il tuo testo non è ancora salvato: copialo se ti serve, poi carica quello attuale."
                : "Il testo è troppo lungo o contiene qualcosa che non si può salvare. Accorcialo per continuare."}
            </p>
            <div className="actions">
              <button
                type="button"
                className="button"
                onClick={shared.loadLatest}
              >
                Carica il testo attuale
              </button>
            </div>
          </div>
        )}
        <Problem>{problem}</Problem>
        {document && (
          <NoteEditor
            document={shared.current() ?? document}
            incoming={document}
            readOnly={paused || gone}
            edited={shared.edit}
          />
        )}
      </div>
      <Panels
        note={note}
        path={path}
        current={note.version}
        now={() => ({ ...note, blocks: shared.current() ?? note.blocks })}
        settle={settle}
        tags={note.tags}
        setTags={(tags) => change({ tags })}
      />
    </Sheet>
  );
}

function ReadNote({
  note,
  path,
  project,
}: {
  note: Note;
  path: string;
  project?: ProjectLook;
}) {
  const { zone, refresh } = useWorkspace();
  const { run, busy, problem } = useAction(refresh);
  return (
    <Sheet
      title={note.title}
      kind={note.archived ? "Nota archiviata" : "Nota di un’altra persona"}
      project={project}
      object="documents"
    >
      <div>
        <p className="quiet">
          Ultima modifica {fullDayLabel(localEventDay(note.updated_at, zone))}
        </p>
        {note.archived && (
          <div className="actions">
            <button
              type="button"
              className="button"
              disabled={busy}
              onClick={() =>
                void run(() => changeDetails(path, { archived: false }))
              }
            >
              Rimetti tra le note
            </button>
          </div>
        )}
        <Problem>{problem}</Problem>
        <NoteBody note={note} />
      </div>
      {!note.archived && (
        <Panels
          note={note}
          path={path}
          current={note.version}
          now={() => note}
          settle={() => Promise.resolve()}
          tags={note.tags}
          setTags={() => undefined}
        />
      )}
    </Sheet>
  );
}

/** Owners write here, invited people write together, and others read. */
export function NoteSheet({
  id,
  project,
}: {
  id: string;
  project?: ProjectLook;
}) {
  const { id: workspace, revision } = useWorkspace();
  const path = `workspaces/${workspace}/notes/${id}`;
  const { data: note, error, retry } = useResource<Note>(path, revision);
  if (!note)
    return (
      <Sheet title="Nota" kind="Nota" project={project} object="documents">
        <SheetStatus error={error} retry={retry} />
      </Sheet>
    );
  const View = note.archived
    ? ReadNote
    : note.can_collaborate
      ? SharedNote
      : note.owned
        ? OwnNote
        : ReadNote;
  return <View note={note} path={path} project={project} />;
}
