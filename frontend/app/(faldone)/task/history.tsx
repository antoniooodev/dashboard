import { useState } from "react";
import { localEventDay, statusLabels, type TaskStatus } from "../../model";
import { SheetStatus } from "../sheet";
import { fullDayLabel, sentence, timeLabel } from "../week";
import { useResource, useWorkspace } from "../workspace";

interface Change {
  version: number;
  kind: "status" | "assignment";
  previous_status: TaskStatus | null;
  status: TaskStatus | null;
  assignee: string | null;
  changed_at: string;
}
const describe = ({ kind, assignee, previous_status, status }: Change) =>
  kind === "assignment"
    ? assignee
      ? "Assegnata a " + assignee
      : "Rimasta senza assegnatario"
    : `Da “${statusLabels[previous_status!]}” a “${statusLabels[status!]}”`;

/** Status and assignment changes, latest first. */
export function TaskHistory({ path }: { path: string }) {
  const { zone, revision } = useWorkspace();
  const [before, setBefore] = useState<number[]>([]);
  const from = before.at(-1);
  const { data, error, retry } = useResource<{
    entries: Change[];
    nextBefore: number | null;
  }>(path + "/history" + (from ? "?before=" + from : ""), revision);
  return (
    <section>
      <h3>Cronologia</h3>
      {!data ? (
        <SheetStatus error={error} retry={retry} />
      ) : data.entries.length ? (
        <ul className="settings-list">
          {data.entries.map((entry) => (
            <li key={entry.version}>
              <div>
                <strong>{describe(entry)}</strong>
                <span>
                  {sentence(
                    fullDayLabel(localEventDay(entry.changed_at, zone)),
                  )}{" "}
                  {timeLabel(entry.changed_at, zone)}
                </span>
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <p className="quiet">Lo stato non è mai cambiato.</p>
      )}
      {data && (from || data.nextBefore) && (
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
          {data.nextBefore && (
            <button
              type="button"
              className="button"
              onClick={() => setBefore([...before, data.nextBefore!])}
            >
              Più vecchie
            </button>
          )}
        </div>
      )}
    </section>
  );
}
