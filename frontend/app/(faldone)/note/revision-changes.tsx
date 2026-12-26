import { DOMSerializer } from "prosemirror-model";
import { useLayoutEffect, useMemo, useRef } from "react";
import { noteSchema } from "../../note-schema";
import { t } from "../../text";
import { blockChanges } from "./block-changes";
import { noteBlocks, type Note } from "./model";

export type RevisionContent = Pick<
  Note,
  "title" | "content" | "tags" | "blocks"
>;

/** What an earlier version had, beside what the note has now. */
export function RevisionChanges({
  before,
  now,
}: {
  before: RevisionContent;
  now: RevisionContent;
}) {
  const target = useRef<HTMLDivElement>(null);
  const { changes, earlier, later } = useMemo(() => {
    const [earlier, later] = [before, now].map((note) => {
      const { content } = noteSchema.nodeFromJSON(noteBlocks(note));
      return Array.from({ length: content.childCount }, (_, index) =>
        content.child(index),
      );
    });
    const [first, second] = [earlier, later].map((blocks) =>
      blocks.map((block) => JSON.stringify(block.toJSON())),
    );
    return { changes: blockChanges(first, second), earlier, later };
  }, [before, now]);
  useLayoutEffect(() => {
    const serializer = DOMSerializer.fromSchema(noteSchema);
    target.current!.replaceChildren(
      ...changes.map(({ kind, index }) => {
        const block = (kind === "removed" ? earlier : later)[index];
        const element = document.createElement("div");
        if (kind !== "same") {
          element.dataset.change = kind;
          const label = document.createElement("small");
          label.textContent =
            kind === "removed" ? t("Only then") : t("Only now");
          element.append(label);
        }
        element.append(serializer.serializeNode(block));
        return element;
      }),
    );
  }, [changes, earlier, later]);
  const tags = before.tags.join(", ");
  return (
    <>
      {before.title !== now.title && (
        <p>
          {t("The title was")} <strong>{before.title}</strong>
        </p>
      )}
      {tags !== now.tags.join(", ") && (
        <p>
          {tags ? (
            <>
              {t("The tags were")} <strong>{tags}</strong>
            </>
          ) : (
            t("It had no tags")
          )}
        </p>
      )}
      {changes.every(({ kind }) => kind === "same") && (
        <p className="quiet">{t("The text is the same as the current one.")}</p>
      )}
      <div className="note note-changes" ref={target} />
    </>
  );
}
