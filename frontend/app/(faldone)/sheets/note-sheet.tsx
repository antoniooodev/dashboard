"use client";

import { type Message, msg, t } from "../../text";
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
  readTags,
  tagsProblem,
  type Note,
  changeDetails,
  type Details,
} from "../note/model";
import { NoteAudience } from "../note/note-audience";
import { NoteBody } from "../note/note-body";
import { NoteExport } from "../note/note-export";
import { Icon, type IconName } from "../icons";
import { IconButton } from "../form-parts";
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
  loading: () => (
    <p role="status" className="loading">
      {t("Loading the editor…")}
    </p>
  ),
});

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
    if (field.current?.value === t("Untitled")) {
      field.current.focus();
      field.current.select();
    }
  }, []);
  return (
    <textarea
      ref={field}
      className="title-input note-title"
      aria-label={t("Title of the note")}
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
        {t("Tags, separated by commas")}
        <input
          className="input"
          value={text}
          maxLength={550}
          onChange={(event) => setText(event.target.value)}
          onBlur={() => {
            const next = readTags(text);
            setProblem(next ? "" : t(tagsProblem));
            if (next && next.join(", ") !== joined) change(next);
          }}
        />
      </label>
      <Problem>{problem}</Problem>
    </>
  );
}

const panels = {
  comments: [msg("Comments"), "comment"],
  files: [msg("Files"), "clip"],
  audience: [msg("Who sees it::note"), "people"],
  versions: [msg("Versions"), "clock"],
  more: [msg("More"), "options"],
} as const satisfies Record<string, [Message, IconName]>;
type Panel = keyof typeof panels;

/** The head of the page: what happens to it and what can stand beside it. */
function NoteTools({
  note,
  panel,
  show,
  children,
}: {
  note: Note;
  panel: Panel | null;
  show: (panel: Panel | null) => void;
  children?: React.ReactNode;
}) {
  const { overview } = useWorkspace();
  const shown = (Object.keys(panels) as Panel[]).filter((name) =>
    name === "files"
      ? overview.modules.storage
      : note.owned || name === "comments" || name === "more",
  );
  return (
    <>
      {children}
      {!note.archived && (
        <div
          className="note-shelf"
          role="group"
          aria-label={t("About the note")}
        >
          {shown.map((name) => (
            <button
              key={name}
              type="button"
              aria-label={t(panels[name][0])}
              aria-pressed={panel === name}
              title={t(panels[name][0])}
              onClick={() => show(panel === name ? null : name)}
            >
              <Icon name={panels[name][1]} />
              <span aria-hidden="true">{t(panels[name][0])}</span>
            </button>
          ))}
        </div>
      )}
    </>
  );
}

/** The page in the middle, with one panel beside it when the reader asks. */
function NotePage({
  tags,
  about,
  children,
  panel,
}: {
  tags: string[];
  /** Opens where the labels can be changed. */
  about?: () => void;
  children: React.ReactNode;
  panel: React.ReactNode;
}) {
  return (
    <div className="note-desk" data-panel={panel ? true : undefined}>
      <div className="note-paper">
        {(tags.length > 0 || about) && (
          <p className="note-tags">
            {tags.map((tag) => (
              <span key={tag}>{tag}</span>
            ))}
            {about && (
              <button type="button" onClick={about}>
                <Icon name="plus" size={14} />
                {tags.length ? t("Tags::add") : t("Add tags")}
              </button>
            )}
          </p>
        )}
        {children}
      </div>
      {panel}
    </div>
  );
}

