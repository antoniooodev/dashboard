import { useState } from "react";
import { request } from "../../model";
import { dateFormat, lowered, msg, numberFormat, t } from "../../text";
import { download } from "../download";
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
    dateFormat({ month: "long", year: "numeric", timeZone: "UTC" }).format(
      new Date(month + "-01T00:00:00Z"),
    ),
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
    400: msg(
      "Choose a period of one year at most and up to 11 other workspaces.",
    ),
    403: msg(
      "For this report, you need an active delegation in each chosen workspace.",
    ),
    422: msg("The period has too much data. Shorten it."),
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
  async function save(format: "csv" | "xlsx") {
    await run(
      () =>
        download(
          `${path}/monthly-report?${report!.query}&format=${format}`,
          `${lowered(t("Reimbursements"))}-${from}-${to}.${format}`,
        ),
      messages,
    );
  }
  const months = [...new Set(report?.months.map(({ month }) => month))];
  return (
    <Sheet
      place="center"
      title={t("Reimbursement report")}
      kind={t("Expenses")}
      object="expenses"
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void load();
        }}
      >
        <p className="quiet">
          {t(
            "Totals of the requests by date of the expense, without names or single expenses.",
          )}
        </p>
        <div className="when-fields" data-whole>
          <label className="field">
            {t("From::day")}
            <input
              className="input"
              type="date"
              required
              value={from}
              onChange={({ target }) => change(() => setFrom(target.value))}
            />
          </label>
          <label className="field">
            {t("To::day")}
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
            <legend>{t("Add other workspaces to the months")}</legend>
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
            reason={t(
              "To read the report, you need a recent sign-in with two-step verification.",
            )}
            confirmed={() => void load()}
          />
        )}
        <Problem>{problem}</Problem>
        <div className="actions">
          <button className="button primary" disabled={busy}>
            {busy ? t("Preparing…") : t("Prepare the report")}
          </button>
        </div>
      </form>
      {report &&
        (report.months.length || report.totals.length ? (
          <>
            {report.totals.length > 0 && (
              <ReportTable
                caption={t("Over the whole period, in this workspace")}
                rows={report.totals}
              />
            )}
            {months.map((month) => (
              <ReportTable
                key={month}
                caption={
                  monthLabel(month) +
                  (report.workspaces > 1
                    ? ", " +
                      t("{count} workspaces together", {
                        count: report.workspaces,
                      })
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
                  onClick={() => void save(format)}
                >
                  {t("Download the months as {format}", {
                    format: format.toUpperCase(),
                  })}
                </button>
              ))}
            </div>
          </>
        ) : (
          <p role="status">{t("No requests in this period.")}</p>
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
          <th scope="col">{t("Status")}</th>
          <th scope="col">{t("Requests")}</th>
          <th scope="col">{t("Total")}</th>
        </tr>
      </thead>
      <tbody>
        {rows.map(({ currency, status, count, amount }) => (
          <tr key={currency + status}>
            <th scope="row">{t(groupLabels[status])}</th>
            <td>{numberFormat().format(BigInt(count))}</td>
            <td>{formatAmount(amount, currency)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
