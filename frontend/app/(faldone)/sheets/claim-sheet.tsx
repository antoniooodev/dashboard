"use client";

import { useState } from "react";
import { localEventDay, request } from "../../model";
import { FreshSignIn, Problem, Sheet, SheetStatus } from "../sheet";
import {
  formatAmount,
  stateLabels,
  useExpensePath,
  type ClaimState,
} from "../spese/model";
import { Receipts, useReceipts } from "../spese/receipts";
import { fullDayLabel, nearDayLabel, timeLabel } from "../week";
import { useAction, useReceipt, useResource, useWorkspace } from "../workspace";

export interface Claim {
  id: string;
  revision: number;
  status: ClaimState;
  spent_on: string;
  description: string;
  category: string;
  amount: string;
  currency: string;
  owner_name?: string | null;
  cost_center_code?: string | null;
}
type Action = "approve" | "reject" | "cancel" | "reimburse";
interface ClaimDetail extends Claim {
  owner_id: string;
  approver_name?: string | null;
  approval_stage?: 1 | 2;
  actions?: Action[];
  can_reconcile?: boolean;
  reconciliation?: { paid_on: string; reference: string } | null;
  reopening?: {
    can_reopen: boolean;
    draft_id: string | null;
    has_claim: boolean;
  };
  history: {
    status: ClaimState;
    revision: number;
    actor_id: string;
    reason: string | null;
    occurred_at: string;
    approval_advanced?: true;
  }[];
}

const outcome = {
  submitted: "",
  approved: "Approvata. Ora passa al rimborso.",
  rejected: "Rifiutata. Chi l’ha inviata può correggerla e mandarla di nuovo.",
  cancelled: "Annullata da chi l’ha inviata.",
  reimbursed: "Rimborsata.",
};
const historyLabels: Record<ClaimState, string> = {
  submitted: "Inviata",
  approved: stateLabels.approved,
  rejected: stateLabels.rejected,
  cancelled: stateLabels.cancelled,
  reimbursed: stateLabels.reimbursed,
};

