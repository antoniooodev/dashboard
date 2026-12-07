import { useLayoutEffect, useRef } from "react";
import { DOMSerializer, type Node } from "prosemirror-model";
import { noteSchema } from "../../api/src/note-document";

interface RevisionDocument {
  version: number;
  title: string;
  tags: string[];
  blocks: object | null;
  content: string;
}

function parse(revision: RevisionDocument): Node {
  if (revision.blocks) return noteSchema.nodeFromJSON(revision.blocks);
  return noteSchema.nodes.doc.create(
    null,
    revision.content
      .split("\n")
      .map((line) =>
        noteSchema.nodes.paragraph.create(
          null,
          line ? noteSchema.text(line) : null,
        ),
      ),
  );
}

export default function NoteRevisionDocuments({
  before,
  after,
}: {
  before: RevisionDocument;
  after: RevisionDocument;
}) {
  const previous = useRef<HTMLDivElement>(null);
  const current = useRef<HTMLDivElement>(null);
  const titleChanged = before.title !== after.title;
  const tagsChanged =
    JSON.stringify(before.tags) !== JSON.stringify(after.tags);

  useLayoutEffect(() => {
    const first = parse(before);
    const second = parse(after);
    let prefix = 0;
    let suffix = 0;
    const shared = Math.min(first.childCount, second.childCount);
    while (prefix < shared && first.child(prefix).eq(second.child(prefix)))
      prefix++;
    while (
      suffix < shared - prefix &&
      first
        .child(first.childCount - suffix - 1)
        .eq(second.child(second.childCount - suffix - 1))
    )
      suffix++;

    const serializer = DOMSerializer.fromSchema(noteSchema);
    for (const [target, doc] of [
      [previous.current!, first],
      [current.current!, second],
    ] as const) {
      const fragment = document.createDocumentFragment();
      if (
        !doc.textContent &&
        doc.childCount === 1 &&
        doc.firstChild?.type.name === "paragraph"
      ) {
        fragment.append("Pagina vuota");
      } else {
        doc.forEach((block, _, index) => {
          const element = document.createElement("div");
          if (index >= prefix && index < doc.childCount - suffix) {
            element.dataset.noteChange = doc === first ? "previous" : "current";
            const label = document.createElement("small");
            label.className = "note-change-label";
            label.textContent =
              doc === first ? "Blocco precedente" : "Blocco attuale";
            element.append(label);
          }
          element.append(serializer.serializeNode(block));
          fragment.append(element);
        });
      }
      target.replaceChildren(fragment);
    }
  }, [before, after]);

  return (
    <div className="note-version-comparison">
      {[
        { revision: before, ref: previous, change: "previous" },
        { revision: after, ref: current, change: "current" },
      ].map(({ revision, ref, change }) => (
        <section
          className="card"
          key={revision.version}
          aria-label={`Versione ${revision.version}`}
        >
          <h5>Versione {revision.version}</h5>
          <p data-note-change={titleChanged ? change : undefined}>
            {titleChanged && (
              <small className="note-change-label">Titolo modificato</small>
            )}
            <strong>{revision.title}</strong>
          </p>
          {(revision.tags.length > 0 || tagsChanged) && (
            <p data-note-change={tagsChanged ? change : undefined}>
              {tagsChanged && (
                <small className="note-change-label">Tag modificati</small>
              )}
              {revision.tags.join(", ") || "Nessun tag"}
            </p>
          )}
          <div className="ProseMirror note-revision-content" ref={ref} />
        </section>
      ))}
    </div>
  );
}
