"use client";

import { useEffect, useRef } from "react";
import NoteBlockEditor from "./note-block-editor";
import { useNoteCollaboration } from "./use-note-collaboration";

export default function NoteCollaboration({
  path,
  expire,
  back,
}: {
  path: string;
  expire: () => void;
  back: () => void;
}) {
  const {
    document,
    message,
    dirty,
    paused,
    conflict,
    invalid,
    edit,
    loadLatest,
  } = useNoteCollaboration(path, expire);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);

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
          onEdit={edit}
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