export function ClaimSheet({ id }: { id: string }) {
  const { profile, revision, refresh } = useWorkspace();
  const path = `${useExpensePath()}/${id}`;
  const {
    data: claim,
    error,
    retry,
  } = useResource<ClaimDetail>(path + "/claim", revision);
  const receipts = useReceipts(path);
  const { run, busy, problem, fresh, clear } = useAction(refresh);
  const receipt = useReceipt();
  // After the first of two approvals the request leaves this reader's view.
  const [advanced, setAdvanced] = useState<string | null>(null);

  /** Every change repeats safely and needs the revision on screen. */
  async function send(route: string, method: "POST" | "PUT", fields: object) {
    if (!claim) return null;
    const body = JSON.stringify({ revision: claim.revision, ...fields });
    return run(
      () =>
        request<{ approval_advanced?: true; id: string }>(
          `${path}/claim${route}`,
          { method, headers: receipt(body), body },
        ),
      { 422: "Le regole di spesa del workspace non consentono questa scelta." },
    );
  }
  async function decide(action: Action, reason: string) {
    const saved = await send("", "PUT", { action, reason: reason || null });
    if (claim && saved?.value.approval_advanced) setAdvanced(claim.description);
  }

  const reached = { submitted: 1, rejected: 2, approved: 2, reimbursed: 3 };
  const step =
    claim && claim.status !== "cancelled" ? reached[claim.status] : 1;
  const can = (action: Action) => claim?.actions?.includes(action);
  const own = claim?.owner_id === profile.account_id;
  return (
    <Sheet
      title={advanced ?? claim?.description ?? "Spesa"}
      kind={own ? "Richiesta di rimborso" : "Spesa da rimborsare"}
      object="expenses"
    >
      {advanced !== null ? (
        <p className="when" role="status">
          Primo livello approvato. Ora decide il secondo revisore.
        </p>
      ) : !claim ? (
        <SheetStatus error={error} retry={retry} />
      ) : (
        <>
          <div>
            <div className="receipt">
              <dl className="facts">
                {!own && claim.owner_name && (
                  <>
                    <dt>Richiesta da</dt>
                    <dd>{claim.owner_name}</dd>
                  </>
                )}
                {own && claim.approver_name && (
                  <>
                    <dt>Decide</dt>
                    <dd>{claim.approver_name}</dd>
                  </>
                )}
                {claim.approval_stage && (
                  <>
                    <dt>Approvazione</dt>
                    <dd>{claim.approval_stage} di 2</dd>
                  </>
                )}
                <dt>Data</dt>
                <dd>{fullDayLabel(claim.spent_on)}</dd>
                <dt>Categoria</dt>
                <dd>{claim.category}</dd>
                {claim.cost_center_code && (
                  <>
                    <dt>Centro di costo</dt>
                    <dd>{claim.cost_center_code}</dd>
                  </>
                )}
                {claim.reconciliation && (
                  <>
                    <dt>Pagata</dt>
                    <dd>{fullDayLabel(claim.reconciliation.paid_on)}</dd>
                    <dt>Riferimento</dt>
                    <dd>{claim.reconciliation.reference}</dd>
                  </>
                )}
              </dl>
              <p>
                Totale
                <strong>{formatAmount(claim.amount, claim.currency)}</strong>
              </p>
            </div>
            <ol className="path" aria-label="Percorso">
              {[
                "Inviata",
                claim.status === "rejected" ? "Rifiutata" : "Approvata",
                "Rimborsata",
              ].map((label, index) => (
                <li key={label} data-reached={index < step || undefined}>
                  {label}
                  {index >= step && (
                    <span className="visually-hidden">, non ancora</span>
                  )}
                </li>
              ))}
            </ol>
            {outcome[claim.status] && (
              <p role="status">{outcome[claim.status]}</p>
            )}
          </div>
          <Receipts path={path} receipts={receipts} locked />
          {can("approve") && <Decision busy={busy} decide={decide} />}
          {can("reimburse") && (
            <Reimbursement
              busy={busy}
              pay={(reason) => void decide("reimburse", reason)}
            />
          )}
          {claim.can_reconcile && (
            <Reconciliation
              busy={busy}
              earliest={claim.spent_on}
              save={(fields) => void send("/reconciliation", "PUT", fields)}
            />
          )}
          {can("cancel") && (
            <Withdrawal busy={busy} cancel={() => void decide("cancel", "")} />
          )}
          {claim.reopening && (
            <Reopening
              state={claim.reopening}
              busy={busy}
              reopen={async () =>
                (await send("/reopen", "POST", {}))?.value.id ?? null
              }
            />
          )}
          {fresh && <FreshSignIn confirmed={clear} />}
          <Problem>{problem}</Problem>
          <History claim={claim} />
        </>
      )}
    </Sheet>
  );
}

/** Yellow, because the request waits for the reader. */
function Decision({
  busy,
  decide,
}: {
  busy: boolean;
  decide: (action: Action, reason: string) => Promise<void>;
}) {
  const [reason, setReason] = useState("");
  const blocked = busy || !reason.trim();
  return (
    <form className="decision" onSubmit={(event) => event.preventDefault()}>
      <label className="field">
        Motivazione, resta nello storico
        <input
          className="input"
          value={reason}
          maxLength={1000}
          onChange={(event) => setReason(event.target.value)}
        />
      </label>
      <div className="actions">
        <button
          type="button"
          className="button primary"
          disabled={blocked}
          onClick={() => void decide("approve", reason.trim())}
        >
          Approva
        </button>
        <button
          type="button"
          className="button"
          disabled={blocked}
          onClick={() => void decide("reject", reason.trim())}
        >
          Rifiuta
        </button>
      </div>
    </form>
  );
}

function Reimbursement({
  busy,
  pay,
}: {
  busy: boolean;
  pay: (reason: string) => void;
}) {
  const [reason, setReason] = useState("");
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        pay(reason.trim());
      }}
    >
      <h3>Rimborso</h3>
      <p className="quiet">
        Il pagamento avviene fuori da qui. Registralo quando è stato fatto.
      </p>
      <label className="field">
        Nota sul rimborso, resta nello storico
        <input
          className="input"
          value={reason}
          maxLength={1000}
          required
          onChange={(event) => setReason(event.target.value)}
        />
      </label>
      <div className="actions">
        <button className="button primary" disabled={busy || !reason.trim()}>
          Segna come rimborsata
        </button>
      </div>
    </form>
  );
}