function Panels({
  panel,
  close,
  note,
  path,
  current,
  now,
  restore,
  settle,
  tags,
  setTags,
}: {
  panel: Panel;
  close: () => void;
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
  const { id: workspace, refresh, open } = useWorkspace();
  const place = useRef<HTMLElement>(null);
  // On a phone the panel stands above the text, which may have scrolled.
  useEffect(() => {
    if (matchMedia("(max-width: 820px)").matches)
      place.current?.scrollIntoView({ block: "start" });
  }, [panel]);
  const { run, busy, problem } = useAction(refresh);
  const receipt = useReceipt();
  const notes = `workspaces/${workspace}/notes`;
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
      title: noteTitle(t("Copy of {title}", { title })),
      ...(blocks ? { blocks } : { content, blocks: null }),
      tags: labels,
    });
  }
  return (
    <aside className="note-panels" ref={place} aria-label={t(panels[panel][0])}>
      <header>
        <h3>{t(panels[panel][0])}</h3>
        <IconButton icon="close" label={t("Close the panel")} onClick={close} />
      </header>
      <section>
        {panel === "comments" && <Comments path={path} mention />}
        {panel === "files" && (
          <AttachedFiles
            kind="note"
            parent={note.id}
            canUpload={note.owned}
            audience={t("anyone who reads the note")}
          />
        )}
        {panel === "audience" && <NoteAudience path={path} changed={refresh} />}
        {panel === "versions" && (
          <NoteVersions {...{ path, current, now, restore }} />
        )}
        {panel === "more" && (
          <>
            <NotePlace note={note} path={path} settle={settle} />
            <div className="tiles">
              <button type="button" disabled={busy} onClick={() => void copy()}>
                <Icon name="copy" />
                {t("Duplicate")}
              </button>
              {note.owned && (
                <>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      void create({
                        parent_id: note.id,
                        title: t("Untitled"),
                        content: "",
                        tags: [],
                      })
                    }
                  >
                    <Icon name="plus" />
                    {t("New subpage")}
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      void settle().then(() =>
                        run(() => changeDetails(path, { archived: true })),
                      )
                    }
                  >
                    <Icon name="box" />
                    {t("Archive")}
                  </button>
                </>
              )}
            </div>
            <Problem>{problem}</Problem>
            {note.owned && <TagField tags={tags} change={setTags} />}
            <NoteExport note={note} path={path} settle={settle} />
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
    </aside>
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
    <IconButton
      icon="star"
      label={t("Favorite")}
      aria-pressed={active}
      onClick={() => change(!active)}
    />
  );
}

