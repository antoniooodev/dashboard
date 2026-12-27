"use client";

import { useId, useState } from "react";
import { request, type Project } from "../../model";
import { msg, t } from "../../text";
import { Problem, Sheet, SheetStatus } from "../sheet";
import {
  AmountField,
  ExpenseFields,
  expenseBody,
  expenseText,
  expenseProblem,
} from "../spese/expense-fields";
import {
  formatAmount,
  useCategories,
  useClaimOptions,
  useExpensePath,
  type ClaimOptions,
  type Expense,
} from "../spese/model";
import { SavedLines } from "../spese/expense-lines";
import { Receipts, useReceipts } from "../spese/receipts";
import { isDay } from "../week";
import { useAction, useReceipt, useKept, useWorkspace } from "../workspace";
import { ClaimSheet } from "./claim-sheet";

/** A new expense. Its receipts and request follow once it is saved. */
export function NewExpenseSheet({
  project,
  day,
  description = "",
  created,
}: {
  project: string;
  day: string;
  description?: string;
  created: (sheet: string) => void;
}) {
  const { projects, today, refresh } = useWorkspace();
  const path = useExpensePath();
  const form = useId();
  const [text, setText] = useState({
    description,
    spent_on: isDay(day) ? day : today,
    amount: "",
    currency: "EUR",
    category: "",
    project: projects.has(project) ? project : "",
  });
  const [invalid, setInvalid] = useState("");
  const { run, busy, problem } = useAction(refresh);
  const receipt = useReceipt();
  async function save() {
    const fields = expenseBody(text);
    setInvalid(expenseProblem(text));
    if (!fields) return;
    const body = JSON.stringify(fields);
    const saved = await run(
      () =>
        request<{ id: string }>(path, {
          method: "POST",
          headers: receipt(body),
          body,
        }),
      { 400: msg("Check date, amount, currency and project.") },
    );
    if (saved) created("expense:" + saved.value.id);
  }
  const chosen = projects.get(text.project);
  return (
    <Sheet
      title={t("New expense")}
      kind={t("New expense")}
      project={chosen}
      object="expenses"
      field={
        <AmountField
          form={form}
          value={text}
          change={(next) => setText({ ...text, ...next })}
        />
      }
      foot={
        <button form={form} className="button primary" disabled={busy}>
          {t("Save the expense")}
        </button>
      }
    >
      <form
        id={form}
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <ExpenseFields value={text} change={setText} />
        <p className="quiet">
          {t(
            "Only you see it until you ask for reimbursement. After saving, you can attach the receipt.",
          )}
        </p>
        <Problem>{invalid || problem}</Problem>
      </form>
    </Sheet>
  );
}

/** An expense of the reader: a draft to edit, or the request it became. */
export function ExpenseSheet({ id }: { id: string }) {
  const { projects, revision } = useWorkspace();
  const path = useExpensePath() + "/" + id;
  const { data, error, retry } = useKept<Expense>(path, revision);
  if (data?.claim) return <ClaimSheet id={id} />;
  if (!data)
    return (
      <Sheet
        place="center"
        title={t("Expense")}
        kind={t("Expense")}
        object="expenses"
      >
        <SheetStatus error={error} retry={retry} />
      </Sheet>
    );
  return (
    <Draft
      path={path}
      latest={data}
      project={projects.get(data.project?.id ?? "")}
    />
  );
}

function Draft({
  path,
  latest,
  project,
}: {
  path: string;
  latest: Expense;
  project?: Project;
}) {
  const { refresh } = useWorkspace();
  const form = useId();
  const [base, setBase] = useState(latest);
  const saved = expenseText(base);
  const [text, setText] = useState(saved);
  const [invalid, setInvalid] = useState("");
  const [done, setDone] = useState(false);
  const { run, busy, problem } = useAction(refresh);
  const options = useClaimOptions();
  const receipts = useReceipts(path);
  const dirty = JSON.stringify(text) !== JSON.stringify(saved);
  const outdated = latest.revision > base.revision;
  function adopt() {
    setBase(latest);
    setText(expenseText(latest));
  }
  // Typed text is never replaced without asking.
  if (outdated && !dirty) adopt();

  async function save() {
    setDone(false);
    const fields = expenseBody(text, saved);
    setInvalid(expenseProblem(text));
    if (!fields) return;
    const result = await run(
      () =>
        request<Expense>(path, {
          method: "PUT",
          body: JSON.stringify({ ...fields, revision: base.revision }),
        }),
      {
        400: msg("Check date, amount, currency and project."),
        409: msg("The expense changed elsewhere while you were editing it."),
      },
    );
    if (!result) return;
    setBase(result.value);
    setText(expenseText(result.value));
    setDone(true);
  }
  return (
    <Sheet
      place="center"
      title={latest.description}
      kind={
        latest.project
          ? t("{name}, expense draft", { name: latest.project.name })
          : t("Expense draft")
      }
      project={project}
      object="expenses"
      field={
        <AmountField
          form={form}
          value={text}
          change={(next) => {
            setText({ ...text, ...next });
            setDone(false);
          }}
        />
      }
      foot={
        <>
          {done && !dirty && (
            <p role="status" className="apart">
              {t("Saved.::expense")}
            </p>
          )}
          <button form={form} className="button" disabled={busy || !dirty}>
            {t("Save the changes")}
          </button>
        </>
      }
    >
      <form
        id={form}
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <ExpenseFields
          value={text}
          change={(next) => {
            setText(next);
            setDone(false);
          }}
        />
        <Problem>{invalid || problem}</Problem>
        {outdated && (
          <p>
            <button type="button" className="link" onClick={adopt}>
              {t("Load the updated version and drop my changes")}
            </button>
          </p>
        )}
      </form>
      <SavedLines path={path} amount={base.amount} currency={base.currency} />
      <Receipts path={path} receipts={receipts} locked={false} />
      {options.data ? (
        <Submission
          path={path}
          expense={base}
          options={options.data}
          dirty={dirty || outdated}
          attached={receipts.data?.items ?? []}
        />
      ) : (
        <SheetStatus error={options.error} retry={options.retry} />
      )}
    </Sheet>
  );
}

