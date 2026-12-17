"use client";

import { useEffect, useRef, useState } from "react";
import type { Node } from "prosemirror-model";
import { noteSchema } from "../../api/src/note-document";
import { ApiError, request } from "./model";
import NoteBlockEditor from "./note-block-editor";
import { mergeNoteBlocks } from "./note-block-merge";

type Snapshot = { version: number; blocks: object | null; content: string };
type SyncResult = Snapshot | { version: number; unchanged: true };
type Head = { version: number; doc: Node };
type Work = {
  base: Head;
  draft: Node;
  conflict: Head | null;
  rejected: Node | null;
};

function snapshotDocument(snapshot: Snapshot) {
  if (snapshot.blocks) return noteSchema.nodeFromJSON(snapshot.blocks);
  return noteSchema.topNodeType.create(
    null,
    noteSchema.nodes.paragraph.create(
      null,
      snapshot.content ? noteSchema.text(snapshot.content) : undefined,
    ),
  );
}

export default function NoteCollaboration({
  path,
  expire,
  back,
}: {
  path: string;
  expire: () => void;
  back: () => void;
}) {
  const [document, setDocument] = useState<object | null>(null);
  const [message, setMessage] = useState("Caricamento editor condiviso…");
  const [dirty, setDirty] = useState(false);
  const [paused, setPaused] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [invalid, setInvalid] = useState(false);
  const state = useRef<Work | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    heading.current?.focus();
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    function showHead(version: number) {
      setMessage("Sincronizzata · versione " + version);
    }

    async function sync() {
      const { signal } = controller;
      if (signal.aborted) return;
      const options = {
        signal: AbortSignal.any([signal, AbortSignal.timeout(7000)]),
      };
      try {
        const work = state.current;
        if (
          work &&
          !work.conflict &&
          !work.rejected?.eq(work.draft) &&
          !work.base.doc.eq(work.draft)
        ) {
          const submitted = work.draft;
          try {
            const { version } = await request<{ version: number }>(path, {
              ...options,
              method: "PUT",
              body: JSON.stringify({
                version: work.base.version,
                blocks: submitted.toJSON(),
              }),
            });
            if (signal.aborted) return;
            work.base = { version, doc: submitted };
            const pending = !work.draft.eq(submitted);
            setDirty(pending);
            if (!pending) showHead(version);
            setPaused(false);
            return;
          } catch (reason) {
            if (reason instanceof ApiError && reason.status === 400) {
              if (!signal.aborted && work.draft.eq(submitted)) {
                work.rejected = submitted;
                setInvalid(true);
                setPaused(false);
              }
              return;
            }
            if (!(reason instanceof ApiError) || reason.status !== 409)
              throw reason;
          }
        }

        const snapshot = await request<SyncResult>(
          path + (work ? "?known=" + work.base.version : ""),
          options,
        );
        if (signal.aborted) return;
        if ("unchanged" in snapshot) {
          setPaused(false);
          return;
        }
        const remote = {
          version: snapshot.version,
          doc: snapshotDocument(snapshot),
        };
        if (!work) {
          state.current = {
            base: remote,
            draft: remote.doc,
            conflict: null,
            rejected: null,
          };
          setDocument(remote.doc.toJSON());
          showHead(remote.version);
        } else if (work.base.version !== remote.version) {
          const merged = mergeNoteBlocks(work.base.doc, work.draft, remote.doc);
          if (merged) {
            if (!work.draft.eq(merged)) setDocument(merged.toJSON());
            work.base = remote;
            work.draft = merged;
            work.conflict = null;
            work.rejected = null;
            const pending = !merged.eq(remote.doc);
            setDirty(pending);
            setConflict(false);
            setInvalid(false);
            if (!pending) showHead(remote.version);
          } else {
            work.conflict = remote;
            setConflict(true);
          }
        }
        setPaused(false);
      } catch (reason) {
        if (signal.aborted) return;
        if (
          reason instanceof ApiError &&
          [401, 403, 404].includes(reason.status)
        ) {
          state.current = null;
          setDocument(null);
          setDirty(false);
          setConflict(false);
          setPaused(false);
          setInvalid(false);
          setMessage("L’editor condiviso non è più disponibile.");
          controller.abort();
          if (reason.status === 401) expire();
          return;
        }
        setPaused(true);
      } finally {
        if (!signal.aborted) timer = setTimeout(() => void sync(), 900);
      }
    }
    const warn = (event: BeforeUnloadEvent) => {
      const work = state.current;
      if (work && !work.base.doc.eq(work.draft)) event.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    void sync();
    return () => {
      controller.abort();
      clearTimeout(timer);
      window.removeEventListener("beforeunload", warn);
    };
  }, [path, expire]);

  function loadLatest() {
    const work = state.current;
    if (!work || (!work.conflict && !work.rejected)) return;
    work.base = work.conflict ?? work.base;
    work.draft = work.base.doc;
    work.conflict = null;
    work.rejected = null;
    setDocument(work.draft.toJSON());
    setDirty(false);
    setConflict(false);
    setInvalid(false);
    setMessage("Sincronizzata · versione " + work.base.version);
  }

  return (
    <section aria-label="Modifica condivisa">
      <h3 ref={heading} tabIndex={-1}>
        Modifica condivisa
      </h3>
      {document && (
        <NoteBlockEditor
          initial={document}
          incoming={document}
          readOnly={paused}
          onEdit={(blocks) => {
            const work = state.current;
            if (!work) return;
            work.draft = noteSchema.nodeFromJSON(blocks);
            work.rejected = null;
            setInvalid(false);
            setDirty(!work.base.doc.eq(work.draft));
          }}
        />
      )}
      <p role="status">
        {conflict
          ? "Le modifiche si sovrappongono. La bozza è ancora aperta."
          : invalid
            ? "Il contenuto supera i limiti dell’editor. Modifica la bozza per riprovare."
            : paused
              ? "Sincronizzazione in pausa. L’editor riproverà automaticamente."
              : dirty
                ? "Sincronizzazione delle modifiche…"
                : message}
      </p>
      <div className="note-controls">
        {(conflict || invalid) && (
          <button type="button" className="secondary" onClick={loadLatest}>
            Scarta bozza e carica versione corrente
          </button>
        )}
        <button
          type="button"
          className="secondary"
          disabled={dirty || conflict}
          onClick={back}
        >
          Torna alla pagina
        </button>
      </div>
    </section>
  );
}