const draftLabels: Record<DraftState, Message | null> = {
  saved: msg("Saved::note"),
  waiting: msg("Saving…"),
  offline: msg("Couldn’t save. Trying again shortly: keep the page open."),
  conflict: null,
  rejected: null,
  gone: null,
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
  const [panel, setPanel] = useState<Panel | null>(null);
  const title = draft.title.trim() || t("Untitled");
  return (
    <Sheet
      saves
      place="wide"
      title={title}
      kind={t("Note")}
      project={project}
      object="documents"
      tools={
        <NoteTools note={note} panel={panel} show={setPanel}>
          <p role="status">
            {state === "waiting" && !draft.title.trim()
              ? t("Type a title to save it")
              : draftLabels[state] && t(draftLabels[state])}
          </p>
          <FavoriteButton
            active={draft.favorite}
            change={(favorite) => edit({ favorite })}
          />
        </NoteTools>
      }
    >
      <NotePage
        tags={draft.tags}
        about={() => setPanel("more")}
        panel={
          panel && (
            <Panels
              panel={panel}
              close={() => setPanel(null)}
              note={note}
              path={path}
              current={work.version()}
              now={() => draft}
              restore={work.restore}
              settle={work.settle}
              tags={draft.tags}
              setTags={(tags) => edit({ tags })}
            />
          )
        }
      >
        <TitleField
          value={draft.title}
          change={(next) => edit({ title: next })}
        />
        {state === "conflict" && (
          <div className="confirm" role="alert">
            <p>
              {t(
                "The note was saved elsewhere, perhaps from another tab. If you keep your text, the other one stays among the versions.",
              )}
            </p>
            <div className="actions">
              <button
                type="button"
                className="button"
                disabled={busy}
                onClick={() => void run(work.keepMine)}
              >
                {t("Keep mine")}
              </button>
              <button
                type="button"
                className="button"
                disabled={busy}
                onClick={() => void run(work.takeTheirs)}
              >
                {t("Use the other one and lose mine")}
              </button>
            </div>
          </div>
        )}
        {state === "rejected" && (
          <Problem>
            {t(
              "The note is too long or contains something that can’t be saved. Shorten it to continue.",
            )}
          </Problem>
        )}
        {state === "gone" && (
          <Problem>
            {t(
              "You can no longer save this note. Copy the text if you need it.",
            )}
          </Problem>
        )}
        <Problem>{problem}</Problem>
        <NoteEditor
          key={edition}
          // A page without words is there to be written.
          start={!note.content && note.title !== t("Untitled")}
          document={noteBlocks(draft)}
          edited={(blocks, content) => edit({ blocks, content })}
        />
      </NotePage>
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
  const [panel, setPanel] = useState<Panel | null>(null);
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
      saves
      place="wide"
      title={note.title}
      kind={t("Note written together")}
      project={project}
      object="documents"
      tools={
        <NoteTools note={note} panel={panel} show={setPanel}>
          <p role="status">
            {paused
              ? t("Connection interrupted. Trying again shortly.")
              : gone && dirty
                ? t("Not saved")
                : dirty
                  ? t("Saving…")
                  : document
                    ? t("Saved. Other people’s changes appear here.")
                    : t("Loading the note…")}
          </p>
          {note.owned && (
            <FavoriteButton
              active={note.favorite}
              change={(favorite) => change({ favorite })}
            />
          )}
        </NoteTools>
      }
    >
      <NotePage
        tags={note.tags}
        about={note.owned ? () => setPanel("more") : undefined}
        panel={
          panel && (
            <Panels
              panel={panel}
              close={() => setPanel(null)}
              note={note}
              path={path}
              current={note.version}
              now={() => ({ ...note, blocks: shared.current() ?? note.blocks })}
              settle={settle}
              tags={note.tags}
              setTags={(tags) => change({ tags })}
            />
          )
        }
      >
        {note.owned ? (
          <TitleField
            value={title}
            change={setTitle}
            leave={() => {
              const next = title.trim();
              if (!next) setTitle(note.title);
              else if (next !== note.title) change({ title: next });
            }}
          />
        ) : (
          <p className="note-title">{note.title}</p>
        )}
        {gone && dirty && (
          <Problem>
            {t(
              "You can no longer edit this note. Copy the last words, if you need them.",
            )}
          </Problem>
        )}
        {(conflict || invalid) && (
          <div className="problem" role="alert">
            <p>
              {conflict
                ? t(
                    "Someone changed the same place while you were writing. Your text isn’t saved yet: copy it if you need it, then load the current one.",
                  )
                : t(
                    "The text is too long or contains something that can’t be saved. Shorten it to continue.",
                  )}
            </p>
            <div className="actions">
              <button
                type="button"
                className="button"
                onClick={shared.loadLatest}
              >
                {t("Load the current text")}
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
      </NotePage>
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
  const [panel, setPanel] = useState<Panel | null>(null);
  return (
    <Sheet
      saves
      place="wide"
      title={note.title}
      kind={note.archived ? t("Archived note") : t("Someone else’s note")}
      project={project}
      object="documents"
      tools={
        <NoteTools note={note} panel={panel} show={setPanel}>
          <p>
            {t("Last changed {day}", {
              day: fullDayLabel(localEventDay(note.updated_at, zone)),
            })}
          </p>
        </NoteTools>
      }
    >
      <NotePage
        tags={note.tags}
        panel={
          panel && (
            <Panels
              panel={panel}
              close={() => setPanel(null)}
              note={note}
              path={path}
              current={note.version}
              now={() => note}
              settle={() => Promise.resolve()}
              tags={note.tags}
              setTags={() => undefined}
            />
          )
        }
      >
        <p className="note-title">{note.title}</p>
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
              {t("Put back among the notes")}
            </button>
          </div>
        )}
        <Problem>{problem}</Problem>
        <NoteBody note={note} />
      </NotePage>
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
      <Sheet
        saves
        place="wide"
        title={t("Note")}
        kind={t("Note")}
        project={project}
        object="documents"
      >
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
