import { useState } from "react";
import { localEventDay, statusLabels, type TaskStatus } from "../../model";
import { t } from "../../text";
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
      ? t("Assigned to {assignee}", { assignee })
      : t("Left without an assignee")
    : t("From “{state}” to “{next}”", {
        state: t(statusLabels[previous_status!]),
        next: t(statusLabels[status!]),
      });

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
      <h3>{t("Timeline")}</h3>
      {!data ? (
        <SheetStatus error={error} retry={retry} />
      ) : data.entries.length ? (
        <ul className="trail">
          {data.entries.map((entry) => (
            <li key={entry.version}>
              <strong>{describe(entry)}</strong>
              <span>
                {sentence(fullDayLabel(localEventDay(entry.changed_at, zone)))}{" "}
                {timeLabel(entry.changed_at, zone)}
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="quiet">{t("The state has never changed.")}</p>
      )}
      {data && (from || data.nextBefore) && (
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
          {data.nextBefore && (
            <button
              type="button"
              className="button"
              onClick={() => setBefore([...before, data.nextBefore!])}
            >
              {t("Older")}
            </button>
          )}
        </div>
      )}
    </section>
  );
}
