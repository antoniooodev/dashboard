import { useEffect, useState } from "react";
import { request } from "../../model";
import type { Claim } from "../sheets/claim-sheet";
import { dayMonthLabel } from "../week";
import { useResource, useWorkspace } from "../workspace";
import {
  formatAmount,
  groupLabels,
  stateLabels,
  useExpensePath,
  type Expense,
  type ExpenseState,
} from "./model";

interface Page<T> {
  items: T[];
  next: string | null;
}
interface Total {
  currency: string;
  amount: string;
}

/** First page from the server, plus the pages that the reader asked for. */
function usePages<T, P extends Page<T>>(path: string) {
  const { revision } = useWorkspace();
  const first = useResource<P>(path, revision);
  // Later pages belong to one first page and leave with it.
  const [more, setMore] = useState<Page<T> | null>(null);
  const [state, setState] = useState<"" | "busy" | "failed">("");
  useEffect(() => {
    setMore(null);
    setState("");
  }, [first.data]);
  const next = more ? more.next : first.data?.next;
  async function load() {
    if (!next) return;
    setState("busy");
    try {
      const page = await request<Page<T>>(
        path + (path.includes("?") ? "&" : "?") + "before=" + next,
      );
      setMore((previous) => ({
        items: [...(previous?.items ?? []), ...page.items],
        next: page.next,
      }));
      setState("");
    } catch {
      setState("failed");
    }
  }
  return {
    ...first,
    items: [...(first.data?.items ?? []), ...(more?.items ?? [])],
    pager: (next || state === "failed") && (
      <div className="actions">
        <button
          type="button"
          className="button"
          disabled={state === "busy"}
          onClick={() => void load()}
        >
          {state === "busy" ? "Carico…" : "Mostra altre"}
        </button>
        {state === "failed" && (
          <p className="problem" role="alert">
            Non riesco a caricare le altre. Riprova.
          </p>
        )}
      </div>
    ),
  };
}

function ListStatus({
  error,
  retry,
}: {
  error: number | undefined;
  retry: () => void;
}) {
  return error === undefined ? (
    <p role="status">Carico le spese…</p>
  ) : (
    <p className="problem" role="alert">
      Non riesco a caricare le spese.{" "}
      <button type="button" className="link" onClick={retry}>
        Riprova
      </button>
    </p>
  );
}

function Row({
  sheet,
  title,
  detail,
  place,
  color,
  day,
  state,
  mine,
  amount,
}: {
  sheet: string;
  title: string;
  detail: string;
  /** Project for the reader's own expenses, person for the assigned ones. */
  place: string;
  color: string;
  day: string;
  state: ExpenseState;
  /** Waits for the reader's decision. */
  mine: boolean;
  amount: string;
}) {
  const { open } = useWorkspace();
  return (
    <li data-color={color}>
      <button
        type="button"
        className="expense-row"
        data-opens={sheet}
        onClick={() => open(sheet)}
      >
        <span className="expense-text">
          <strong>{title}</strong>
          <span className="quiet">{detail}</span>
        </span>
        <span className="expense-place">{place}</span>
        <time dateTime={day}>{dayMonthLabel(day)}</time>
        <span>
          <span className="expense-state" data-state={mine ? "mine" : state}>
            {mine ? "Tocca a te" : stateLabels[state]}
          </span>
        </span>
        <span className="expense-amount">{amount}</span>
      </button>
    </li>
  );
}

const Heads = ({ place }: { place: string }) => (
  <div className="expense-heads" aria-hidden="true">
    <span>Spesa</span>
    <span>{place}</span>
    <span>Data</span>
    <span>Stato</span>
    <span>Importo</span>
  </div>
);

export function OwnExpenses({
  filters,
  state,
  filtered,
  children,
}: {
  filters: Record<string, string>;
  state: ExpenseState | "";
  /** Something other than the month narrows the list. */
  filtered: boolean;
  /** Filters between the totals and the list. They receive the currencies. */
  children: (currencies: string[]) => React.ReactNode;
}) {
  const { projects } = useWorkspace();
  const query = new URLSearchParams(filters).toString();
  const { data, error, retry, items, pager } = usePages<
    Expense,
    Page<Expense> & { totals: Total[] }
  >(useExpensePath() + (query && "?" + query));
  // New expenses start in euro, so euro totals lead.
  const totals = (data?.totals ?? []).toSorted(
    (a, b) => Number(b.currency === "EUR") - Number(a.currency === "EUR"),
  );
  return (
    <>
      {totals.length > 0 && (
        <dl className="expense-totals" aria-label="Totali">
          {totals.map(({ currency, amount }) => (
            <div key={currency}>
              <dt className="visually-hidden">{currency}</dt>
              <dd>{formatAmount(amount, currency)}</dd>
            </div>
          ))}
          <div>
            <dt className="visually-hidden">Che cosa contano</dt>
            <dd className="quiet">
              {state
                ? groupLabels[state]
                : filtered
                  ? "Totale delle spese filtrate"
                  : "Totale, anche con bozze, rifiutate e annullate"}
            </dd>
          </div>
        </dl>
      )}
      {children(totals.map(({ currency }) => currency))}
      {!data ? (
        <ListStatus error={error} retry={retry} />
      ) : !items.length ? (
        <p className="quiet">
          {filtered || state
            ? "Nessuna spesa con questi filtri."
            : "Nessuna spesa in questo periodo."}
        </p>
      ) : (
        <div>
          <Heads place="Progetto" />
          <ul className="expenses">
            {items.map((expense) => {
              const status = expense.claim?.status ?? "draft";
              return (
                <Row
                  key={expense.id}
                  sheet={(expense.claim ? "claim:" : "expense:") + expense.id}
                  title={expense.description}
                  detail={expense.category}
                  place={expense.project?.name ?? ""}
                  color={
                    projects.get(expense.project?.id ?? "")?.color ?? "none"
                  }
                  day={expense.spent_on}
                  state={status}
                  mine={false}
                  amount={formatAmount(expense.amount, expense.currency)}
                />
              );
            })}
          </ul>
        </div>
      )}
      {pager}
    </>
  );
}

export function AssignedClaims() {
  const { data, error, retry, items, pager } = usePages<Claim, Page<Claim>>(
    useExpensePath() + "/claims",
  );
  if (!data) return <ListStatus error={error} retry={retry} />;
  if (!items.length)
    return <p className="quiet">Nessuna richiesta è assegnata a te.</p>;
  return (
    <>
      <div>
        <Heads place="Di" />
        <ul className="expenses">
          {items.map((claim) => (
            <Row
              key={claim.id}
              sheet={"claim:" + claim.id}
              title={claim.description}
              detail={claim.category}
              place={claim.owner_name ?? "Ex membro"}
              color="none"
              day={claim.spent_on}
              state={claim.status}
              mine={claim.status === "submitted"}
              amount={formatAmount(claim.amount, claim.currency)}
            />
          ))}
        </ul>
      </div>
      {pager}
    </>
  );
}
