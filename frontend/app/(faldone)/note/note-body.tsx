import { DOMSerializer } from "prosemirror-model";
import { useLayoutEffect, useRef } from "react";
import { noteSchema } from "../../note-schema";
import type { Note } from "./model";

/** Renders through the note schema, which rejects unknown nodes and links. */
export function NoteBody({ note }: { note: Pick<Note, "blocks" | "content"> }) {
  const target = useRef<HTMLDivElement>(null);
  const { blocks, content } = note;
  useLayoutEffect(() => {
    const element = target.current!;
    if (!blocks) {
      element.textContent = content;
      return;
    }
    const document = noteSchema.nodeFromJSON(blocks);
    element.replaceChildren(
      DOMSerializer.fromSchema(noteSchema).serializeFragment(document.content),
    );
  }, [blocks, content]);
  if (!blocks && !content)
    return <p className="quiet">La nota è ancora vuota.</p>;
  return <div className={blocks ? "note" : "note prose"} ref={target} />;
}
