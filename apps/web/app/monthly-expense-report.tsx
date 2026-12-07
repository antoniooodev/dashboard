import { useEffect, useRef, useState } from "react";
import { ApiError, request } from "./model";
import { claimStatus } from "./expense-claims";
import { FreshLogin } from "./project-team";

interface MonthlyReport {
  workspace_count: number;
  items: {
    month: string;
    currency: string;
    status: keyof typeof claimStatus;
    count: string;
    amount: string;
  }[];
}
type Workspace = { id: string; name: string };

export function MonthlyExpenseReport({
  path,
  today,
  expire,
  formatMoney,
  refresh,
}: {
  path: string;
  today: string;
  expire: () => void;
  formatMoney: (amount: string, currency: string) => string;
  refresh: number;
}) {
  const open = true;
  const [choices, setChoices] = useState<Workspace[]>([]);
  const [query, setQuery] = useState("");
  const [data, setData] = useState<MonthlyReport | null>(null);
  const [page, setPage] = useState(0);
  const [problem, setProblem] = useState(0);
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const pending = useRef<AbortController | null>(null);

  useEffect(() => {
    if (!open) return;
    const abort = new AbortController();
    setBusy(false);
    setData(null);
    setProblem(0);
    request<Workspace[]>(path + "/workspaces", { signal: abort.signal }).then(
      (workspaces) => {
        if (!abort.signal.aborted)
          setChoices(
            workspaces.filter(
              ({ id }) => !path.startsWith(`workspaces/${id}/`),
            ),
          );
      },
      (reason) => {
        if (abort.signal.aborted) return;
        setChoices([]);
        if (reason instanceof ApiError && reason.status === 401) expire();
        else setProblem(reason instanceof ApiError ? reason.status : 500);
      },
    );
    return () => {
      abort.abort();
      pending.current?.abort();
    };
  }, [open, path, expire, refresh, attempt]);

  async function load(params: string, format?: "csv" | "xlsx") {
    pending.current?.abort();
    const abort = new AbortController();
    pending.current = abort;
    setBusy(true);
    setProblem(0);
    try {
      const url = `${path}?${params}`;
      if (format) {
        const response = await fetch(`/api/v1/${url}&format=${format}`, {
          signal: abort.signal,
          cache: "no-store",
        });
        if (!response.ok) throw new ApiError(response.status);
        const bytes = await response.blob();
        if (abort.signal.aborted) return;
        const object = URL.createObjectURL(bytes);
        const link = document.createElement("a");
        link.href = object;
        link.download = `rimborsi-mensili.${format}`;
        link.click();
        setTimeout(() => URL.revokeObjectURL(object), 1000);
      } else {
        const report = await request<MonthlyReport>(url, {
          signal: abort.signal,
        });
        if (abort.signal.aborted) return;
        setData(report);
        setPage(0);
        setQuery(params);
      }
    } catch (reason) {
      if (abort.signal.aborted) return;
      setData(null);
      if (reason instanceof ApiError && reason.status === 401) expire();
      else setProblem(reason instanceof ApiError ? reason.status : 500);
    } finally {
      if (!abort.signal.aborted) setBusy(false);
    }
  }

  return (
    <section className="monthly-report" aria-labelledby="monthly-report-title">
      <h3 id="monthly-report-title">Report mensile ed esportazione</h3>
      <form
        className="expense-filters"
        onChange={() => setData(null)}
        onSubmit={(event) => {
          event.preventDefault();
          const form = new FormData(event.currentTarget);
          const from = String(form.get("from"));
          const to = String(form.get("to"));
          const includes = form.getAll("include").map(String);
          if (from > to || includes.length > 11) {
            setProblem(400);
            return;
          }
          const params = new URLSearchParams({ from, to });
          if (includes.length > 0) params.set("include", includes.join(","));
          setData(null);
          void load(params.toString());
        }}
      >
        <label>
          Dal
          <input
            name="from"
            type="date"
            required
            defaultValue={today.slice(0, 7) + "-01"}
            disabled={busy}
          />
        </label>
        <label>
          Al
          <input
            name="to"
            type="date"
            required
            defaultValue={today}
            disabled={busy}
          />
        </label>
        {choices.length > 0 && (
          <fieldset disabled={busy}>
            <legend>Altri workspace da includere</legend>
            {choices.map(({ id, name }) => (
              <label key={id}>
                <input type="checkbox" name="include" value={id} />
                {name}
              </label>
            ))}
          </fieldset>
        )}
        <button className="secondary" type="submit" disabled={busy}>
          Genera report mensile
        </button>
      </form>
      {busy && <p role="status">Elaborazione del report…</p>}
      {problem === 428 ? (
        <FreshLogin
          membership
          newTab
          confirmed={() => setProblem(0)}
          description="Conferma l’accesso prima di generare o esportare il report."
        />
      ) : (
        problem !== 0 && (
          <p role="alert">
            {problem === 400 || problem === 422
              ? "Scegli un intervallo entro 366 giorni e includi al massimo 11 altri workspace."
              : problem === 403
                ? "Il report richiede una delega attiva per ogni workspace selezionato."
                : "Report mensile non disponibile."}
          </p>
        )
      )}
      {data && (
        <>
          <p role="status">Workspace inclusi: {data.workspace_count}</p>
          {data.items.length > 0 ? (
            <div
              className="task-table-scroll"
              role="region"
              tabIndex={0}
              aria-label="Rimborsi mensili per stato e valuta"
            >
              <table>
                <thead>
                  <tr>
                    {["Mese", "Valuta", "Stato", "Richieste", "Totale"].map(
                      (label) => (
                        <th key={label} scope="col">
                          {label}
                        </th>
                      ),
                    )}
                  </tr>
                </thead>
                <tbody>
                  {data.items.slice(page * 50, (page + 1) * 50).map((item) => (
                    <tr key={`${item.month}/${item.currency}/${item.status}`}>
                      <td>{item.month}</td>
                      <td>{item.currency}</td>
                      <td>{claimStatus[item.status]}</td>
                      <td>{BigInt(item.count).toLocaleString("it-IT")}</td>
                      <td>{formatMoney(item.amount, item.currency)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="empty">Nessun rimborso nel periodo.</p>
          )}
          {data.items.length > 50 && (
            <div
              className="toolbar"
              role="group"
              aria-label="Pagine del report mensile"
            >
              <button
                type="button"
                className="secondary"
                disabled={page === 0}
                onClick={() => setPage((value) => value - 1)}
              >
                Precedente
              </button>
              <button
                type="button"
                className="secondary"
                disabled={(page + 1) * 50 >= data.items.length}
                onClick={() => setPage((value) => value + 1)}
              >
                Successiva
              </button>
            </div>
          )}
          <div
            className="toolbar"
            role="group"
            aria-label="Esporta report mensile"
          >
            <button
              type="button"
              className="secondary"
              disabled={busy}
              onClick={() => void load(query, "csv")}
            >
              Esporta CSV
            </button>
            <button
              type="button"
              className="secondary"
              disabled={busy}
              onClick={() => void load(query, "xlsx")}
            >
              Esporta XLSX
            </button>
          </div>
        </>
      )}
      {open && problem >= 500 && (
        <button
          className="secondary"
          type="button"
          onClick={() => setAttempt((value) => value + 1)}
        >
          Ricarica workspace
        </button>
      )}
    </section>
  );
}
