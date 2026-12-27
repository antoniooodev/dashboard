import { useState } from "react";
import { request } from "../../model";
import { decimalMark, msg, t } from "../../text";
import { FreshSignIn, Problem, Sheet } from "../sheet";
import { useAction, useResource, useWorkspace } from "../workspace";
import { parseAmount } from "./amount";
import type { Budgets } from "./budget-panel";
import { invalidAmount } from "./expense-fields";
import {
  formatAmount,
  fractionDigits,
  typedAmount,
  useCategories,
  useExpensePath,
  type Categories,
} from "./model";

const freshReason = msg(
  "For the expense rules, you need a recent sign-in with two-step verification.",
);

/** Categories, budgets and second approvals, for those who hold a delegation. */
export function RulesSheet({ reads }: { reads: boolean }) {
  const categories = useCategories();
  return (
    <Sheet
      place="center"
      title={t("Rules and budgets")}
      kind={t("Expenses")}
      object="expenses"
    >
      {categories.data?.can_manage && (
        <CategoryRules policy={categories.data} />
      )}
      {reads && (
        <>
          <BudgetRules />
          <ApprovalRules />
        </>
      )}
      {!reads && categories.data && !categories.data.can_manage && (
        <p>{t("This needs a delegation that you don’t have now.")}</p>
      )}
    </Sheet>
  );
}

function CategoryRules({ policy }: { policy: Categories }) {
  const { refresh } = useWorkspace();
  const path = useExpensePath() + "/categories";
  // The revision that the reader started from protects newer changes.
  const [draft, setDraft] = useState<{ revision: number; text: string } | null>(
    null,
  );
  const [done, setDone] = useState(false);
  const { run, busy, problem, fresh, clear } = useAction(refresh);
  const original = policy.categories.join("\n");
  const text = draft?.text ?? original;
  async function save() {
    if (!draft) return;
    const saved = await run(
      () =>
        request(path, {
          method: "PUT",
          body: JSON.stringify({
            revision: draft.revision,
            categories: draft.text
              .split("\n")
              .map((line) => line.trim())
              .filter(Boolean),
          }),
        }),
      {
        400: msg(
          "Write up to 40 different categories, of 120 characters at most.",
        ),
        409: msg(
          "Someone else has changed the categories. Copy your list and load the current one again.",
        ),
      },
    );
    if (!saved) return;
    setDraft(null);
    setDone(true);
  }
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <h3>{t("Allowed categories")}</h3>
      <label className="field">
        {t("One per line")}
        <textarea
          className="input"
          rows={6}
          maxLength={4840}
          value={text}
          onChange={({ target }) => {
            setDraft({
              revision: draft?.revision ?? policy.revision,
              text: target.value,
            });
            setDone(false);
          }}
        />
      </label>
      <p className="quiet">
        {t("If the list is empty, everyone writes their own.")}
      </p>
      {fresh && <FreshSignIn reason={t(freshReason)} confirmed={clear} />}
      <Problem>{problem}</Problem>
      {draft && draft.revision !== policy.revision && (
        <p>
          <button type="button" className="link" onClick={() => setDraft(null)}>
            {t("Load the current categories again")}
          </button>
        </p>
      )}
      {done && <p role="status">{t("Categories saved.")}</p>}
      <div className="actions">
        <button className="button" disabled={busy || text === original}>
          {t("Save the categories")}
        </button>
      </div>
    </form>
  );
}

/** Explains why a rule cannot be read, and offers the way to read it. */
function RuleStatus({
  error,
  retry,
}: {
  error: number | undefined;
  retry: () => void;
}) {
  if (error === undefined)
    return (
      <p role="status" className="loading">
        {t("Loading…")}
      </p>
    );
  if (error === 428)
    return <FreshSignIn reason={t(freshReason)} confirmed={retry} />;
  return (
    <p className="problem" role="alert">
      {t("These rules aren’t available now.")}{" "}
      <button type="button" className="link" onClick={retry}>
        {t("Try again")}
      </button>
    </p>
  );
}

