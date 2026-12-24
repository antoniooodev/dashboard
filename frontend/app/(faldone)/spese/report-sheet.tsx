import { useState } from "react";
import { ApiError, request } from "../../model";
import { FreshSignIn, Problem, Sheet } from "../sheet";
import { sentence } from "../week";
import { useAction, useResource, useWorkspace } from "../workspace";
import {
  formatAmount,
  groupLabels,
  useExpensePath,
  type ClaimState,
} from "./model";

interface Total {
  currency: string;
  status: ClaimState;
  count: string;
  amount: string;
}
interface Report {
  totals: Total[];
  months: (Total & { month: string })[];
  workspaces: number;
  /** Request that produced the report, repeated by the downloads. */
  query: string;
}
const monthLabel = (month: string) =>
  sentence(
    new Intl.DateTimeFormat("it-IT", {
      month: "long",
      year: "numeric",
      timeZone: "UTC",
    }).format(new Date(month + "-01T00:00:00Z")),
  );

/** Amounts by state for delegates. It never names people or expenses. */
export function ReportSheet() {
  const { id: workspace, today, revision } = useWorkspace();
  const path = useExpensePath();
  const others = useResource<{ id: string; name: string }[]>(
    path + "/monthly-report/workspaces",
    revision,
  );
  const [from, setFrom] = useState(today.slice(0, 7) + "-01");
  const [to, setTo] = useState(today);
  const [include, setInclude] = useState<string[]>([]);
  const [report, setReport] = useState<Report | null>(null);
  // Reading changes nothing, so there is nothing to refresh.
  const { run, busy, problem, fresh, clear } = useAction(() => undefined);
  const messages = {
    400: "Scegli un periodo di un anno al massimo e fino a 11 altri workspace.",
    403: "Per questo report serve una delega attiva in ogni workspace scelto.",
    422: "Il periodo contiene troppi dati. Accorcialo.",
  };
  const choices =
    others.data?.filter((choice) => choice.id !== workspace) ?? [];
  const change = (update: () => void) => {
    setReport(null);
    clear();
    update();
  };

  async function load() {
    const query = new URLSearchParams({
      from,
      to,
      ...(include.length && { include: include.join(",") }),
    }).toString();
    const loaded = await run(async (): Promise<Report> => {
      const monthly = await request<{
        workspace_count: number;
        items: Report["months"];
      }>(`${path}/monthly-report?${query}`);
      const totals: Total[] = [];
      let after: string | null = "";
      while (after !== null) {
        const page: { items: Total[]; next: string | null } = await request(
          `${path}/report?` +
            new URLSearchParams({ from, to, ...(after && { after }) }),
        );
        totals.push(...page.items);
        after = page.next;
      }
      return {
        totals,
        months: monthly.items,
        workspaces: monthly.workspace_count,
        query,
      };
    }, messages);
    if (loaded) setReport(loaded.value);
  }
  async function download(format: "csv" | "xlsx") {
    await run(async () => {
      const response = await fetch(
        `/api/v1/${path}/monthly-report?${report!.query}&format=${format}`,
        { cache: "no-store" },
      );
      if (!response.ok) throw new ApiError(response.status);
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement("a");
      link.href = url;
      link.download = `rimborsi-${from}-${to}.${format}`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }, messages);
  }
  const months = [...new Set(report?.months.map(({ month }) => month))];
  return (
    <Sheet title="Report dei rimborsi" kind="Spese" color="none">
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void load();
        }}
      >
        <p className="quiet">
          Totali delle richieste per data della spesa, senza nomi né singole
          spese.
        </p>
        <div className="when-fields" data-whole>
          <label className="field">
            Dal
            <input
              className="input"
              type="date"
              required
              value={from}
              onChange={({ target }) => change(() => setFrom(target.value))}
            />
          </label>
          <label className="field">
            Al
            <input
              className="input"
              type="date"
              required
              min={from}
              value={to}
              onChange={({ target }) => change(() => setTo(target.value))}
            />
          </label>
        </div>
        {choices.length > 0 && (
          <fieldset className="plain">
            <legend>Aggiungi altri workspace ai mesi</legend>
            {choices.map(({ id, name }) => (
              <label key={id} className="check">
                <input
                  type="checkbox"
                  checked={include.includes(id)}
                  onChange={({ target }) =>
                    change(() =>
                      setInclude(
                        target.checked
                          ? [...include, id]
                          : include.filter((entry) => entry !== id),
                      ),
                    )
                  }
                />
                <span>{name}</span>
              </label>
            ))}
          </fieldset>
        )}
        {fresh && (
          <FreshSignIn
            reason="Per leggere il report serve un accesso recente con doppia verifica."
            confirmed={() => void load()}
          />
        )}
        <Problem>{problem}</Problem>
        <div className="actions">
          <button className="button primary" disabled={busy}>
            {busy ? "Preparo…" : "Prepara il report"}
          </button>
        </div>
      </form>
      {report &&
        (report.months.length || report.totals.length ? (
          <>
            {report.totals.length > 0 && (
              <ReportTable
                caption="In tutto il periodo, in questo workspace"
                rows={report.totals}
              />
            )}
            {months.map((month) => (
              <ReportTable
                key={month}
                caption={
                  monthLabel(month) +
                  (report.workspaces > 1
                    ? `, ${report.workspaces} workspace insieme`
                    : "")
                }
                rows={report.months.filter((row) => row.month === month)}
              />
            ))}
            <div className="actions">
              {(["csv", "xlsx"] as const).map((format) => (
                <button
                  key={format}
                  type="button"
                  className="button"
                  disabled={busy}
                  onClick={() => void download(format)}
                >
                  Scarica i mesi in {format.toUpperCase()}
                </button>
              ))}
            </div>
          </>
        ) : (
          <p role="status">Nessuna richiesta in questo periodo.</p>
        ))}
    </Sheet>
  );
}

function ReportTable({ caption, rows }: { caption: string; rows: Total[] }) {
  return (
    <table className="report">
      <caption>{caption}</caption>
      <thead>
        <tr>
          <th scope="col">Stato</th>
          <th scope="col">Richieste</th>
          <th scope="col">Totale</th>
        </tr>
      </thead>
      <tbody>
        {rows.map(({ currency, status, count, amount }) => (
          <tr key={currency + status}>
            <th scope="row">{groupLabels[status]}</th>
            <td>{BigInt(count).toLocaleString("it-IT")}</td>
            <td>{formatAmount(amount, currency)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
