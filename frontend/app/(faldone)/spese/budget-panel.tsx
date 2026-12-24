import { FreshSignIn } from "../sheet";
import { useResource, useWorkspace } from "../workspace";
import { formatAmount, useExpensePath } from "./model";

export interface Budgets {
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
}

/** What is left for each cost center. Only report delegates can read it. */
export function BudgetPanel({ month, name }: { month: string; name: string }) {
  const { revision, open } = useWorkspace();
  const { data, error, retry } = useResource<Budgets>(
    `${useExpensePath()}/budgets?month=${month}`,
    revision,
  );
  const capped = data?.items.filter(({ cap }) => cap !== null) ?? [];
  return (
    <aside className="budgets" aria-label="Budget per centro di costo">
      <h2>Quanto resta</h2>
      <p>{name}</p>
      {error === 428 ? (
        <FreshSignIn
          reason="Per vedere i budget serve un accesso recente con doppia verifica."
          confirmed={retry}
        />
      ) : !data ? (
        error === undefined ? (
          <p role="status">Carico i budget…</p>
        ) : (
          <p className="problem" role="alert">
            Non riesco a caricare i budget.{" "}
            <button type="button" className="link" onClick={retry}>
              Riprova
            </button>
          </p>
        )
      ) : capped.length ? (
        <ul>
          {capped.map(({ cost_center_code: code, currency, ...item }) => {
            const over = item.remaining?.startsWith("-");
            const share = Number(item.committed) / Number(item.cap);
            return (
              <li key={code + currency}>
                <p>
                  <strong>
                    {data.centers.find((center) => center.code === code)
                      ?.name ?? code}
                  </strong>
                  <strong>
                    {over
                      ? formatAmount(item.remaining!.slice(1), currency) +
                        " in più"
                      : formatAmount(item.remaining ?? "0", currency)}
                  </strong>
                </p>
                <span className="budget-bar" aria-hidden="true">
                  <i
                    style={{
                      width: Math.min(100, Math.max(0, share * 100)) + "%",
                    }}
                  />
                </span>
                <p>
                  {formatAmount(item.committed, currency)} impegnati su{" "}
                  {formatAmount(item.cap!, currency)}
                </p>
              </li>
            );
          })}
        </ul>
      ) : (
        <p>Nessun budget per questo mese.</p>
      )}
      {data?.can_manage && (
        <p>
          <button
            type="button"
            className="link"
            data-opens="rules:budget"
            onClick={() => open("rules:budget")}
          >
            Imposta i budget
          </button>
        </p>
      )}
    </aside>
  );
}
