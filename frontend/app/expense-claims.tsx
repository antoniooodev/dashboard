"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronRight, X } from "./icons";
import { ApiError, request } from "./model";
import { FreshLogin } from "./project-team";
import { ExpenseReceipts } from "./expense-receipts";

export const claimStatus = {
  submitted: "Inviata",
  approved: "Approvata",
  rejected: "Rifiutata",
  cancelled: "Annullata",
  reimbursed: "Rimborsata",
};

const actionLabels = {
  approve: "Approva",
  reject: "Rifiuta",
  cancel: "Annulla richiesta",
  reimburse: "Segna come rimborsata",
};
type ClaimAction = keyof typeof actionLabels;
type FormatMoney = (amount: string, currency: string) => string;
export interface ClaimSummary {
  status: keyof typeof claimStatus;
  revision: number;
}
interface ExpenseForClaim {
  id: string;
  revision: number;
  spent_on: string;
  description: string;
  category: string;
  amount: string;
  currency: string;
}
interface ClaimListItem extends ExpenseForClaim, ClaimSummary {
  owner_name?: string | null;
  approval_stage?: 1 | 2;
}
interface ClaimDetail extends ClaimListItem {
  owner_id: string;
  approver_id: string;
  cost_center_code: string | null;
  approver_name?: string | null;
  actions?: ClaimAction[];
  can_reconcile?: boolean;
  reconciliation?: { paid_on: string; reference: string } | null;
  reopening?: {
    can_reopen: boolean;
    draft_id: string | null;
    has_claim: boolean;
  };
  history: {
    status: keyof typeof claimStatus;
    revision: number;
    actor_id: string;
    reason: string | null;
    occurred_at: string;
    approval_advanced?: true;
  }[];
}
export interface ClaimOptions {
  enabled: boolean;
  can_review: boolean;
  receipt_policy: "none" | "optional" | "required" | null;
  receipts_available?: boolean;
  cost_center_required: boolean;
  approvers: { id: string; name: string }[];
  cost_centers: { code: string; name: string }[];
  limits: { currency: string; max_amount: string | null }[];
}
export type ClaimTarget =
  { kind: "draft"; draft: ExpenseForClaim } | { kind: "claim"; id: string };

const claimDate = new Intl.DateTimeFormat("it-IT", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "UTC",
});
const expenseDate = new Intl.DateTimeFormat("it-IT", {
  dateStyle: "medium",
  timeZone: "UTC",
});

