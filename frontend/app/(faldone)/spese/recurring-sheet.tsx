import { useState } from "react";
import { request } from "../../model";
import { lowered, msg, t } from "../../text";
import { ChoiceField } from "../form-parts";
import { Problem, Sheet, SheetStatus } from "../sheet";
import { fullDayLabel } from "../week";
import { useAction, useResource, useWorkspace } from "../workspace";
import {
  AmountField,
  CategoryField,
  expenseProblem,
  readAmount,
} from "./expense-fields";
import { formatAmount, useExpensePath } from "./model";

interface Schedule {
  id: string;
  kind: "expense" | "subscription";
  frequency: keyof typeof frequencies;
  next_on: string | null;
  stopped_at: string | null;
  amount: string;
  currency: string;
  category: string;
  description: string;
}
interface Page {
  items: Schedule[];
  next: string | null;
}
const frequencies = {
  weekly: msg("Every week"),
  monthly: msg("Every month"),
  yearly: msg("Every year"),
};

/** Schedules that write one private draft on each due date. */
export function RecurringSheet() {
  const { revision, refresh } = useWorkspace();
  const path = useExpensePath() + "/recurring";
  const [after, setAfter] = useState("");
  const { data, error, retry } = useResource<Page>(
    path + (after && "?after=" + after),
    revision,
  );
  const [adding, setAdding] = useState(false);
  const [asked, setAsked] = useState("");
  const [done, setDone] = useState("");
  const { run, busy, problem } = useAction(refresh);
  async function stop(schedule: Schedule) {
    setDone("");
    const stopped = await run(() =>
      request(`${path}/${schedule.id}/stop`, { method: "PUT" }),
    );
    if (!stopped) return;
    setAsked("");
    setDone(
      t("{description} no longer repeats.", {
        description: schedule.description,
      }),
    );
  }
  return (
    <Sheet
      place="center"
      title={t("Repeating expenses")}
      kind={t("Expenses")}
      object="expenses"
    >
      <p className="quiet">
        {t(
          "On each due date you find a draft ready among your expenses. Check it, then ask for reimbursement.",
        )}
      </p>
      {adding ? (
        <ScheduleForm
          path={path}
          close={() => setAdding(false)}
          saved={() => {
            setAdding(false);
            setAfter("");
            setDone(t("Saved.::expense"));
          }}
        />
      ) : (
        <div className="actions">
          <button
            type="button"
            className="button primary"
            onClick={() => {
              setDone("");
              setAdding(true);
            }}
          >
            {t("Add a repeating expense")}
          </button>
        </div>
      )}
      {done && <p role="status">{done}</p>}
      <Problem>{problem}</Problem>
      {!data ? (
        <SheetStatus error={error} retry={retry} />
      ) : data.items.length ? (
        <ul className="settings-list">
          {data.items.map((schedule) => (
            <li key={schedule.id}>
              <div>
                <strong>{schedule.description}</strong>
                <span>
                  {formatAmount(schedule.amount, schedule.currency)},{" "}
                  {lowered(t(frequencies[schedule.frequency]))}
                  {schedule.kind === "subscription" && ", " + t("subscription")}
                </span>
                <span>
                  {schedule.next_on
                    ? t("Next draft {day}", {
                        day: fullDayLabel(schedule.next_on),
                      })
                    : schedule.stopped_at
                      ? t("Stopped")
                      : t("Finished::expense")}
                </span>
              </div>
              {schedule.next_on &&
                (asked === schedule.id ? (
                  <button
                    type="button"
                    className="button primary"
                    disabled={busy}
                    onClick={() => void stop(schedule)}
                  >
                    {t("Confirm: stop")}
                    <span className="visually-hidden">
                      {" " + schedule.description}
                    </span>
                  </button>
                ) : (
                  <button
                    type="button"
                    className="button"
                    onClick={() => setAsked(schedule.id)}
                  >
                    {t("Stop")}
                    <span className="visually-hidden">
                      {" " + schedule.description}
                    </span>
                  </button>
                ))}
            </li>
          ))}
        </ul>
      ) : (
        !adding && <p>{t("There are no repeating expenses yet.")}</p>
      )}
      {(after || data?.next) && (
        <div className="actions">
          {after && (
            <button
              type="button"
              className="button"
              onClick={() => setAfter("")}
            >
              {t("Back to the first ones")}
            </button>
          )}
          {data?.next && (
            <button
              type="button"
              className="button"
              onClick={() => setAfter(data.next!)}
            >
              {t("Show the next ones")}
            </button>
          )}
        </div>
      )}
    </Sheet>
  );
}

function ScheduleForm({
  path,
  close,
  saved,
}: {
  path: string;
  close: () => void;
  saved: () => void;
}) {
  const { today, refresh } = useWorkspace();
  // The identifier stays the same, so a retry never creates a second schedule.
  const [id, setId] = useState(() => crypto.randomUUID());
  const [text, setText] = useState({
    kind: "expense",
    frequency: "monthly",
    description: "",
    amount: "",
    currency: "EUR",
    category: "",
    first_on: today,
    ends_on: "",
  });
  const [invalid, setInvalid] = useState("");
  const { run, busy, problem } = useAction(refresh);
  const change = (next: Partial<typeof text>) => {
    setText({ ...text, ...next });
    setId(crypto.randomUUID());
  };
  async function save() {
    const amount = readAmount(text);
    setInvalid(expenseProblem(text));
    if (expenseProblem(text)) return;
    const result = await run(
      () =>
        request(path + "/" + id, {
          method: "PUT",
          body: JSON.stringify({
            ...text,
            description: text.description.trim(),
            category: text.category.trim(),
            amount,
            ends_on: text.ends_on || null,
          }),
        }),
      {
        400: msg(
          "Check dates, amount and currency. The first date can be within one year.",
        ),
      },
    );
    if (result) saved();
  }
  return (
    <form
      className="part"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <div className="choices track" role="group" aria-label={t("Type")}>
        {[
          ["expense", t("Expense")],
          ["subscription", t("Subscription")],
        ].map(([kind, label]) => (
          <button
            key={kind}
            type="button"
            aria-pressed={text.kind === kind}
            onClick={() => change({ kind })}
          >
            {label}
          </button>
        ))}
      </div>
      <label className="field">
        {t("What it’s for::expense")}
        <input
          className="input"
          required
          maxLength={2000}
          value={text.description}
          onChange={({ target }) => change({ description: target.value })}
        />
      </label>
      <AmountField value={text} change={change} />
      <CategoryField
        value={text.category}
        change={(category) => change({ category })}
      />
      <ChoiceField
        label={t("Repeats")}
        value={text.frequency}
        choices={Object.entries(frequencies).map(
          ([id, name]) => [id, t(name)] as const,
        )}
        change={(frequency) => change({ frequency })}
      />
      <div className="when-fields" data-whole>
        <label className="field">
          {t("From::day")}
          <input
            className="input"
            type="date"
            required
            min={today}
            value={text.first_on}
            onChange={({ target }) => change({ first_on: target.value })}
          />
        </label>
        <label className="field">
          {t("Until, if it ends")}
          <input
            className="input"
            type="date"
            min={text.first_on || today}
            value={text.ends_on}
            onChange={({ target }) => change({ ends_on: target.value })}
          />
        </label>
      </div>
      <Problem>{invalid || problem}</Problem>
      <div className="actions">
        <button className="button primary" disabled={busy}>
          {t("Save")}
        </button>
        <button
          type="button"
          className="button"
          disabled={busy}
          onClick={close}
        >
          {t("Never mind")}
        </button>
      </div>
    </form>
  );
}
