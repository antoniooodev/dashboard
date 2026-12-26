import { DOMSerializer } from "prosemirror-model";
import { useLayoutEffect, useRef } from "react";
import { noteSchema } from "../../note-schema";
import { t } from "../../text";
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
    return <p className="quiet">{t("The note is still empty.")}</p>;
  return <div className={blocks ? "note" : "note prose"} ref={target} />;
}