function Reconciliation({
  busy,
  earliest,
  save,
}: {
  busy: boolean;
  earliest: string;
  save: (fields: { paid_on: string; reference: string }) => void;
}) {
  const { today } = useWorkspace();
  const [paid, setPaid] = useState(today);
  const [reference, setReference] = useState("");
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        save({ paid_on: paid, reference: reference.trim() });
      }}
    >
      <h3>Dati del pagamento</h3>
      <p className="quiet">Una volta registrati non si modificano.</p>
      <label className="field">
        Pagata il
        <input
          className="input"
          type="date"
          required
          min={earliest}
          value={paid}
          onChange={(event) => setPaid(event.target.value)}
        />
      </label>
      <label className="field">
        Riferimento del pagamento
        <input
          className="input"
          required
          maxLength={120}
          pattern="[A-Za-z0-9][A-Za-z0-9._\/\-]*"
          title="Lettere, numeri, punto, trattino, barra e trattino basso"
          value={reference}
          onChange={(event) => setReference(event.target.value)}
        />
      </label>
      <div className="actions">
        <button className="button" disabled={busy || !reference.trim()}>
          Registra il pagamento
        </button>
      </div>
    </form>
  );
}

function Withdrawal({ busy, cancel }: { busy: boolean; cancel: () => void }) {
  const [asked, setAsked] = useState(false);
  if (!asked)
    return (
      <div className="actions">
        <button type="button" className="button" onClick={() => setAsked(true)}>
          Annulla la richiesta
        </button>
      </div>
    );
  return (
    <div className="confirm" role="group" aria-label="Annullare la richiesta?">
      <p>La annulli? Chi approva non la vedrà più tra quelle da decidere.</p>
      <div className="actions">
        <button
          type="button"
          className="button primary"
          disabled={busy}
          onClick={cancel}
        >
          Conferma l’annullamento
        </button>
        <button
          type="button"
          className="button"
          disabled={busy}
          onClick={() => setAsked(false)}
        >
          Lasciala inviata
        </button>
      </div>
    </div>
  );
}

function Reopening({
  state,
  busy,
  reopen,
}: {
  state: NonNullable<ClaimDetail["reopening"]>;
  busy: boolean;
  reopen: () => Promise<string | null>;
}) {
  const { open } = useWorkspace();
  const next = state.draft_id;
  if (next)
    return (
      <div className="actions">
        <button
          type="button"
          className="button"
          data-opens={"expense:" + next}
          onClick={() => open("expense:" + next)}
        >
          {state.has_claim ? "Apri la nuova richiesta" : "Apri la nuova bozza"}
        </button>
      </div>
    );
  if (!state.can_reopen) return null;
  return (
    <div>
      <p className="quiet">
        Puoi correggerla in una nuova bozza. Questa richiesta resta com’è, con i
        suoi giustificativi.
      </p>
      <div className="actions">
        <button
          type="button"
          className="button primary"
          disabled={busy}
          onClick={() =>
            void reopen().then((draft) => {
              if (draft) open("expense:" + draft);
            })
          }
        >
          Correggi in una nuova bozza
        </button>
      </div>
    </div>
  );
}

function History({ claim }: { claim: ClaimDetail }) {
  const { zone, today } = useWorkspace();
  return (
    <section>
      <h3>Storico</h3>
      <ol className="trail">
        {claim.history.map((entry) => {
          const actor =
            entry.actor_id === claim.owner_id
              ? claim.owner_name
              : claim.approver_name;
          // With two levels, only the current reviewer has a name here.
          const named = !entry.approval_advanced && actor;
          const moment = nearDayLabel(
            localEventDay(entry.occurred_at, zone),
            today,
          );
          return (
            <li key={entry.revision}>
              <strong>
                {entry.approval_advanced
                  ? "Primo livello approvato"
                  : historyLabels[entry.status]}
              </strong>
              <span>
                {[
                  named,
                  `${named ? moment.toLowerCase() : moment}, ${timeLabel(entry.occurred_at, zone)}`,
                ]
                  .filter(Boolean)
                  .join(", ")}
              </span>
              {entry.reason && <p>{entry.reason}</p>}
            </li>
          );
        })}
      </ol>
    </section>
  );
}
