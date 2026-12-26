import { useState } from "react";
import { localEventDay } from "../../model";
import { fullDayLabel, sentence, timeLabel } from "../week";
import { useResource, useWorkspace } from "../workspace";
import type { Note } from "./model";
import { NoteBody } from "./note-body";
import { RevisionChanges, type RevisionContent } from "./revision-changes";

type Revision = Pick<Note, "title" | "version" | "updated_at">;
export function NoteVersions({
  path,
  current,
  now,
  restore,
}: {
  path: string;
  /** The version on screen. The list loads again when it changes. */
  current: number;
  /** Reads what the note has at this moment, for the comparison. */
  now: () => RevisionContent;
  restore?: (revision: RevisionContent) => void;
}) {
  const { zone } = useWorkspace();
  const [before, setBefore] = useState<number[]>([]);
  const [chosen, setChosen] = useState<number | null>(null);
  const [compared, setCompared] = useState<RevisionContent | null>(null);
  const from = before.at(-1);
  const { data, error, retry } = useResource<{
    items: Revision[];
    next: number | null;
  }>(path + "/history" + (from ? "?before=" + from : ""), current);
  const revision = useResource<RevisionContent>(
    chosen === null ? null : path + "/versions/" + chosen,
    0,
  );
  if (!data)
    return error === undefined ? (
      <p role="status">Carico le versioni…</p>
    ) : (
      <p className="problem" role="alert">
        Non riesco a caricare le versioni.{" "}
        <button type="button" className="link" onClick={retry}>
          Riprova
        </button>
      </p>
    );
  const earlier = data.items.filter(({ version }) => version !== current);
  return (
    <>
      {!earlier.length && !from && (
        <p className="quiet">Non ci sono versioni precedenti.</p>
      )}
      <ul className="revisions">
        {earlier.map(({ version, title, updated_at }) => (
          <li key={version}>
            <button
              type="button"
              aria-expanded={chosen === version}
              onClick={() => {
                setCompared(null);
                setChosen(chosen === version ? null : version);
              }}
            >
              <strong>
                {sentence(fullDayLabel(localEventDay(updated_at, zone)))}{" "}
                {timeLabel(updated_at, zone)}
              </strong>
              <span>{title}</span>
            </button>
            {chosen === version && (
              <div className="revision">
                {revision.data ? (
                  <>
                    <div
                      className="choices track"
                      role="group"
                      aria-label="Come mostrarla"
                    >
                      <button
                        type="button"
                        aria-pressed={!compared}
                        onClick={() => setCompared(null)}
                      >
                        Testo
                      </button>
                      <button
                        type="button"
                        aria-pressed={compared !== null}
                        onClick={() => setCompared(now())}
                      >
                        Differenze da ora
                      </button>
                    </div>
                    {compared ? (
                      <RevisionChanges before={revision.data} now={compared} />
                    ) : (
                      <NoteBody note={revision.data} />
                    )}
                    {restore && (
                      <div className="actions">
                        <button
                          type="button"
                          className="button"
                          onClick={() => {
                            restore(revision.data!);
                            setChosen(null);
                          }}
                        >
                          Ripristina questa versione
                        </button>
                      </div>
                    )}
                  </>
                ) : (
                  <p role="status">
                    {revision.error === undefined
                      ? "Carico…"
                      : "Questa versione non è disponibile."}
                  </p>
                )}
              </div>
            )}
          </li>
        ))}
      </ul>
      {(from || data.next) && (
        <div className="actions">
          {from && (
            <button
              type="button"
              className="button"
              onClick={() => setBefore(before.slice(0, -1))}
            >
              Più recenti
            </button>
          )}
          {data.next && (
            <button
              type="button"
              className="button"
              onClick={() => setBefore([...before, data.next!])}
            >
              Più vecchie
            </button>
          )}
        </div>
      )}
    </>
  );
}
