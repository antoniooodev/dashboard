"use client";

import { useEffect, useRef, useState } from "react";
import { ApiError, request } from "./model";
import { FreshLogin } from "./project-team";
import { platformDelegationLabels } from "./platform-delegations-console";

const actions = {
  bootstrap: "Assegnazione iniziale dell’Owner",
  offer: "Proposta di successione",
  accept: "Successione completata",
  cancel: "Proposta ritirata",
  recovery_requested: "Richiesta di recupero",
  recovered: "Accesso Owner recuperato",
  delegation_granted: "Delega assegnata o aggiornata",
  delegation_revoked: "Delega revocata",
  offboarding_delegation_granted:
    "Delega di offboarding assegnata o aggiornata",
  offboarding_delegation_revoked: "Delega di offboarding revocata",
  workspace_role_changed: "Ruolo nel workspace modificato",
  workspace_defaults_changed: "Valori iniziali dei workspace modificati",
  workspace_lifecycle: "Workspace aggiornato",
  holding_lifecycle: "Holding aggiornata",
  holding_attached: "Workspace collegato a una holding",
  holding_detached: "Collegamento alla holding rimosso",
  holding_changed: "Holding del workspace modificata",
};
const roles = { user: "User", admin: "Admin" };
const states = {
  draft: "Bozza",
  active: "Attivo",
  suspended: "Sospeso",
  archived: "Archiviato",
};
type Entry = {
  event_key: string;
  occurred_at: string;
  kind: keyof typeof actions;
  actor_id: string | null;
  account_id: string | null;
  scope_id: string | null;
  delegation_kind: keyof typeof platformDelegationLabels | null;
  offboarding_member_id?: string;
  previous_role: keyof typeof roles | null;
  next_role: keyof typeof roles | null;
  previous_state: keyof typeof states | null;
  next_state: keyof typeof states | null;
};
type AuditPage = { items: Entry[]; next: string | null };
const clock = new Intl.DateTimeFormat("it-IT", {
  dateStyle: "short",
  timeStyle: "medium",
  timeZone: "UTC",
});

export function PlatformGovernanceAudit() {
  const [opened, setOpened] = useState(false);
  const [page, setPage] = useState<AuditPage | null>(null);
  const [problem, setProblem] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const active = useRef<AbortController>(null);
  useEffect(() => () => active.current?.abort(), []);

  async function read(cursor?: string) {
    active.current?.abort();
    const control = new AbortController();
    active.current = control;
    setBusy(true);
    setProblem(null);
    try {
      const data = await request<AuditPage>(
        "platform/governance/audit" +
          (cursor ? "?after=" + encodeURIComponent(cursor) : ""),
        { signal: control.signal },
      );
      if (!control.signal.aborted)
        setPage((current) => ({
          ...data,
          items:
            cursor && current ? [...current.items, ...data.items] : data.items,
        }));
    } catch (failure) {
      if (!control.signal.aborted) {
        setPage(null);
        setProblem(failure instanceof ApiError ? failure.status : 500);
      }
    } finally {
      if (!control.signal.aborted) setBusy(false);
    }
  }

  return (
    <section
      className="card"
      aria-labelledby="governance-audit-heading"
      aria-busy={busy}
    >
      <h2 id="governance-audit-heading">Registro di governance</h2>
      <button
        type="button"
        className="secondary"
        disabled={busy}
        onClick={() => {
          setOpened(true);
          void read();
        }}
      >
        {opened ? "Aggiorna registro" : "Apri registro"}
      </button>
      {busy && !page && <p role="status">Caricamento del registro…</p>}
      {problem === 428 ? (
        <FreshLogin
          membership
          newTab
          confirmed={() => void read()}
          description="Conferma l’accesso con autenticazione a più fattori per consultare il registro."
        />
      ) : (
        problem && (
          <p role="alert">
            {problem === 403
              ? "Il registro richiede il ruolo di Owner."
              : "Impossibile caricare il registro."}
          </p>
        )
      )}
      {page &&
        (page.items.length ? (
          <ul className="list platform-audit-events">
            {page.items.map((entry) => (
              <li key={entry.event_key} className="project-row">
                <div className="row-body">
                  <strong>{actions[entry.kind]}</strong>
                  {entry.account_id && (
                    <small>
                      {entry.offboarding_member_id ? "Delegato" : "Account"} ·{" "}
                      {entry.account_id}
                    </small>
                  )}
                  {entry.offboarding_member_id && (
                    <small>
                      Membro in uscita · {entry.offboarding_member_id}
                    </small>
                  )}
                  {entry.actor_id && (
                    <small>Operatore · {entry.actor_id}</small>
                  )}
                  {entry.scope_id && <small>Ambito · {entry.scope_id}</small>}
                  {entry.delegation_kind && (
                    <small>
                      {platformDelegationLabels[entry.delegation_kind]}
                    </small>
                  )}
                  {entry.previous_role && entry.next_role && (
                    <small>
                      {roles[entry.previous_role]} → {roles[entry.next_role]}
                    </small>
                  )}
                  {entry.next_state && (
                    <small>
                      {entry.previous_state &&
                      entry.previous_state !== entry.next_state
                        ? states[entry.previous_state] + " → "
                        : ""}
                      {states[entry.next_state]}
                    </small>
                  )}
                </div>
                <small>
                  <time dateTime={entry.occurred_at}>
                    {clock.format(new Date(entry.occurred_at))} UTC
                  </time>
                </small>
              </li>
            ))}
          </ul>
        ) : (
          <p className="empty">Nessun evento registrato.</p>
        ))}
      {page?.next && (
        <button
          type="button"
          className="secondary"
          disabled={busy}
          onClick={() => void read(page.next ?? undefined)}
        >
          Mostra eventi precedenti
        </button>
      )}
    </section>
  );
}
