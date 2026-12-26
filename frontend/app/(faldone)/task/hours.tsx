import { useState } from "react";
import { request } from "../../model";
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
  logged: "Registrate",
  submitted: "In attesa di approvazione",
  approved: "Approvate",
  rejected: "Respinte",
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
      { 409: "Queste ore sono già state decise. Ho ricaricato l’elenco." },
    );
  return (
    <>
      {total > 0 && (
        <div className="total">
          <p>
            {/* Later pages may hold more hours. */}
            <strong>
              {durationLabel(total)}
              {pager && " o più"}
            </strong>{" "}
            <span>
              {estimate
                ? `su una stima di ${durationLabel(estimate)}`
                : "in tutto"}
              {items.some(({ status }) => status === "rejected") &&
                ", senza le ore respinte"}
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
        <ul className="settings-list" aria-label="Ore registrate">
          {items.map((entry) => (
            <li key={entry.id} data-waiting={entry.can_decide || undefined}>
              <div>
                <strong>{durationLabel(entry.minutes)}</strong>
                <span>
                  {sentence(fullDayLabel(entry.worked_on))},{" "}
                  {entry.own ? "tu" : (entry.author ?? "una persona uscita")}.{" "}
                  {states[entry.status]}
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
                    Approva
                  </button>
                  <button
                    type="button"
                    className="button"
                    disabled={busy}
                    onClick={() => void decide(entry, "rejected")}
                  >
                    Respingi
                  </button>
                </div>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="quiet">Non ci sono ore registrate.</p>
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
        ? "Ore inviate a chi gestisce il progetto."
        : "Ore registrate.",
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
        Giorno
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
        legend="Tempo lavorato"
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
          <span>Chiedi l’approvazione a chi gestisce il progetto</span>
        </label>
      )}
      {minutes !== null && minutes > 1440 && (
        <p role="status">Un giorno ha al massimo 24 ore.</p>
      )}
      <div role="status">{done && <p>{done}</p>}</div>
      <Problem>{problem}</Problem>
      <div className="actions">
        <button className="button primary" disabled={busy || !valid}>
          Registra
        </button>
      </div>
    </form>
  );
}