function BudgetRules() {
  const { today, revision, refresh } = useWorkspace();
  const path = useExpensePath() + "/budgets";
  const [month, setMonth] = useState(today.slice(0, 7));
  const budgets = useResource<Budgets>(
    /^\d{4}-\d{2}$/.test(month) ? `${path}?month=${month}` : null,
    revision,
  );
  const enforcement = useResource<{
    revision: number;
    enabled: boolean;
    can_manage: boolean;
  }>(path + "/enforcement", revision);
  const [center, setCenter] = useState("");
  const [currency, setCurrency] = useState("");
  const [amount, setAmount] = useState("");
  const [invalid, setInvalid] = useState("");
  const [done, setDone] = useState("");
  const { run, busy, problem, fresh, clear } = useAction(refresh);
  const { data } = budgets;
  const code = center || data?.centers[0]?.code || "";
  const money = currency || data?.currencies[0] || "";
  const current = data?.items.find(
    (item) => item.cost_center_code === code && item.currency === money,
  );
  async function save(next: string | null) {
    setDone("");
    const value =
      next === null
        ? null
        : parseAmount(next, fractionDigits(money), decimalMark());
    setInvalid(next !== null && !value ? t(invalidAmount) : "");
    if (next !== null && !value) return;
    const saved = await run(
      () =>
        request(path, {
          method: "PUT",
          body: JSON.stringify({
            month,
            cost_center_code: code,
            currency: money,
            revision: current?.revision ?? 0,
            amount: value,
          }),
        }),
      { 422: msg("This month already has 100 budgets.") },
    );
    if (!saved) return;
    setAmount("");
    setDone(value ? t("Budget saved.") : t("Budget removed."));
  }
  const block = enforcement.data;
  return (
    <section>
      <h3>{t("Budgets of the month")}</h3>
      {!data ? (
        <RuleStatus error={budgets.error} retry={budgets.retry} />
      ) : !data.can_manage ? (
        <p className="quiet">
          {t("You can read the budgets, but not change them.")}
        </p>
      ) : !data.centers.length || !data.currencies.length ? (
        <p>
          {t(
            "At least one cost center and one allowed currency are needed first.",
          )}
        </p>
      ) : (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void save(amount);
          }}
        >
          <label className="field">
            {t("Month")}
            <input
              className="input"
              type="month"
              required
              placeholder="2027-01"
              pattern="\d{4}-\d{2}"
              value={month}
              onChange={({ target }) => setMonth(target.value)}
            />
          </label>
          <label className="field">
            {t("Cost center")}
            <select
              className="input"
              value={code}
              onChange={({ target }) => setCenter(target.value)}
            >
              {data.centers.map((entry) => (
                <option key={entry.code} value={entry.code}>
                  {entry.name}
                </option>
              ))}
            </select>
          </label>
          <div className="when-fields">
            <label className="field">
              {t("Budget")}
              <input
                className="input"
                inputMode="decimal"
                required
                maxLength={26}
                placeholder={
                  current?.cap
                    ? typedAmount(current.cap, money)
                    : typedAmount("0", money)
                }
                value={amount}
                onChange={({ target }) => setAmount(target.value)}
              />
            </label>
            <label className="field">
              {t("Currency")}
              <select
                className="input"
                value={money}
                onChange={({ target }) => setCurrency(target.value)}
              >
                {data.currencies.map((entry) => (
                  <option key={entry}>{entry}</option>
                ))}
              </select>
            </label>
          </div>
          <p className="quiet">
            {current?.cap
              ? t("It’s now {amount}.", {
                  amount: formatAmount(current.cap, money),
                })
              : t("There is no budget now.")}
          </p>
          <div className="actions">
            <button className="button" disabled={busy}>
              {t("Save the budget")}
            </button>
            {current?.cap && (
              <button
                type="button"
                className="button"
                disabled={busy}
                onClick={() => void save(null)}
              >
                {t("Remove the budget")}
              </button>
            )}
          </div>
        </form>
      )}
      {block?.can_manage && (
        <label className="check">
          <input
            type="checkbox"
            role="switch"
            checked={block.enabled}
            disabled={busy}
            onChange={({ target }) => {
              setDone("");
              void run(() =>
                request(path + "/enforcement", {
                  method: "PUT",
                  body: JSON.stringify({
                    revision: block.revision,
                    enabled: target.checked,
                  }),
                }),
              );
            }}
          />
          <span>{t("Block requests that exceed the budget")}</span>
        </label>
      )}
      {fresh && <FreshSignIn reason={t(freshReason)} confirmed={clear} />}
      <Problem>{invalid || problem}</Problem>
      {done && <p role="status">{done}</p>}
    </section>
  );
}

interface ApprovalPolicy {
  can_manage: boolean;
  approvers: { id: string; name: string }[];
  rules: {
    currency: string;
    revision: number;
    minimum: string | null;
    reviewers: string[];
  }[];
}
type ApprovalRule = ApprovalPolicy["rules"][number];

