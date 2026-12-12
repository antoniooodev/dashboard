import { useEffect, useState } from "react";
import { ApiError, request } from "./model";
import { FreshLogin } from "./project-team";

type BudgetReport = {
  can_manage: boolean;
  centers: { code: string; name: string }[];
  currencies: string[];
  items: {
    cost_center_code: string;
    currency: string;
    revision: number;
    cap: string | null;
    committed: string;
    remaining: string | null;
  }[];
};

export function FinanceBudgets({
  path,
  today,
  expire,
  formatMoney,
}: {
  path: string;
  today: string;
  expire: () => void;
  formatMoney: (amount: string, currency: string) => string;
}) {
  const [open, setOpen] = useState(false);
  const [month, setMonth] = useState(today.slice(0, 7));
  const [data, setData] = useState<BudgetReport | null>(null);
  const [center, setCenter] = useState("");
  const [currency, setCurrency] = useState("");
  const [amount, setAmount] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [fresh, setFresh] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const selected = data?.items.find(
    (item) => item.cost_center_code === center && item.currency === currency,
  );

  function retry() {
    setFresh(false);
    setRefresh((value) => value + 1);
  }

  useEffect(() => {
    if (!open || !month) return;
    const controller = new AbortController();
    setData(null);
    setError("");
    request<BudgetReport>(path + "?month=" + encodeURIComponent(month), {
      signal: controller.signal,
    }).then(
      (report) => {
        if (!controller.signal.aborted) setData(report);
      },
      (reason) => {
        if (controller.signal.aborted) return;
        if (reason instanceof ApiError && reason.status === 401) expire();
        else if (reason instanceof ApiError && reason.status === 428)
          setFresh(true);
        else setError("Budget non disponibili. Verifica la delega al report.");
      },
    );
    return () => controller.abort();
  }, [open, month, path, refresh, expire]);

  async function save(nextAmount: string | null) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await request(path, {
        method: "PUT",
        body: JSON.stringify({
          month,
          cost_center_code: center,
          currency,
          revision: selected?.revision ?? 0,
          amount: nextAmount,
        }),
      });
      setAmount("");
      setNotice(nextAmount ? "Budget salvato." : "Budget rimosso.");
      retry();
    } catch (reason) {
      if (reason instanceof ApiError && reason.status === 401) expire();
      else if (reason instanceof ApiError && reason.status === 428)
        setFresh(true);
      else if (reason instanceof ApiError && reason.status === 409) {
        retry();
        setError("Il budget è cambiato. Controlla il valore aggiornato.");
      } else
        setError(
          "Impossibile salvare il budget. Controlla importo, valuta e centro di costo.",
        );
    } finally {
      setBusy(false);
    }
  }

  return (
    <details
      className="settings-group"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>Budget mensili</summary>
      <label>
        Mese del budget{" "}
        <input
          type="month"
          value={month}
          disabled={busy}
          onChange={(event) => {
            setMonth(event.target.value);
            setData(null);
            setAmount("");
            setNotice("");
          }}
        />
      </label>
      {data && data.items.some(({ cap }) => cap !== null) && (
        <div
          className="task-table-scroll"
          role="region"
          aria-label="Budget per centro di costo"
          tabIndex={0}
        >
          <table>
            <thead>
              <tr>
                <th>Centro di costo</th>
                <th>Valuta</th>
                <th>Budget</th>
                <th>Impegnato</th>
                <th>Residuo</th>
              </tr>
            </thead>
            <tbody>
              {data.items
                .filter((item) => item.cap !== null)
                .map((item) => (
                  <tr key={item.cost_center_code + item.currency}>
                    <th scope="row">{item.cost_center_code}</th>
                    <td>{item.currency}</td>
                    <td>{formatMoney(item.cap!, item.currency)}</td>
                    <td>{formatMoney(item.committed, item.currency)}</td>
                    <td>
                      {item.remaining?.startsWith("-")
                        ? "-" +
                          formatMoney(item.remaining.slice(1), item.currency)
                        : formatMoney(item.remaining ?? "0", item.currency)}
                    </td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      )}
      {data && !data.items.some(({ cap }) => cap !== null) && (
        <p>Nessun budget per questo mese.</p>
      )}
      {data?.can_manage &&
        data.centers.length > 0 &&
        data.currencies.length > 0 && (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void save(amount.trim().replace(",", "."));
            }}
          >
            <fieldset disabled={busy}>
              <legend>Configura budget</legend>
              <label>
                Centro di costo
                <select
                  value={center}
                  required
                  onChange={(event) => {
                    setCenter(event.target.value);
                    setAmount("");
                  }}
                >
                  <option value="">Seleziona</option>
                  {data.centers.map(({ code, name }) => (
                    <option key={code} value={code}>
                      {name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Valuta
                <select
                  value={currency}
                  required
                  onChange={(event) => {
                    setCurrency(event.target.value);
                    setAmount("");
                  }}
                >
                  <option value="">Seleziona</option>
                  {data.currencies.map((code) => (
                    <option key={code}>{code}</option>
                  ))}
                </select>
              </label>
              <label>
                Importo
                <input
                  inputMode="decimal"
                  maxLength={23}
                  required
                  value={amount}
                  onChange={(event) => setAmount(event.target.value)}
                />
              </label>
              <button type="submit">Salva budget</button>
              {selected?.cap && (
                <button
                  type="button"
                  className="secondary"
                  onClick={() => void save(null)}
                >
                  Rimuovi budget
                </button>
              )}
            </fieldset>
          </form>
        )}
      {fresh && (
        <>
          <FreshLogin
            membership
            newTab
            description="Conferma l’accesso per consultare i budget."
            confirmed={retry}
          />
          <button type="button" className="secondary" onClick={retry}>
            Ricarica dopo la conferma
          </button>
        </>
      )}
      {notice && <p role="status">{notice}</p>}
      {error && <p role="alert">{error}</p>}
    </details>
  );
}