function Submission({
  path,
  expense,
  options,
  dirty,
  attached,
}: {
  path: string;
  expense: Expense;
  options: ClaimOptions;
  dirty: boolean;
  attached: { ready: boolean }[];
}) {
  const { refresh } = useWorkspace();
  const categories = useCategories().data?.categories ?? [];
  const { run, busy, problem } = useAction(refresh);
  const receipt = useReceipt();
  const { approvers, cost_centers: centers, receipt_policy: policy } = options;
  const [approver, setApprover] = useState("");
  const [center, setCenter] = useState("");
  const chosen = approver || (approvers.length === 1 ? approvers[0].id : "");
  const limit = options.limits.find(
    ({ currency }) => currency === expense.currency,
  );
  const ready = attached.filter((item) => item.ready).length;
  const blocked = !options.enabled
    ? t(
        "Reimbursement requests aren’t active here. The expense stays in your list.",
      )
    : categories.length > 0 && !categories.includes(expense.category)
      ? t("To ask for reimbursement, choose an allowed category.")
      : policy !== "none" && !options.receipts_available
        ? t("Receipts can’t be uploaded now. Try again later.")
        : !approvers.length
          ? t("There is no one who can approve your expenses yet.")
          : !limit
            ? t("Reimbursements in {currency} aren’t supported.", {
                currency: expense.currency,
              })
            : options.cost_center_required && !centers.length
              ? t("A cost center is needed, but none is available.")
              : "";
  const missing = dirty
    ? t("Save the changes first.")
    : attached.length > ready
      ? t("Finish or remove the pending upload.")
      : policy === "required" && !ready
        ? t("Attach at least one receipt.")
        : policy === "none" && ready
          ? t("Remove the receipts: reimbursements here don’t use them.")
          : "";
  if (blocked) return <p className="quiet">{blocked}</p>;
  async function submit() {
    const body = JSON.stringify({
      revision: expense.revision,
      approver_id: chosen,
      cost_center_code: center || null,
    });
    await run(
      () =>
        request(path + "/claim", {
          method: "POST",
          headers: receipt(body),
          body,
        }),
      {
        422: msg(
          "The expense rules don’t allow this request. Check limit, budget and cost center.",
        ),
      },
    );
  }
  return (
    <form
      className="part"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <h3>{t("Ask for reimbursement")}</h3>
      {limit?.max_amount && (
        <p>
          {t("Up to {amount} is reimbursed per expense.", {
            amount: formatAmount(limit.max_amount, expense.currency),
          })}
        </p>
      )}
      <label className="field">
        {t("Who approves")}
        <select
          className="input"
          required
          value={chosen}
          onChange={({ target }) => setApprover(target.value)}
        >
          {!chosen && <option value="">{t("Choose")}</option>}
          {approvers.map(({ id, name }) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </select>
      </label>
      {centers.length > 0 && (
        <label className="field">
          {t("Cost center")}
          <select
            className="input"
            required={options.cost_center_required}
            value={center}
            onChange={({ target }) => setCenter(target.value)}
          >
            <option value="">
              {options.cost_center_required ? t("Choose") : t("None")}
            </option>
            {centers.map(({ code, name }) => (
              <option key={code} value={code}>
                {name}, {code}
              </option>
            ))}
          </select>
        </label>
      )}
      <p className="quiet">
        {t(
          "Once sent, the expense can’t be changed. The people who approve see amount, description and receipts.",
        )}
      </p>
      {missing && <p role="status">{missing}</p>}
      <Problem>{problem}</Problem>
      <div className="actions">
        <button className="button primary" disabled={busy || Boolean(missing)}>
          {t("Send the request")}
        </button>
      </div>
    </form>
  );
}
