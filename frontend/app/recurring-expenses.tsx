import { useEffect, useRef, useState } from "react";
import { ApiError, displayDay, request } from "./model";

type Schedule = {
  id: string;
  kind: "expense" | "subscription";
  frequency: "weekly" | "monthly" | "yearly";
  next_on: string | null;
  stopped_at: string | null;
  amount: string;
  currency: string;
  category: string;
  description: string;
};
type Page = { items: Schedule[]; next: string | null };
const currencyCodes = Intl.supportedValuesOf("currency");
const frequencies = {
  weekly: "Ogni settimana",
  monthly: "Ogni mese",
  yearly: "Ogni anno",
};

export function RecurringExpenses({
  path,
  today,
  categories,
  expire,
  changed,
  formatMoney,
}: {
  path: string;
  today: string;
  categories: string[];
  expire: () => void;
  changed: () => void;
  formatMoney: (amount: string, currency: string) => string;
}) {
  const [data, setData] = useState<Page | null>(null);
  const [creating, setCreating] = useState(false);
  const [pendingStop, setPendingStop] = useState<Schedule | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const draft = useRef<{ key: string; id: string } | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    request<Page>(path, { signal: controller.signal }).then(
      (value) => {
        if (!controller.signal.aborted) setData(value);
      },
      (reason) => {
        if (controller.signal.aborted) return;
        if (reason instanceof ApiError && reason.status === 401) expire();
        else setError("Spese ricorrenti non disponibili.");
      },
    );
    return () => controller.abort();
  }, [path, expire, refresh]);

  async function more(after: string) {
    setBusy(true);
    setError("");
    try {
      const page = await request<Page>(path + "?after=" + after);
      setData((previous) => ({
        items: [...(previous?.items ?? []), ...page.items],
        next: page.next,
      }));
    } catch (reason) {
      if (reason instanceof ApiError && reason.status === 401) expire();
      else setError("Impossibile caricare altre spese ricorrenti.");
    } finally {
      setBusy(false);
    }
  }

  async function save(form: FormData) {
    const payload = JSON.stringify({
      kind: form.get("kind"),
      frequency: form.get("frequency"),
      amount: String(form.get("amount")).trim().replace(",", "."),
      currency: form.get("currency"),
      category: form.get("category"),
      description: form.get("description"),
      first_on: form.get("first_on"),
      ends_on: form.get("ends_on") || null,
    });
    if (draft.current?.key !== payload)
      draft.current = { id: crypto.randomUUID(), key: payload };
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await request(path + "/" + draft.current.id, {
        method: "PUT",
        body: payload,
      });
      draft.current = null;
      setCreating(false);
      setNotice("Programmazione salvata.");
      setRefresh((value) => value + 1);
      changed();
    } catch (reason) {
      if (reason instanceof ApiError && reason.status === 401) expire();
      else if (reason instanceof ApiError && reason.status === 400)
        setError(
          "Controlla date, importo e valuta. Puoi scegliere una prima data entro un anno.",
        );
      else setError("Impossibile salvare la programmazione.");
    } finally {
      setBusy(false);
    }
  }

  async function stop(schedule: Schedule) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await request(path + "/" + schedule.id + "/stop", { method: "PUT" });
      setPendingStop(null);
      setNotice("Programmazione interrotta.");
      setRefresh((value) => value + 1);
    } catch (reason) {
      if (reason instanceof ApiError && reason.status === 401) expire();
      else setError("Impossibile interrompere la programmazione.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <details className="settings-group">
      <summary>Spese ricorrenti e abbonamenti</summary>
      <p>Alle date programmate vengono generate bozze di spesa.</p>
      {!creating && (
        <button
          type="button"
          className="secondary"
          disabled={busy}
          onClick={() => setCreating(true)}
        >
          Nuova programmazione
        </button>
      )}
      {creating && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void save(new FormData(event.currentTarget));
          }}
        >
          <fieldset disabled={busy}>
            <legend>Nuova programmazione</legend>
            <label>
              Tipo
              <select name="kind">
                <option value="expense">Spesa ricorrente</option>
                <option value="subscription">Abbonamento</option>
              </select>
            </label>
            <label>
              Frequenza
              <select name="frequency" defaultValue="monthly">
                {Object.entries(frequencies).map(([value, name]) => (
                  <option key={value} value={value}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Descrizione <input name="description" required maxLength={2000} />
            </label>
            <label>
              Categoria{" "}
              <input
                name="category"
                required
                maxLength={120}
                list="recurring-expense-categories"
              />
            </label>
            <datalist id="recurring-expense-categories">
              {categories.map((name) => (
                <option key={name} value={name} />
              ))}
            </datalist>
            <label>
              Importo{" "}
              <input
                name="amount"
                inputMode="decimal"
                required
                maxLength={23}
              />
            </label>
            <label>
              Valuta
              <select name="currency" defaultValue="EUR">
                {currencyCodes.map((code) => (
                  <option key={code}>{code}</option>
                ))}
              </select>
            </label>
            <label>
              Prima data{" "}
              <input
                name="first_on"
                type="date"
                defaultValue={today}
                min={today}
                required
              />
            </label>
            <label>
              Ultima data <input name="ends_on" type="date" min={today} />
            </label>
            <button type="submit">Salva programmazione</button>
            <button
              type="button"
              className="secondary"
              onClick={() => {
                setCreating(false);
                draft.current = null;
              }}
            >
              Annulla
            </button>
          </fieldset>
        </form>
      )}
      {data && (
        <ul className="list">
          {data.items.map((schedule) => (
            <li className="settings-row" key={schedule.id}>
              <div>
                <strong>{schedule.description}</strong>
                <p>
                  {schedule.kind === "subscription"
                    ? "Abbonamento"
                    : "Spesa ricorrente"}{" "}
                  · {formatMoney(schedule.amount, schedule.currency)}{" "}
                  {schedule.currency} · {frequencies[schedule.frequency]}
                </p>
                <p>
                  {schedule.next_on
                    ? "Prossima spesa " + displayDay(schedule.next_on)
                    : schedule.stopped_at
                      ? "Interrotta"
                      : "Completata"}
                </p>
              </div>
              {schedule.next_on && (
                <button
                  type="button"
                  className="secondary"
                  disabled={busy}
                  aria-label={"Interrompi " + schedule.description}
                  onClick={() => setPendingStop(schedule)}
                >
                  Interrompi
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {data?.next && (
        <button
          type="button"
          className="secondary"
          disabled={busy}
          onClick={() => void more(data.next!)}
        >
          Altre programmazioni
        </button>
      )}
      {pendingStop && (
        <fieldset className="settings-confirm">
          <legend>Interrompere {pendingStop.description}?</legend>
          <button
            type="button"
            className="secondary"
            disabled={busy}
            onClick={() => void stop(pendingStop)}
          >
            Interrompi programmazione
          </button>
          <button
            type="button"
            className="secondary"
            disabled={busy}
            onClick={() => setPendingStop(null)}
          >
            Annulla
          </button>
        </fieldset>
      )}
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
    </details>
  );
}
