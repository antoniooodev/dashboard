import { useState } from "react";
import { request } from "../../model";
import { msg, t } from "../../text";
import { usePages } from "../pages";
import { FreshSignIn, Problem, SheetStatus } from "../sheet";
import { fullDayLabel, isDay, sentence } from "../week";
import { useAction, useReceipt, useWorkspace } from "../workspace";
import { DurationField, durationLabel } from "./duration";

interface WorkLog {
  id: string;
  worked_on: string;
  minutes: number;
  own: boolean;
  /** Null for people who left the workspace. */
  author: string | null;
  status: "logged" | "submitted" | "approved" | "rejected";
  can_decide: boolean;
}
interface WorkLogs {
  entries: WorkLog[];
  next: string | null;
  can_log: boolean;
  can_submit: boolean;
  /** Last day that the service accepts. */
  today: string;
}
const states = {
  logged: msg("Recorded"),
  submitted: msg("Waiting for approval"),
  approved: msg("Approved::hours"),
  rejected: msg("Rejected::hours"),
};

/** Time spent on a task. Managers approve the hours sent to them. */
export function TaskHours({
  path,
  estimate,
}: {
  path: string;
  estimate?: number;
}) {
  const { refresh } = useWorkspace();
  const base = path + "/work-logs";
  const { data, items, pager, error, retry } = usePages<WorkLogs, WorkLog>(
    base,
    (page) => page.entries,
    "after",
  );
  const { run, busy, problem, fresh, clear } = useAction(refresh);
  if (!data) return <SheetStatus error={error} retry={retry} />;
  const total = items
    .filter(({ status }) => status !== "rejected")
    .reduce((sum, { minutes }) => sum + minutes, 0);
  const decide = (entry: WorkLog, decision: "approved" | "rejected") =>
    run(
      () =>
        request(`${base}/${entry.id}/decision`, {
          method: "PUT",
          body: JSON.stringify({ decision }),
        }),
      {
        409: msg(
          "These hours have already been decided. The list was loaded again.",
        ),
      },
    );
  return (
    <>
      {total > 0 && (
        <div className="total">
          <p>
            {/* Later pages may hold more hours. */}
            <strong>
              {pager
                ? t("{duration} or more", { duration: durationLabel(total) })
                : durationLabel(total)}
            </strong>{" "}
            <span>
              {estimate
                ? t("of an estimated {duration}", {
                    duration: durationLabel(estimate),
                  })
                : t("in all")}
              {items.some(({ status }) => status === "rejected") &&
                ", " + t("without the rejected hours")}
            </span>
          </p>
          {estimate && (
            <span className="bar" aria-hidden="true">
              <span
                style={{ width: Math.min(100, (total / estimate) * 100) + "%" }}
              />
            </span>
          )}
        </div>
      )}
      {data.can_log && (
        <LogForm base={base} today={data.today} approval={data.can_submit} />
      )}
      <Problem>{problem}</Problem>
      {fresh && <FreshSignIn confirmed={clear} />}
      {items.length > 0 ? (
        <ul className="settings-list" aria-label={t("Recorded hours")}>
          {items.map((entry) => (
            <li key={entry.id} data-waiting={entry.can_decide || undefined}>
              <div>
                <strong>{durationLabel(entry.minutes)}</strong>
                <span>
                  {sentence(fullDayLabel(entry.worked_on))},{" "}
                  {entry.own
                    ? "tu"
                    : (entry.author ?? t("someone who has left"))}
                  . {t(states[entry.status])}
                </span>
              </div>
              {entry.can_decide && (
                <div className="actions">
                  <button
                    type="button"
                    className="button"
                    disabled={busy}
                    onClick={() => void decide(entry, "approved")}
                  >
                    {t("Approve")}
                  </button>
                  <button
                    type="button"
                    className="button"
                    disabled={busy}
                    onClick={() => void decide(entry, "rejected")}
                  >
                    {t("Reject")}
                  </button>
                </div>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="quiet">{t("There are no recorded hours.")}</p>
      )}
      {pager}
    </>
  );
}

function LogForm({
  base,
  today,
  approval,
}: {
  base: string;
  today: string;
  approval: boolean;
}) {
  const { refresh } = useWorkspace();
  const [day, setDay] = useState(today);
  const [minutes, setMinutes] = useState<number | null>(null);
  const [submit, setSubmit] = useState(false);
  const [done, setDone] = useState("");
  const { run, busy, problem } = useAction(refresh);
  const receipt = useReceipt();
  const valid = isDay(day) && day <= today && minutes && minutes <= 1440;
  async function save() {
    setDone("");
    const body = JSON.stringify({
      worked_on: day,
      minutes,
      submit: approval && submit,
    });
    const saved = await run(() =>
      request(base, { method: "POST", headers: receipt(body), body }),
    );
    if (!saved) return;
    // The same hours can be worked twice in one day.
    receipt("");
    setMinutes(null);
    setDone(
      approval && submit
        ? t("Hours sent to the project managers.")
        : t("Hours recorded."),
    );
  }
  return (
    <form
      className="part"
      onSubmit={(event) => {
        event.preventDefault();
        if (valid) void save();
      }}
    >
      <label className="field">
        {t("Day")}
        <input
          className="input"
          type="date"
          required
          max={today}
          value={day}
          onChange={({ target }) => setDay(target.value)}
        />
      </label>
      <DurationField
        legend={t("Time worked")}
        value={minutes}
        change={setMinutes}
        required
      />
      {approval && (
        <label className="check">
          <input
            type="checkbox"
            checked={submit}
            onChange={({ target }) => setSubmit(target.checked)}
          />
          <span>{t("Ask the project managers for approval")}</span>
        </label>
      )}
      {minutes !== null && minutes > 1440 && (
        <p role="status">{t("A day has 24 hours at most.")}</p>
      )}
      <div role="status">{done && <p>{done}</p>}</div>
      <Problem>{problem}</Problem>
      <div className="actions">
        <button className="button primary" disabled={busy || !valid}>
          {t("Record")}
        </button>
      </div>
    </form>
  );
}
