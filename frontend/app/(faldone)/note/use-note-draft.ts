import { useEffect, useRef, useState } from "react";
import { ApiError, request } from "../../model";
import { outlives } from "../../use-note-collaboration";
import { signIn } from "../../sign-in";
import type { Note } from "./model";

type Draft = Pick<Note, "title" | "content" | "blocks" | "tags" | "favorite">;
export type DraftState =
  "saved" | "waiting" | "conflict" | "offline" | "rejected" | "gone";
interface Work {
  version: number;
  stored: Draft;
  draft: Draft;
  saving: boolean;
  blocked: boolean;
  timer?: ReturnType<typeof setTimeout>;
}

const pick = ({ title, content, blocks, tags, favorite }: Draft): Draft => ({
  title,
  content,
  blocks,
  tags,
  favorite,
});
const same = (a: Draft, b: Draft) =>
  (Object.keys(a) as (keyof Draft)[]).every((key) => a[key] === b[key]);

/**
 * Saves the owner's note shortly after each change. Saving continues after
 * the sheet closes, so the last words are not lost.
 */
export function useNoteDraft(path: string, note: Note, saved: () => void) {
  const work = useRef<Work>(null);
  work.current ??= {
    version: note.version,
    stored: pick(note),
    draft: pick(note),
    saving: false,
    blocked: false,
  };
  const [draft, setDraft] = useState(work.current.draft);
  const [state, setState] = useState<DraftState>("saved");
  /** Changes when the editor must load a different document. */
  const [edition, setEdition] = useState(0);
  const notify = useRef(saved);
  useEffect(() => {
    notify.current = saved;
  });

  const save = useRef(async () => {
    const current = work.current!;
    clearTimeout(current.timer);
    if (current.saving || current.blocked) return;
    current.saving = true;
    let listed = false;
    try {
      while (
        !same(current.draft, current.stored) &&
        current.draft.title.trim()
      ) {
        const sent = current.draft;
        const body = JSON.stringify({
          title: sent.title,
          ...(sent.blocks
            ? { blocks: sent.blocks }
            : { content: sent.content, blocks: null }),
          tags: sent.tags,
          favorite: sent.favorite,
          archived: false,
          version: current.version,
        });
        const { version } = await request<Note>(path, {
          method: "PUT",
          body,
          keepalive: outlives(body),
        });
        listed ||=
          sent.title !== current.stored.title ||
          sent.tags !== current.stored.tags ||
          sent.favorite !== current.stored.favorite;
        current.version = version;
        current.stored = sent;
      }
      setState(same(current.draft, current.stored) ? "saved" : "waiting");
      if (listed) notify.current();
    } catch (reason) {
      const status = reason instanceof ApiError ? reason.status : 0;
      if (status === 401) return signIn();
      if (
        status === 400 ||
        status === 409 ||
        status === 403 ||
        status === 404
      ) {
        current.blocked = true;
        setState(
          status === 409 ? "conflict" : status === 400 ? "rejected" : "gone",
        );
      } else {
        setState("offline");
        current.timer = setTimeout(() => void save.current(), 5000);
      }
    } finally {
      current.saving = false;
    }
  });

  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      const { draft: latest, stored } = work.current!;
      if (same(latest, stored)) return;
      // Most notes can still be sent while the page closes.
      void save.current();
      event.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    const flush = save.current;
    return () => {
      void flush().then(() => {
        window.removeEventListener("beforeunload", warn);
        notify.current();
      });
    };
  }, []);

  function adopt(latest: Note) {
    const current = work.current!;
    clearTimeout(current.timer);
    Object.assign(current, {
      version: latest.version,
      stored: pick(latest),
      draft: pick(latest),
      blocked: false,
    });
    setDraft(current.draft);
    setState("saved");
    setEdition((count) => count + 1);
  }
  // A newer copy replaces this one only when nothing is waiting to be saved.
  useEffect(() => {
    const current = work.current!;
    if (
      note.version > current.version &&
      !current.saving &&
      same(current.draft, current.stored)
    )
      adopt(note);
  }, [note]);

  function edit(change: Partial<Draft>) {
    const current = work.current!;
    current.draft = { ...current.draft, ...change };
    setDraft(current.draft);
    if (state === "rejected") current.blocked = false;
    if (current.blocked) return;
    setState("waiting");
    clearTimeout(current.timer);
    current.timer = setTimeout(() => void save.current(), 700);
  }
  return {
    draft,
    state,
    edition,
    edit,
    version: () => work.current!.version,
    /** Loads the copy saved elsewhere and drops this draft. */
    async takeTheirs() {
      adopt(await request<Note>(path));
    },
    /** Saves this draft over the other copy, which stays in the versions. */
    async keepMine() {
      const latest = await request<Note>(path);
      const current = work.current!;
      current.version = latest.version;
      current.stored = pick(latest);
      current.blocked = false;
      setState("waiting");
      await save.current();
    },
    /** Puts an earlier version in the draft, which then saves as usual. */
    restore(revision: Omit<Draft, "favorite">) {
      edit(revision);
      setEdition((count) => count + 1);
    },
    settle: () => save.current(),
  };
}
