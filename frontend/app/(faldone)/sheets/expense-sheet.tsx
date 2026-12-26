"use client";

import { useState } from "react";
import { request } from "../../model";
import { Problem, Sheet, SheetStatus } from "../sheet";
import {
  ExpenseFields,
  expenseBody,
  expenseText,
  invalidAmount,
} from "../spese/expense-fields";
import {
  formatAmount,
  useCategories,
  useClaimOptions,
  useExpensePath,
  type ClaimOptions,
  type Expense,
} from "../spese/model";
import { Receipts, useReceipts } from "../spese/receipts";
import { isDay } from "../week";
import { useAction, useReceipt, useResource, useWorkspace } from "../workspace";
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
    setInvalid(fields ? "" : invalidAmount);
    if (!fields) return;
    const body = JSON.stringify(fields);
    const saved = await run(
      () =>
        request<{ id: string }>(path, {
          method: "POST",
          headers: receipt(body),
          body,
        }),
      { 400: "Controlla data, importo, valuta e progetto." },
    );
    if (saved) created("expense:" + saved.value.id);
  }
  const chosen = projects.get(text.project);
  return (
    <Sheet
      title="Nuova spesa"
      kind={chosen?.name ?? "Spesa"}
      project={chosen}
      object="expenses"
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <ExpenseFields value={text} change={setText} />
        <p className="quiet">
          La vedi solo tu finché non chiedi il rimborso. Dopo il salvataggio
          puoi allegare la ricevuta.
        </p>
        <Problem>{invalid || problem}</Problem>
        <div className="actions">
          <button className="button primary" disabled={busy}>
            Salva la spesa
          </button>
        </div>
      </form>
    </Sheet>
  );
}

/** An expense of the reader: a draft to edit, or the request it became. */
export function ExpenseSheet({ id }: { id: string }) {
  const { projects, revision } = useWorkspace();
  const path = useExpensePath() + "/" + id;
  const { data, error, retry } = useResource<Expense>(path, revision);
  if (data?.claim) return <ClaimSheet id={id} />;
  const project = projects.get(data?.project?.id ?? "");
  return (
    <Sheet
      title={data?.description ?? "Spesa"}
      kind={
        data?.project
          ? data.project.name + ", bozza di spesa"
          : "Bozza di spesa"
      }
      project={project}
      object="expenses"
    >
      {data ? (
        <Draft path={path} latest={data} />
      ) : (
        <SheetStatus error={error} retry={retry} />
      )}
    </Sheet>
  );
}

function Draft({ path, latest }: { path: string; latest: Expense }) {
  const { refresh } = useWorkspace();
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
    setInvalid(fields ? "" : invalidAmount);
    if (!fields) return;
    const result = await run(
      () =>
        request<Expense>(path, {
          method: "PUT",
          body: JSON.stringify({ ...fields, revision: base.revision }),
        }),
      {
        400: "Controlla data, importo, valuta e progetto.",
        409: "La spesa è cambiata altrove mentre la modificavi.",
      },
    );
    if (!result) return;
    setBase(result.value);
    setText(expenseText(result.value));
    setDone(true);
  }
  return (
    <>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <p className="amount">{formatAmount(base.amount, base.currency)}</p>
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
              Carica la versione aggiornata e lascia le mie modifiche
            </button>
          </p>
        )}
        {done && !dirty && <p role="status">Salvata.</p>}
        <div className="actions">
          <button className="button" disabled={busy || !dirty}>
            Salva le modifiche
          </button>
        </div>
      </form>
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
    </>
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
    ? "Qui le richieste di rimborso non sono attive. La spesa resta nel tuo elenco."
    : categories.length > 0 && !categories.includes(expense.category)
      ? "Per chiedere il rimborso scegli una categoria ammessa."
      : policy !== "none" && !options.receipts_available
        ? "Ora non si possono caricare i giustificativi. Riprova più tardi."
        : !approvers.length
          ? "Non c’è ancora nessuno che possa approvare le tue spese."
          : !limit
            ? `I rimborsi in ${expense.currency} non sono previsti.`
            : options.cost_center_required && !centers.length
              ? "Serve un centro di costo, ma non ce ne sono di disponibili."
              : "";
  const missing = dirty
    ? "Prima salva le modifiche."
    : attached.length > ready
      ? "Finisci o togli il caricamento in sospeso."
      : policy === "required" && !ready
        ? "Allega almeno un giustificativo."
        : policy === "none" && ready
          ? "Togli i giustificativi: qui i rimborsi non li prevedono."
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
        422: "Le regole di spesa non consentono questa richiesta. Controlla limite, budget e centro di costo.",
      },
    );
  }
  return (
    <form
      className="submission"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <h3>Chiedi il rimborso</h3>
      {limit?.max_amount && (
        <p>
          Si rimborsano fino a{" "}
          {formatAmount(limit.max_amount, expense.currency)} per spesa.
        </p>
      )}
      <label className="field">
        Chi approva
        <select
          className="input"
          required
          value={chosen}
          onChange={({ target }) => setApprover(target.value)}
        >
          {!chosen && <option value="">Scegli</option>}
          {approvers.map(({ id, name }) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </select>
      </label>
      {centers.length > 0 && (
        <label className="field">
          Centro di costo
          <select
            className="input"
            required={options.cost_center_required}
            value={center}
            onChange={({ target }) => setCenter(target.value)}
          >
            <option value="">
              {options.cost_center_required ? "Scegli" : "Nessuno"}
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
        Dopo l’invio la spesa non si modifica più. Chi approva vede importo,
        descrizione e giustificativi.
      </p>
      {missing && <p role="status">{missing}</p>}
      <Problem>{problem}</Problem>
      <div className="actions">
        <button className="button primary" disabled={busy || Boolean(missing)}>
          Invia la richiesta
        </button>
      </div>
    </form>
  );
}
