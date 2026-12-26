import { useState } from "react";
import { localEventDay } from "../../model";
import { t } from "../../text";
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
      <p role="status" className="loading">
        {t("Loading versions…")}
      </p>
    ) : (
      <p className="problem" role="alert">
        {t("Couldn’t load the versions.")}{" "}
        <button type="button" className="link" onClick={retry}>
          {t("Try again")}
        </button>
      </p>
    );
  const earlier = data.items.filter(({ version }) => version !== current);
  return (
    <>
      {!earlier.length && !from && (
        <p className="quiet">{t("There are no earlier versions.")}</p>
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
                      aria-label={t("How to show it")}
                    >
                      <button
                        type="button"
                        aria-pressed={!compared}
                        onClick={() => setCompared(null)}
                      >
                        {t("Text")}
                      </button>
                      <button
                        type="button"
                        aria-pressed={compared !== null}
                        onClick={() => setCompared(now())}
                      >
                        {t("Differences from now")}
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
                          {t("Restore this version")}
                        </button>
                      </div>
                    )}
                  </>
                ) : (
                  <p role="status">
                    {revision.error === undefined
                      ? t("Loading…")
                      : t("This version isn’t available.")}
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
              {t("Newer")}
            </button>
          )}
          {data.next && (
            <button
              type="button"
              className="button"
              onClick={() => setBefore([...before, data.next!])}
            >
              {t("Older")}
            </button>
          )}
        </div>
      )}
    </>
  );
}