export function ExpenseApprovalQueue({
  path,
  revision,
  formatMoney,
  open,
  expire,
}: {
  path: string;
  revision: number;
  formatMoney: FormatMoney;
  open: (id: string) => void;
  expire: () => void;
}) {
  const [data, setData] = useState<{
    items: ClaimListItem[];
    next: string | null;
  } | null>(null);
  const [previous, setPrevious] = useState<string[]>([]);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const before = previous.at(-1);
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    const controller = new AbortController();
    setError("");
    setData(null);
    request<{ items: ClaimListItem[]; next: string | null }>(
      path +
        "/claims" +
        (before ? "?before=" + encodeURIComponent(before) : ""),
      { signal: controller.signal },
    ).then(
      (result) => {
        if (!controller.signal.aborted) setData(result);
      },
      (cause) => {
        if (controller.signal.aborted) return;
        if (cause instanceof ApiError && cause.status === 401) expire();
        else setError("Richieste assegnate non disponibili.");
      },
    );
    return () => controller.abort();
  }, [before, expire, path, retry, revision]);

  return (
    <section className="card" aria-labelledby="expense-approval-title">
      <h2 id="expense-approval-title" ref={heading} tabIndex={-1}>
        Richieste assegnate
      </h2>
      {!data && !error && <p role="status">Caricamento richieste…</p>}
      {error && (
        <>
          <p role="alert">{error}</p>
          <button
            className="secondary"
            onClick={() => setRetry((value) => value + 1)}
          >
            Riprova
          </button>
        </>
      )}
      {data &&
        (data.items.length ? (
          <ul className="list">
            {data.items.map((claim) => (
              <li key={claim.id}>
                <button
                  type="button"
                  className="agenda-row"
                  onClick={() => open(claim.id)}
                >
                  <span className="row-body">
                    <strong>{claim.description}</strong>
                    <small>
                      {claimStatus[claim.status]} · {claim.category}
                      {claim.owner_name && " · " + claim.owner_name}
                    </small>
                  </span>
                  <span className="expense-amount">
                    {formatMoney(claim.amount, claim.currency)} {claim.currency}
                  </span>
                  <ChevronRight size={16} aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="empty">Nessuna richiesta assegnata.</p>
        ))}
      {(before || data?.next) && (
        <div className="expense-pagination">
          {before && (
            <button
              className="secondary"
              onClick={() => {
                setPrevious((value) => value.slice(0, -1));
                heading.current?.focus();
              }}
            >
              Pagina precedente
            </button>
          )}
          {data?.next && (
            <button
              className="secondary"
              onClick={() => {
                setPrevious((value) => [...value, data.next!]);
                heading.current?.focus();
              }}
            >
              Pagina successiva
            </button>
          )}
        </div>
      )}
    </section>
  );
}

export function ExpenseClaimDialog({
  target,
  options,
  categories,
  path,
  formatMoney,
  expire,
  close,
  changed,
  openSuccessor,
}: {
  target: ClaimTarget;
  options: ClaimOptions | null;
  categories: string[];
  path: string;
  formatMoney: FormatMoney;
  expire: () => void;
  close: () => void;
  changed: (notice: string) => void;
  openSuccessor: (value: { id: string; has_claim: boolean }) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const reasonField = useRef<HTMLTextAreaElement>(null);
  const controls = useRef<HTMLDivElement>(null);
  const active = useRef<AbortController>(null);
  const receipt = useRef<{ body: string; key: string } | null>(null);
  const reopenKey = useRef<string | null>(null);
  const reopenTrigger = useRef<HTMLButtonElement>(null);
  const reopenConfirm = useRef<HTMLButtonElement>(null);
  const [claim, setClaim] = useState<ClaimDetail | null>(null);
  const [action, setAction] = useState<ClaimAction | null>(null);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(target.kind === "claim");
  const [error, setError] = useState("");
  const [fresh, setFresh] = useState(false);
  const [notice, setNotice] = useState("");
  const [confirmReopen, setConfirmReopen] = useState(false);
  const [receipts, setReceipts] = useState({
    ready: 0,
    pending: 0,
    busy: false,
  });
  const draft = target.kind === "draft" ? target.draft : null;
  const id = target.kind === "draft" ? target.draft.id : target.id;
  const detail = path + "/" + id + "/claim";
  const expense = claim ?? draft;

  const load = useCallback(async () => {
    const signal = active.current?.signal;
    if (!signal) return;
    setLoading(true);
    setError("");
    try {
      const result = await request<ClaimDetail>(detail, { signal });
      if (!signal.aborted) {
        setClaim(result);
        setAction(null);
        setFresh(false);
        setConfirmReopen(false);
        reopenKey.current = null;
      }
    } catch (cause) {
      if (signal.aborted) return;
      setClaim(null);
      if (cause instanceof ApiError && cause.status === 401) expire();
      else setError("Richiesta non disponibile.");
    } finally {
      if (!signal.aborted) setLoading(false);
    }
  }, [detail, expire]);

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    heading.current?.focus();
    const controller = new AbortController();
    active.current = controller;
    if (target.kind === "claim") void load();
    return () => {
      controller.abort();
      element?.close();
    };
  }, [load, target.kind]);

  useEffect(() => {
    if (action) reasonField.current?.focus();
  }, [action]);

  useEffect(() => {
    if (confirmReopen) reopenConfirm.current?.focus();
  }, [confirmReopen]);

  async function reopen() {
    const signal = active.current?.signal;
    if (!signal || busy || !claim?.reopening?.can_reopen) return;
    reopenKey.current ??= crypto.randomUUID();
    setBusy(true);
    setError("");
    try {
      const draft = await request<{ id: string; has_claim: boolean }>(
        detail + "/reopen",
        {
          method: "POST",
          headers: { "Idempotency-Key": reopenKey.current },
          body: JSON.stringify({ revision: claim.revision }),
          signal,
        },
      );
      if (!signal.aborted) openSuccessor(draft);
    } catch (cause) {
      if (signal.aborted) return;
      const status = cause instanceof ApiError ? cause.status : 0;
      if (status === 401) expire();
      else if (status === 409)
        setError(
          "La richiesta è cambiata. Ricaricala per vedere se esiste già una nuova bozza.",
        );
      else if (status === 422)
        setError(
          "La policy attuale non consente di riaprire questa richiesta.",
        );
      else if (status === 403 || status === 404) {
        setClaim(null);
        setError("Richiesta non disponibile con i permessi correnti.");
      } else setError("Impossibile creare la nuova bozza. Riprova.");
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }

  async function save(
    method: "POST" | "PUT",
    payload: object,
    reconciliation = false,
  ) {
    const signal = active.current?.signal;
    if (!signal || busy) return;
    const body = JSON.stringify(payload);
    if (receipt.current?.body !== body)
      receipt.current = { body, key: crypto.randomUUID() };
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const result = await request<
        ClaimDetail | { approval_advanced: true; revision: number }
      >(detail + (reconciliation ? "/reconciliation" : ""), {
        method,
        body,
        headers: { "Idempotency-Key": receipt.current.key },
        signal,
      });
      if (signal.aborted) return;
      if ("approval_advanced" in result) {
        setClaim(null);
        const message =
          "Primo livello approvato. La richiesta è passata al secondo revisore.";
        changed(message);
        close();
        return;
      }
      setClaim(result);
      setAction(null);
      setFresh(false);
      const message = reconciliation
        ? "Rimborso riconciliato."
        : method === "POST"
          ? "Richiesta di rimborso inviata."
          : "Richiesta aggiornata.";
      setNotice(message);
      changed(message);
      heading.current?.focus();
    } catch (cause) {
      if (signal.aborted) return;
      const status = cause instanceof ApiError ? cause.status : 0;
      if (status === 401) expire();
      else if (status === 428) setFresh(true);
      else if (status === 409) {
        setError(
          claim
            ? "La richiesta è cambiata. Ricaricala prima di continuare."
            : "La bozza è cambiata. Chiudi e riapri la richiesta.",
        );
        if (!claim) changed("");
      } else if (reconciliation && status === 400) {
        setError("Verifica la data del pagamento e il riferimento.");
      } else if (status === 422) {
        setError(
          "La policy attuale non consente questa operazione. Verifica i dati selezionati.",
        );
      } else if (status === 403 || status === 404) {
        setClaim(null);
        setError("Richiesta non disponibile con i permessi correnti.");
      } else {
        setError("Impossibile salvare la richiesta. Riprova.");
      }
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }

  const currencyRule = options?.limits.find(
    ({ currency }) => currency === draft?.currency,
  );
  const submissionBlocked = !options?.enabled
    ? "Le richieste di rimborso non sono attive in questo workspace."
    : draft && categories.length > 0 && !categories.includes(draft.category)
      ? "Modifica la bozza e scegli una categoria ammessa per il rimborso."
      : options.receipt_policy !== "none" && !options.receipts_available
        ? "Il caricamento dei giustificativi è al momento non disponibile."
        : !options.approvers.length
          ? "Non ci sono approvatori disponibili."
          : !currencyRule
            ? "La valuta di questa bozza non è prevista dalla policy."
            : options.cost_center_required && !options.cost_centers.length
              ? "Non ci sono centri di costo disponibili."
              : "";
  const editing = draft && !claim;
  const requireReceipt = editing && options?.receipt_policy === "required";
  const removeReceipts =
    editing && options?.receipt_policy === "none" && receipts.ready > 0;

  return (
    <dialog
      className="expense-editor"
      ref={dialog}
      aria-labelledby="expense-claim-title"
      onCancel={(event) => {
        event.preventDefault();
        if (!busy && !receipts.busy) close();
      }}
    >
      <div className="dialog-inner">
        <header>
          <h2 id="expense-claim-title" ref={heading} tabIndex={-1}>
            Richiesta di rimborso
          </h2>
          <button
            type="button"
            className="icon-btn"
            aria-label="Chiudi"
            onClick={close}
            disabled={busy || receipts.busy}
          >
            <X size={19} aria-hidden="true" />
          </button>
        </header>
        {notice && <p role="status">{notice}</p>}
        {error && <p role="alert">{error}</p>}
        {loading && <p role="status">Caricamento richiesta…</p>}
        {error && target.kind === "claim" && (
          <button
            type="button"
            className="secondary"
            onClick={() => void load()}
            disabled={busy || loading}
          >
            Ricarica richiesta
          </button>
        )}
        {expense && (
          <div className="expense-claim-overview">
            <h3>{expense.description}</h3>
            <p>
              {formatMoney(expense.amount, expense.currency)} {expense.currency}{" "}
              · {expense.category}
            </p>
            <p>
              Data della spesa ·{" "}
              <time dateTime={expense.spent_on}>
                {expenseDate.format(new Date(expense.spent_on + "T00:00:00Z"))}
              </time>
            </p>
            {claim && <p>{claimStatus[claim.status]}</p>}
            {claim?.approval_stage && (
              <p>Livello di approvazione {claim.approval_stage} di 2</p>
            )}
            {claim?.owner_name && <p>Richiedente · {claim.owner_name}</p>}
            {claim?.cost_center_code && (
              <p>Centro di costo · {claim.cost_center_code}</p>
            )}
            {claim?.approver_name && <p>Approvatore · {claim.approver_name}</p>}
          </div>
        )}
        {(claim || (editing && options?.enabled)) && (
          <ExpenseReceipts
            path={path + "/" + id}
            locked={Boolean(claim)}
            disabled={busy}
            expire={expire}
            changed={setReceipts}
          />
        )}
        {editing &&
          (submissionBlocked ? (
            <p>{submissionBlocked}</p>
          ) : (
            options && (
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  const form = new FormData(event.currentTarget);
                  void save("POST", {
                    revision: draft.revision,
                    approver_id: form.get("approver_id"),
                    cost_center_code: form.get("cost_center_code") || null,
                  });
                }}
              >
                {currencyRule?.max_amount && (
                  <p>
                    Limite per spesa ·{" "}
                    {formatMoney(currencyRule.max_amount, draft.currency)}{" "}
                    {draft.currency}
                  </p>
                )}
                <label>
                  Approvatore
                  <select
                    name="approver_id"
                    defaultValue=""
                    required
                    disabled={busy}
                  >
                    <option value="" disabled>
                      Scegli un approvatore
                    </option>
                    {options.approvers.map(({ id, name }) => (
                      <option value={id} key={id}>
                        {name}
                      </option>
                    ))}
                  </select>
                </label>
                {options.cost_centers.length > 0 && (
                  <label>
                    Centro di costo
                    <select
                      name="cost_center_code"
                      defaultValue=""
                      required={options.cost_center_required}
                      disabled={busy}
                    >
                      <option value="">
                        {options.cost_center_required
                          ? "Scegli un centro di costo"
                          : "Nessun centro di costo"}
                      </option>
                      {options.cost_centers.map(({ code, name }) => (
                        <option key={code} value={code}>
                          {name} · {code}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                {requireReceipt && !receipts.ready && (
                  <p>
                    Allega almeno un giustificativo verificato per inviare la
                    richiesta.
                  </p>
                )}
                {receipts.pending > 0 && (
                  <p>
                    Completa o rimuovi il caricamento in sospeso prima di
                    inviare la richiesta.
                  </p>
                )}
                {removeReceipts && (
                  <p>
                    Rimuovi i giustificativi perché la policy attuale prevede
                    richieste senza allegati.
                  </p>
                )}
                <p>
                  Dopo l’invio, i dati della spesa saranno conservati nella
                  richiesta.
                </p>
                <footer>
                  <button
                    className="primary"
                    disabled={
                      busy ||
                      receipts.busy ||
                      receipts.pending > 0 ||
                      Boolean(
                        removeReceipts || (requireReceipt && !receipts.ready),
                      )
                    }
                  >
                    Invia richiesta
                  </button>
                </footer>
              </form>
            )
          ))}
        {claim && (
          <>
            {fresh && (
              <FreshLogin
                membership
                newTab
                confirmed={() => {
                  setFresh(false);
                  setNotice(
                    claim.can_reconcile
                      ? "Accesso confermato. Puoi registrare la riconciliazione."
                      : "Accesso confermato. Puoi inviare di nuovo la decisione.",
                  );
                }}
                description="Conferma l’accesso con autenticazione a più fattori per registrare la decisione."
              />
            )}
            {!action && Boolean(claim.actions?.length) && (
              <div className="expense-claim-actions" ref={controls}>
                {claim.actions?.map((item) => (
                  <button
                    key={item}
                    type="button"
                    className="secondary"
                    onClick={() => setAction(item)}
                    disabled={busy || loading}
                  >
                    {actionLabels[item]}
                  </button>
                ))}
              </div>
            )}
            {action && (
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  void save("PUT", {
                    action,
                    revision: claim.revision,
                    reason: reasonField.current?.value.trim() || null,
                  });
                }}
              >
                <fieldset disabled={busy || loading}>
                  <legend>{actionLabels[action]}</legend>
                  <label>
                    Motivazione
                    <textarea
                      ref={reasonField}
                      required={action !== "cancel"}
                      maxLength={1000}
                      rows={3}
                    />
                  </label>
                  <button type="submit" className="primary">
                    {action === "cancel"
                      ? "Conferma annullamento"
                      : "Conferma decisione"}
                  </button>
                  <button
                    type="button"
                    className="secondary"
                    onClick={() => {
                      setAction(null);
                      requestAnimationFrame(() =>
                        controls.current?.querySelector("button")?.focus(),
                      );
                    }}
                  >
                    Indietro
                  </button>
                </fieldset>
              </form>
            )}
            {claim.can_reconcile && (
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  const fields = new FormData(event.currentTarget);
                  void save(
                    "PUT",
                    {
                      revision: claim.revision,
                      paid_on: fields.get("paid_on"),
                      reference: String(fields.get("reference") ?? "").trim(),
                    },
                    true,
                  );
                }}
              >
                <fieldset disabled={busy || loading || fresh}>
                  <legend>Riconciliazione del rimborso</legend>
                  <label>
                    Data del pagamento
                    <input
                      type="date"
                      name="paid_on"
                      min={claim.spent_on}
                      required
                    />
                  </label>
                  <label>
                    Riferimento del pagamento
                    <input name="reference" maxLength={120} required />
                  </label>
                  <button type="submit" className="primary">
                    Registra riconciliazione
                  </button>
                </fieldset>
              </form>
            )}
            {claim.reconciliation && (
              <section aria-label="Riconciliazione del rimborso">
                <h3>Riconciliazione del rimborso</h3>
                <dl>
                  <div>
                    <dt>Data del pagamento</dt>
                    <dd>
                      {expenseDate.format(
                        new Date(claim.reconciliation.paid_on),
                      )}
                    </dd>
                  </div>
                  <div>
                    <dt>Riferimento del pagamento</dt>
                    <dd>{claim.reconciliation.reference}</dd>
                  </div>
                </dl>
              </section>
            )}
            {claim.reopening?.draft_id && (
              <div className="expense-claim-actions">
                <button
                  type="button"
                  className="secondary"
                  disabled={busy || loading}
                  onClick={() => {
                    if (claim.reopening?.draft_id)
                      openSuccessor({
                        id: claim.reopening.draft_id,
                        has_claim: claim.reopening.has_claim,
                      });
                  }}
                >
                  {claim.reopening.has_claim
                    ? "Apri richiesta successiva"
                    : "Apri la bozza collegata"}
                </button>
              </div>
            )}
            {claim.reopening?.can_reopen &&
              !claim.reopening.draft_id &&
              (confirmReopen ? (
                <fieldset disabled={busy || loading}>
                  <legend>Nuova bozza dalla richiesta</legend>
                  <p>
                    Potrai correggere la bozza prima di inviarla. I
                    giustificativi e la decisione restano nella richiesta
                    precedente.
                  </p>
                  <button
                    ref={reopenConfirm}
                    type="button"
                    className="primary"
                    onClick={() => void reopen()}
                  >
                    Crea bozza collegata
                  </button>
                  <button
                    type="button"
                    className="secondary"
                    onClick={() => {
                      setConfirmReopen(false);
                      requestAnimationFrame(() =>
                        reopenTrigger.current?.focus(),
                      );
                    }}
                  >
                    Indietro
                  </button>
                </fieldset>
              ) : (
                <div className="expense-claim-actions">
                  <button
                    ref={reopenTrigger}
                    type="button"
                    className="secondary"
                    disabled={busy || loading}
                    onClick={() => setConfirmReopen(true)}
                  >
                    Riapri con una nuova bozza
                  </button>
                </div>
              ))}
            <section aria-labelledby="expense-claim-history">
              <h3 id="expense-claim-history">Cronologia</h3>
              <ol className="expense-claim-history">
                {claim.history.map((event) => {
                  const actor =
                    event.actor_id === claim.owner_id
                      ? claim.owner_name
                      : claim.approver_name;
                  return (
                    <li key={event.revision}>
                      <strong>
                        {event.approval_advanced
                          ? "Primo livello approvato"
                          : claimStatus[event.status]}
                      </strong>
                      <small>
                        <time dateTime={event.occurred_at}>
                          {claimDate.format(new Date(event.occurred_at))} UTC
                        </time>
                        {actor && " · " + actor}
                      </small>
                      {event.reason && <p>{event.reason}</p>}
                    </li>
                  );
                })}
              </ol>
            </section>
          </>
        )}
      </div>
    </dialog>
  );
}
