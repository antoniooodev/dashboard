import { useEffect, useRef, useState } from "react";
import type { Node } from "prosemirror-model";
import { noteSchema } from "./note-schema";
import { ApiError, request } from "./model";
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

/**
 * Says whether a request may continue after its page closes. Browsers refuse
 * larger bodies, which then need the page to stay open.
 */
export const outlives = (body: string) => new Blob([body]).size < 60_000;

/** Sends text typed just before the editor closed, merging it when needed. */
async function deliverDraft(path: string, { base, draft }: Work) {
  for (let attempt = 0; attempt < 3 && !base.doc.eq(draft); attempt++) {
    try {
      const body = JSON.stringify({
        version: base.version,
        blocks: draft.toJSON(),
      });
      await request(path, { method: "PUT", body, keepalive: outlives(body) });
      return;
    } catch (reason) {
      if (!(reason instanceof ApiError) || reason.status !== 409) return;
      const snapshot = await request<Snapshot>(path);
      const remote = {
        version: snapshot.version,
        doc: snapshotDocument(snapshot),
      };
      const merged = mergeNoteBlocks(base.doc, draft, remote.doc);
      if (!merged) return;
      base = remote;
      draft = merged;
    }
  }
}

/**
 * Keeps one note body in step with other editors, for both interfaces. Local
 * changes merge with remote ones and stay in the draft when they overlap.
 */
export function useNoteCollaboration(path: string, expire: () => void) {
  const [document, setDocument] = useState<object | null>(null);
  const [message, setMessage] = useState("Caricamento editor condiviso…");
  const [dirty, setDirty] = useState(false);
  const [paused, setPaused] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [invalid, setInvalid] = useState(false);
  const state = useRef<Work | null>(null);

  useEffect(() => {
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
      const work = state.current;
      if (work && !work.conflict && !work.rejected)
        void deliverDraft(path, work).catch(() => undefined);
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

  function edit(blocks: object) {
    const work = state.current;
    if (!work) return;
    work.draft = noteSchema.nodeFromJSON(blocks);
    work.rejected = null;
    setInvalid(false);
    setDirty(!work.base.doc.eq(work.draft));
  }
  return {
    document,
    message,
    dirty,
    paused,
    conflict,
    invalid,
    edit,
    loadLatest,
    /** The draft with every local change, for an editor that opens again. */
    current: () => state.current?.draft.toJSON() as object | undefined,
  };
}
