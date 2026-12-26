import { useState } from "react";
import { request } from "../../model";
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

const freshReason =
  "Per le regole di spesa serve un accesso recente con doppia verifica.";

/** Categories, budgets and second approvals, for those who hold a delegation. */
export function RulesSheet({ reads }: { reads: boolean }) {
  const categories = useCategories();
  return (
    <Sheet title="Regole e budget" kind="Spese" object="expenses">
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
        <p>Qui serve una delega che ora non hai.</p>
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
        400: "Scrivi fino a 40 categorie diverse, di 120 caratteri al massimo.",
        409: "Qualcun altro ha cambiato le categorie. Copia il tuo elenco e ricarica quello attuale.",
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
      <h3>Categorie ammesse</h3>
      <label className="field">
        Una per riga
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
      <p className="quiet">Se l’elenco è vuoto, ognuno scrive la sua.</p>
      {fresh && <FreshSignIn reason={freshReason} confirmed={clear} />}
      <Problem>{problem}</Problem>
      {draft && draft.revision !== policy.revision && (
        <p>
          <button type="button" className="link" onClick={() => setDraft(null)}>
            Ricarica le categorie attuali
          </button>
        </p>
      )}
      {done && <p role="status">Categorie salvate.</p>}
      <div className="actions">
        <button className="button" disabled={busy || text === original}>
          Salva le categorie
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
  if (error === undefined) return <p role="status">Carico…</p>;
  if (error === 428)
    return <FreshSignIn reason={freshReason} confirmed={retry} />;
  return (
    <p className="problem" role="alert">
      Queste regole non sono disponibili ora.{" "}
      <button type="button" className="link" onClick={retry}>
        Riprova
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
      next === null ? null : parseAmount(next, fractionDigits(money));
    setInvalid(next !== null && !value ? invalidAmount : "");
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
      { 422: "Questo mese ha già 100 budget." },
    );
    if (!saved) return;
    setAmount("");
    setDone(value ? "Budget salvato." : "Budget tolto.");
  }
  const block = enforcement.data;
  return (
    <section>
      <h3>Budget del mese</h3>
      {!data ? (
        <RuleStatus error={budgets.error} retry={budgets.retry} />
      ) : !data.can_manage ? (
        <p className="quiet">Puoi leggere i budget, ma non cambiarli.</p>
      ) : !data.centers.length || !data.currencies.length ? (
        <p>Prima servono almeno un centro di costo e una valuta ammessa.</p>
      ) : (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void save(amount);
          }}
        >
          <label className="field">
            Mese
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
            Centro di costo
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
              Budget
              <input
                className="input"
                inputMode="decimal"
                required
                maxLength={26}
                placeholder={
                  current?.cap ? typedAmount(current.cap, money) : "0,00"
                }
                value={amount}
                onChange={({ target }) => setAmount(target.value)}
              />
            </label>
            <label className="field">
              Valuta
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
              ? `Ora è ${formatAmount(current.cap, money)}.`
              : "Ora non c’è un budget."}
          </p>
          <div className="actions">
            <button className="button" disabled={busy}>
              Salva il budget
            </button>
            {current?.cap && (
              <button
                type="button"
                className="button"
                disabled={busy}
                onClick={() => void save(null)}
              >
                Togli il budget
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
          <span>Blocca le richieste che superano il budget</span>
        </label>
      )}
      {fresh && <FreshSignIn reason={freshReason} confirmed={clear} />}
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
      <h3>Seconda approvazione</h3>
      {!data ? (
        <RuleStatus error={error} retry={retry} />
      ) : !rule ? (
        <p>Prima serve almeno una valuta ammessa.</p>
      ) : (
        <>
          <ul className="settings-list">
            {data.rules.map(({ currency: code, minimum }) => (
              <li key={code}>
                <div>
                  <strong>{code}</strong>
                  <span>
                    {minimum
                      ? "Due approvazioni da " + formatAmount(minimum, code)
                      : "Basta un’approvazione"}
                  </span>
                </div>
              </li>
            ))}
          </ul>
          {data.can_manage && (
            <>
              {data.rules.length > 1 && (
                <label className="field">
                  Valuta della soglia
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
      : parseAmount(minimum, fractionDigits(rule.currency));
    setInvalid(!remove && !value ? invalidAmount : "");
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
      { 400: "Controlla l’importo e le deleghe di chi approva." },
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
        Serve una seconda approvazione da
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
        <legend>Chi può darla</legend>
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
          <p>Nessuno ha una delega per approvare.</p>
        )}
      </fieldset>
      <p className="quiet">
        Vale per le nuove richieste. Chi dà la seconda approvazione è diverso da
        chi ha speso e da chi ha dato la prima.
      </p>
      {fresh && <FreshSignIn reason={freshReason} confirmed={clear} />}
      <Problem>{invalid || problem}</Problem>
      <div className="actions">
        <button className="button" disabled={busy || !reviewers.length}>
          Salva la soglia
        </button>
        {rule.minimum && (
          <button
            type="button"
            className="button"
            disabled={busy}
            onClick={() => void save(true)}
          >
            Torna a una sola approvazione
          </button>
        )}
      </div>
    </form>
  );
}
