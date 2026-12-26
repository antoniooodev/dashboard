import { useState } from "react";
import { request } from "../../model";
import { Problem, Sheet, SheetStatus } from "../sheet";
import { fullDayLabel } from "../week";
import { useAction, useResource, useWorkspace } from "../workspace";
import { invalidAmount, MoneyFields, readAmount } from "./expense-fields";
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
  weekly: "Ogni settimana",
  monthly: "Ogni mese",
  yearly: "Ogni anno",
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
    setDone(`${schedule.description} non si ripete più.`);
  }
  return (
    <Sheet title="Spese che si ripetono" kind="Spese" object="expenses">
      <p className="quiet">
        A ogni scadenza trovi una bozza pronta tra le tue spese. Controllala,
        poi chiedi il rimborso.
      </p>
      {adding ? (
        <ScheduleForm
          path={path}
          close={() => setAdding(false)}
          saved={() => {
            setAdding(false);
            setAfter("");
            setDone("Salvata.");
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
            Aggiungi una spesa che si ripete
          </button>
        </div>
      )}
      {done && <p role="status">{done}</p>}
      <Problem>{problem}</Problem>
      {!data ? (
        <SheetStatus error={error} retry={retry} />
      ) : data.items.length ? (
        <ul className="bookings">
          {data.items.map((schedule) => (
            <li key={schedule.id}>
              <span>
                <strong>{schedule.description}</strong>
                <span>
                  {formatAmount(schedule.amount, schedule.currency)},{" "}
                  {frequencies[schedule.frequency].toLowerCase()}
                  {schedule.kind === "subscription" && ", abbonamento"}
                </span>
                <span className="quiet">
                  {schedule.next_on
                    ? "Prossima bozza " + fullDayLabel(schedule.next_on)
                    : schedule.stopped_at
                      ? "Interrotta"
                      : "Conclusa"}
                </span>
              </span>
              {schedule.next_on &&
                (asked === schedule.id ? (
                  <button
                    type="button"
                    className="button primary"
                    disabled={busy}
                    onClick={() => void stop(schedule)}
                  >
                    Conferma: interrompi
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
                    Interrompi
                    <span className="visually-hidden">
                      {" " + schedule.description}
                    </span>
                  </button>
                ))}
            </li>
          ))}
        </ul>
      ) : (
        !adding && <p>Non ci sono ancora spese che si ripetono.</p>
      )}
      {(after || data?.next) && (
        <div className="actions">
          {after && (
            <button
              type="button"
              className="button"
              onClick={() => setAfter("")}
            >
              Torna alle prime
            </button>
          )}
          {data?.next && (
            <button
              type="button"
              className="button"
              onClick={() => setAfter(data.next!)}
            >
              Mostra le successive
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
    setInvalid(amount ? "" : invalidAmount);
    if (!amount) return;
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
        400: "Controlla date, importo e valuta. La prima data può essere entro un anno.",
      },
    );
    if (result) saved();
  }
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <div className="choices" role="group" aria-label="Tipo">
        {[
          ["expense", "Spesa"],
          ["subscription", "Abbonamento"],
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
        Per cosa
        <input
          className="input"
          required
          maxLength={2000}
          value={text.description}
          onChange={({ target }) => change({ description: target.value })}
        />
      </label>
      <MoneyFields value={text} change={change} />
      <label className="field">
        Si ripete
        <select
          className="input"
          value={text.frequency}
          onChange={({ target }) => change({ frequency: target.value })}
        >
          {Object.entries(frequencies).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </label>
      <div className="when-fields" data-whole>
        <label className="field">
          Dal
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
          Fino al, se finisce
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
          Salva
        </button>
        <button
          type="button"
          className="button"
          disabled={busy}
          onClick={close}
        >
          Lascia perdere
        </button>
      </div>
    </form>
  );
}
