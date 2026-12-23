import { useEffect, useState } from "react";
import { claimStatus } from "./expense-claims";
import { ApiError, request } from "./model";
import { FreshLogin } from "./project-team";
import { MonthlyExpenseReport } from "./monthly-expense-report";
import { FinanceBudgets } from "./finance-budgets";
import { FinanceApprovalTiers } from "./finance-approval-tiers";

interface ReportPage {
  items: {
    currency: string;
    status: keyof typeof claimStatus;
    count: string;
    amount: string;
  }[];
  next: string | null;
}

export function ExpenseReport({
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
  const [allowed, setAllowed] = useState(false);
  const [expanded, setExpanded] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    request<{ can_read: boolean }>(path + "/report-access", {
      signal: controller.signal,
    }).then(
      ({ can_read }) => {
        if (!controller.signal.aborted) setAllowed(can_read);
      },
      (error) => {
        if (controller.signal.aborted) return;
        setAllowed(false);
        if (error instanceof ApiError && error.status === 401) expire();
      },
    );
    return () => controller.abort();
  }, [expire, path, refresh]);
  if (!allowed) return null;
  return (
    <section className="card" aria-labelledby="expense-report-title">
      <header className="card-header">
        <h2 id="expense-report-title">Report rimborsi</h2>
        <button
          type="button"
          className="secondary"
          aria-expanded={expanded}
          aria-controls="expense-report-content"
          onClick={() => setExpanded((value) => !value)}
        >
          {expanded ? "Chiudi report" : "Apri report"}
        </button>
      </header>
      <div id="expense-report-content" hidden={!expanded}>
        {expanded && (
          <>
            <ReportContent
              path={path + "/report"}
              expire={expire}
              formatMoney={formatMoney}
              refresh={refresh}
            />
            <MonthlyExpenseReport
              path={path + "/monthly-report"}
              today={today}
              expire={expire}
              formatMoney={formatMoney}
              refresh={refresh}
            />
            <FinanceBudgets
              path={path + "/budgets"}
              today={today}
              expire={expire}
              formatMoney={formatMoney}
            />
            <FinanceApprovalTiers
              path={path + "/approval-tiers"}
              expire={expire}
              formatMoney={formatMoney}
            />
          </>
        )}
      </div>
    </section>
  );
}

function ReportContent({
  path,
  expire,
  formatMoney,
  refresh,
}: {
  path: string;
  expire: () => void;
  formatMoney: (amount: string, currency: string) => string;
  refresh: number;
}) {
  const [data, setData] = useState<ReportPage | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [filters, setFilters] = useState("");
  const [pages, setPages] = useState<string[]>([]);
  const [error, setError] = useState<number | null>(null);
  const [invalid, setInvalid] = useState(false);
  const after = pages.at(-1);
  const next = data?.next;
  useEffect(() => {
    const controller = new AbortController();
    const query = new URLSearchParams(filters);
    if (after) query.set("after", after);
    setData(null);
    setError(null);
    request<ReportPage>(path + "?" + query.toString(), {
      signal: controller.signal,
    }).then(
      (result) => {
        if (!controller.signal.aborted) setData(result);
      },
      (cause) => {
        if (controller.signal.aborted) return;
        const status = cause instanceof ApiError ? cause.status : 500;
        if (status === 401) expire();
        else setError(status);
      },
    );
    return () => controller.abort();
  }, [after, attempt, expire, filters, path, refresh]);

  function retry() {
    setAttempt((current) => current + 1);
  }

  return (
    <div className="expense-report-content">
      <form
        className="expense-filters"
        aria-label="Periodo del report"
        onSubmit={(event) => {
          event.preventDefault();
          const form = new FormData(event.currentTarget);
          const from = String(form.get("from"));
          const to = String(form.get("to"));
          const invalidRange = Boolean(from && to && from > to);
          setInvalid(invalidRange);
          if (invalidRange) return;
          const query = new URLSearchParams();
          if (from) query.set("from", from);
          if (to) query.set("to", to);
          setPages([]);
          setFilters(query.toString());
          retry();
        }}
      >
        <label>
          Data della spesa dal <input type="date" name="from" />
        </label>
        <label>
          Data della spesa al <input type="date" name="to" />
        </label>
        <button className="secondary">Applica periodo</button>
      </form>
      {invalid && <p role="alert">La data finale precede la data iniziale.</p>}
      {!data && error === null && <p role="status">Caricamento del report…</p>}
      {error === 428 && (
        <>
          <FreshLogin
            membership
            newTab
            confirmed={retry}
            description="Conferma l’accesso con autenticazione a più fattori per leggere il report."
          />
          <button type="button" className="secondary" onClick={retry}>
            Ricarica dopo la verifica
          </button>
        </>
      )}
      {error === 403 && (
        <p role="alert">La lettura del report richiede una delega attiva.</p>
      )}
      {error !== null && error !== 403 && error !== 428 && (
        <>
          <p role="alert">Impossibile caricare il report.</p>
          <button type="button" className="secondary" onClick={retry}>
            Riprova
          </button>
        </>
      )}
      {data &&
        (data.items.length ? (
          <div
            className="task-table-scroll"
            role="region"
            aria-label="Rimborsi per stato e valuta"
            tabIndex={0}
          >
            <table>
              <thead>
                <tr>
                  <th scope="col">Valuta</th>
                  <th scope="col">Stato</th>
                  <th scope="col">Richieste</th>
                  <th scope="col">Totale</th>
                </tr>
              </thead>
              <tbody>
                {data.items.map(({ currency, status, count, amount }) => (
                  <tr key={currency + ":" + status}>
                    <td>{currency}</td>
                    <td>{claimStatus[status]}</td>
                    <td>{BigInt(count).toLocaleString("it-IT")}</td>
                    <td>{formatMoney(amount, currency)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="empty">Nessuna richiesta nel periodo.</p>
        ))}
      {(after || next) && (
        <div className="expense-pagination">
          {after && (
            <button
              className="secondary"
              type="button"
              onClick={() => setPages((current) => current.slice(0, -1))}
            >
              Pagina precedente
            </button>
          )}
          {next && (
            <button
              className="secondary"
              type="button"
              onClick={() => setPages((current) => [...current, next])}
            >
              Pagina successiva
            </button>
          )}
        </div>
      )}
    </div>
  );
}
