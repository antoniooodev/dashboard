import { t } from "../../text";
import type { Claim } from "../sheets/claim-sheet";
import { AreaObject, ProjectSolid, type ProjectLook } from "../art";
import { dayMonthLabel } from "../week";
import { usePages } from "../pages";
import { useWorkspace } from "../workspace";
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

function ListStatus({
  error,
  retry,
}: {
  error: number | undefined;
  retry: () => void;
}) {
  return error === undefined ? (
    <p role="status" className="loading">
      {t("Loading expenses…")}
    </p>
  ) : (
    <p className="problem" role="alert">
      {t("Couldn’t load the expenses.")}{" "}
      <button type="button" className="link" onClick={retry}>
        {t("Try again")}
      </button>
    </p>
  );
}

function Row({
  sheet,
  title,
  detail,
  place,
  project,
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
  project?: ProjectLook;
  day: string;
  state: ExpenseState;
  /** Waits for the reader's decision. */
  mine: boolean;
  amount: string;
}) {
  const { open } = useWorkspace();
  return (
    <li>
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
        <span className="expense-place">
          {project && <ProjectSolid project={project} />}
          {place}
        </span>
        <time dateTime={day}>{dayMonthLabel(day)}</time>
        <span>
          <span className="expense-state" data-state={mine ? "mine" : state}>
            {mine ? t("Your turn") : t(stateLabels[state])}
          </span>
        </span>
        <span className="expense-amount">{amount}</span>
      </button>
    </li>
  );
}

const Heads = ({ place }: { place: string }) => (
  <div className="expense-heads" aria-hidden="true">
    <span>{t("Expense")}</span>
    <span>{place}</span>
    <span>{t("Date")}</span>
    <span>{t("Status")}</span>
    <span>{t("Amount")}</span>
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
    Page<Expense> & { totals: Total[] },
    Expense
  >(useExpensePath() + (query && "?" + query), ({ items }) => items, "before");
  // New expenses start in euro, so euro totals lead.
  const totals = (data?.totals ?? []).toSorted(
    (a, b) => Number(b.currency === "EUR") - Number(a.currency === "EUR"),
  );
  return (
    <>
      {totals.length > 0 && (
        <dl className="expense-totals" aria-label={t("Totals")}>
          {totals.map(({ currency, amount }) => (
            <div key={currency}>
              <dt className="visually-hidden">{currency}</dt>
              <dd>{formatAmount(amount, currency)}</dd>
            </div>
          ))}
          <div>
            <dt className="visually-hidden">{t("What they count")}</dt>
            <dd className="quiet">
              {state
                ? t(groupLabels[state])
                : filtered
                  ? t("Total of the filtered expenses")
                  : t("Total, including drafts, refused and cancelled ones")}
            </dd>
          </div>
        </dl>
      )}
      {children(totals.map(({ currency }) => currency))}
      {!data ? (
        <ListStatus error={error} retry={retry} />
      ) : !items.length ? (
        <div className="empty">
          <AreaObject name="expenses" />
          <p>
            {filtered || state
              ? t("No expenses with these filters.")
              : t("No expenses in this period.")}
          </p>
        </div>
      ) : (
        <div>
          <Heads place={t("Project")} />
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
                  project={projects.get(expense.project?.id ?? "")}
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
  const { data, error, retry, items, pager } = usePages<Page<Claim>, Claim>(
    useExpensePath() + "/claims",
    ({ items }) => items,
    "before",
  );
  if (!data) return <ListStatus error={error} retry={retry} />;
  if (!items.length)
    return (
      <div className="empty">
        <AreaObject name="expenses" />
        <p>{t("No request is assigned to you.")}</p>
      </div>
    );
  return (
    <>
      <div>
        <Heads place={t("By::author")} />
        <ul className="expenses">
          {items.map((claim) => (
            <Row
              key={claim.id}
              sheet={"claim:" + claim.id}
              title={claim.description}
              detail={claim.category}
              place={claim.owner_name ?? t("Former member")}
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