function ApprovalRules() {
  const { revision } = useWorkspace();
  const { data, error, retry } = useResource<ApprovalPolicy>(
    useExpensePath() + "/approval-tiers",
    revision,
  );
  const [currency, setCurrency] = useState("");
  const rule =
    data?.rules.find((entry) => entry.currency === currency) ?? data?.rules[0];
  return (
    <section>
      <h3>{t("Second approval")}</h3>
      {!data ? (
        <RuleStatus error={error} retry={retry} />
      ) : !rule ? (
        <p>{t("At least one allowed currency is needed first.")}</p>
      ) : (
        <>
          <ul className="settings-list">
            {data.rules.map(({ currency: code, minimum }) => (
              <li key={code}>
                <div>
                  <strong>{code}</strong>
                  <span>
                    {minimum
                      ? t("Two approvals from {amount}", {
                          amount: formatAmount(minimum, code),
                        })
                      : t("One approval is enough")}
                  </span>
                </div>
              </li>
            ))}
          </ul>
          {data.can_manage && (
            <>
              {data.rules.length > 1 && (
                <label className="field">
                  {t("Threshold currency")}
                  <select
                    className="input"
                    value={rule.currency}
                    onChange={({ target }) => setCurrency(target.value)}
                  >
                    {data.rules.map((entry) => (
                      <option key={entry.currency}>{entry.currency}</option>
                    ))}
                  </select>
                </label>
              )}
              <ApprovalForm
                key={rule.currency + rule.revision}
                rule={rule}
                approvers={data.approvers}
              />
            </>
          )}
        </>
      )}
    </section>
  );
}

function ApprovalForm({
  rule,
  approvers,
}: {
  rule: ApprovalRule;
  approvers: ApprovalPolicy["approvers"];
}) {
  const { refresh } = useWorkspace();
  const path = useExpensePath() + "/approval-tiers";
  const [minimum, setMinimum] = useState(
    rule.minimum ? typedAmount(rule.minimum, rule.currency) : "",
  );
  const [reviewers, setReviewers] = useState(rule.reviewers);
  const [invalid, setInvalid] = useState("");
  const { run, busy, problem, fresh, clear } = useAction(refresh);
  async function save(remove: boolean) {
    const value = remove
      ? null
      : parseAmount(minimum, fractionDigits(rule.currency), decimalMark());
    setInvalid(!remove && !value ? t(invalidAmount) : "");
    if (!remove && !value) return;
    await run(
      () =>
        request(path, {
          method: "PUT",
          body: JSON.stringify({
            currency: rule.currency,
            revision: rule.revision,
            minimum: value,
            reviewers: remove ? [] : reviewers,
          }),
        }),
      {
        400: msg(
          "Check the amount and the delegations of the people who approve.",
        ),
      },
    );
  }
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void save(false);
      }}
    >
      <label className="field">
        {t("A second approval is needed from")}
        <input
          className="input"
          inputMode="decimal"
          required
          maxLength={26}
          value={minimum}
          onChange={({ target }) => setMinimum(target.value)}
        />
      </label>
      <fieldset className="plain">
        <legend>{t("Who can give it")}</legend>
        {approvers.length ? (
          approvers.map(({ id, name }) => (
            <label key={id} className="check">
              <input
                type="checkbox"
                checked={reviewers.includes(id)}
                disabled={reviewers.length >= 8 && !reviewers.includes(id)}
                onChange={({ target }) =>
                  setReviewers(
                    target.checked
                      ? [...reviewers, id]
                      : reviewers.filter((entry) => entry !== id),
                  )
                }
              />
              <span>{name}</span>
            </label>
          ))
        ) : (
          <p>{t("No one has a delegation to approve.")}</p>
        )}
      </fieldset>
      <p className="quiet">
        {t(
          "It applies to new requests. The person who gives the second approval is neither the one who spent nor the one who gave the first.",
        )}
      </p>
      {fresh && <FreshSignIn reason={t(freshReason)} confirmed={clear} />}
      <Problem>{invalid || problem}</Problem>
      <div className="actions">
        <button className="button" disabled={busy || !reviewers.length}>
          {t("Save the threshold")}
        </button>
        {rule.minimum && (
          <button
            type="button"
            className="button"
            disabled={busy}
            onClick={() => void save(true)}
          >
            {t("Go back to one approval")}
          </button>
        )}
      </div>
    </form>
  );
}
