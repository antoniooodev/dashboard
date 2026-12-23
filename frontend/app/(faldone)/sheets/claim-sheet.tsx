"use client";

import { useState } from "react";
import { request } from "../../model";
import { FreshSignIn, Problem, Sheet, SheetStatus } from "../sheet";
import { fullDayLabel } from "../week";
import {
  previousScreen,
  useAction,
  useReceipt,
  useResource,
  useWorkspace,
} from "../workspace";

export interface Claim {
  id: string;
  revision: number;
  status: "submitted" | "approved" | "rejected" | "cancelled" | "reimbursed";
  spent_on: string;
  description: string;
  category: string;
  amount: string;
  currency: string;
  owner_name?: string | null;
  cost_center_code?: string | null;
  actions?: string[];
}

export const formatAmount = (amount: string, currency: string) =>
  new Intl.NumberFormat("it-IT", { style: "currency", currency }).format(
    // Intl accepts decimal strings, which keeps large amounts exact.
    amount as unknown as number,
  );

const outcome = {
  submitted: "",
  approved: "Approvata. Ora passa al rimborso.",
  rejected: "Rifiutata. Chi l’ha inviata può correggerla e mandarla di nuovo.",
  cancelled: "Annullata da chi l’ha inviata.",
  reimbursed: "Rimborsata.",
};

export function ClaimSheet({ id }: { id: string }) {
  const { id: workspace, revision, refresh } = useWorkspace();
  const path = `workspaces/${workspace}/finance/expenses/${id}/claim`;
  const { data: claim, error, retry } = useResource<Claim>(path, revision);
  const { run, busy, problem, fresh, clear } = useAction(refresh);
  const receipt = useReceipt();
  const [reason, setReason] = useState("");
  const [advanced, setAdvanced] = useState(false);

  async function decide(action: "approve" | "reject") {
    if (!claim) return;
    const body = JSON.stringify({
      revision: claim.revision,
      action,
      reason: reason.trim(),
    });
    const saved = await run(
      () =>
        request<{ approval_advanced?: true }>(path, {
          method: "PUT",
          headers: receipt(body),
          body,
        }),
      { 422: "Le regole di spesa del workspace non consentono questa scelta." },
    );
    if (saved?.value.approval_advanced) setAdvanced(true);
  }

  const reached = { submitted: 1, rejected: 2, approved: 2, reimbursed: 3 };
  const step =
    claim && claim.status !== "cancelled" ? reached[claim.status] : 1;
  const canDecide =
    claim?.status === "submitted" && claim.actions?.includes("approve");
  return (
    <Sheet
      title={claim?.description ?? "Spesa"}
      kind="Spesa da approvare"
      color="none"
    >
      {advanced ? (
        <p className="when" role="status">
          Primo livello approvato. Ora decide il secondo revisore.
        </p>
      ) : !claim ? (
        <SheetStatus error={error} retry={retry} />
      ) : (
        <div>
          <p className="amount">{formatAmount(claim.amount, claim.currency)}</p>
          <dl className="facts">
            {claim.owner_name && (
              <>
                <dt>Richiesta da</dt>
                <dd>{claim.owner_name}</dd>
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
          </dl>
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
          {canDecide && (
            <form
              className="decision"
              onSubmit={(event) => event.preventDefault()}
            >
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
                  disabled={busy || !reason.trim()}
                  onClick={() => void decide("approve")}
                >
                  Approva
                </button>
                <button
                  type="button"
                  className="button"
                  disabled={busy || !reason.trim()}
                  onClick={() => void decide("reject")}
                >
                  Rifiuta
                </button>
              </div>
              {fresh && <FreshSignIn confirmed={clear} />}
              <Problem>{problem}</Problem>
            </form>
          )}
          {outcome[claim.status] && (
            <p role="status">{outcome[claim.status]}</p>
          )}
          <p>
            <a
              className="link"
              href={previousScreen(workspace, { claim: claim.id })}
            >
              Apri nelle Spese, con giustificativi e storico
            </a>
          </p>
        </div>
      )}
    </Sheet>
  );
}
