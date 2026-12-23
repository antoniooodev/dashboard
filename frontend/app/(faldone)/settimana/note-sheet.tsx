"use client";

import { DOMSerializer } from "prosemirror-model";
import { useLayoutEffect, useRef } from "react";
import { noteSchema } from "../../note-schema";
import { Sheet, SheetStatus } from "../sheet";
import { previousScreen, useResource, useWorkspace } from "../workspace";

interface Note {
  id: string;
  title: string;
  content: string;
  blocks: object | null;
}

/** Renders through the note schema, which rejects unknown nodes and links. */
function NoteBody({ note }: { note: Note }) {
  const target = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = target.current!;
    if (!note.blocks) {
      element.textContent = note.content;
      return;
    }
    const document = noteSchema.nodeFromJSON(note.blocks);
    element.replaceChildren(
      DOMSerializer.fromSchema(noteSchema).serializeFragment(document.content),
    );
  }, [note]);
  return <div className={note.blocks ? "note" : "note prose"} ref={target} />;
}

export function NoteSheet({ id, color }: { id: string; color: string }) {
  const { id: workspace, revision } = useWorkspace();
  const {
    data: note,
    error,
    retry,
  } = useResource<Note>(`workspaces/${workspace}/notes/${id}`, revision);
  return (
    <Sheet title={note?.title ?? "Nota"} kind="Nota" color={color}>
      {note ? (
        <div>
          {note.blocks || note.content ? (
            <NoteBody note={note} />
          ) : (
            <p className="quiet">La nota è ancora vuota.</p>
          )}
          <p>
            <a className="link" href={previousScreen(workspace, { note: id })}>
              Modifica la nota
            </a>
          </p>
        </div>
      ) : (
        <SheetStatus error={error} retry={retry} />
      )}
    </Sheet>
  );
}
