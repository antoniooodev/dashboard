"use client";

import { ArrowLeft } from "./icons";
import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, request } from "./model";
import { FreshLogin } from "./project-team";
import { PlatformDelegationsConsole } from "./platform-delegations-console";
import { PlatformGovernanceAudit } from "./platform-governance-audit";
import { PlatformWorkspaceRoles } from "./platform-workspace-roles";
import { PlatformWorkspaceDefaults } from "./platform-workspace-defaults";
import { AssistedCredentialReset } from "./assisted-credential-reset";
import { PlatformOffboardingDelegation } from "./platform-offboarding-delegation";

type Account = { id: string; name: string | null };
type Ownership = {
  revision: number;
  owner: Account;
  offer: { nominee: Account; expires_at: string } | null;
  can_offer: boolean;
  can_accept: boolean;
};
type OwnershipAction = "offer" | "accept" | "cancel";

const actionLabels: Record<OwnershipAction, string> = {
  offer: "Invia proposta",
  accept: "Conferma il subentro",
  cancel: "Ritira la proposta",
};
const completed: Record<OwnershipAction, string> = {
  offer: "Proposta inviata. Il successore può accettarla da Forma.",
  accept: "Successione completata. Ora sei l’Owner della piattaforma.",
  cancel: "Proposta ritirata.",
};
const errors: Record<number, string> = {
  400: "Verifica l’identificativo dell’account.",
  401: "Accedi a Forma per vedere questa pagina.",
  403: "Questa pagina è riservata all’Owner e al successore designato.",
  404: "L’account indicato o la proposta non sono disponibili.",
  409: "La successione è cambiata. Ricarica prima di continuare.",
  422: "L’operazione richiesta non è disponibile per questo account.",
};
const utcDate = new Intl.DateTimeFormat("it-IT", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "UTC",
});
const accountPattern = "[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}";
const ownershipPath = "platform/ownership";

export function PlatformOwnershipConsole() {
  const [ownership, setOwnership] = useState<Ownership | null>(null);
  const [nominee, setNominee] = useState("");
  const [confirm, setConfirm] = useState<OwnershipAction | null>(null);
  const [message, setMessage] = useState("");
  const [problem, setProblem] = useState<number | null>(null);
  const [busy, setBusy] = useState(true);
  const active = useRef<AbortController>(null);
  const pending = useRef<{ body: string; key: string } | null>(null);
  const confirmation = useRef<HTMLButtonElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const status = useRef<HTMLParagraphElement>(null);

  const load = useCallback(async () => {
    const signal = active.current?.signal;
    if (!signal) return;
    setBusy(true);
    setProblem(null);
    try {
      const snapshot = await request<Ownership>(ownershipPath, { signal });
      if (!signal.aborted) setOwnership(snapshot);
    } catch (failure) {
      if (!signal.aborted) {
        setOwnership(null);
        setProblem(failure instanceof ApiError ? failure.status : 500);
      }
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    active.current = controller;
    void load();
    return () => controller.abort();
  }, [load]);
  useEffect(() => {
    if (confirm) confirmation.current?.focus();
  }, [confirm]);
  useEffect(() => {
    if (message) status.current?.focus();
  }, [message]);

  async function change(action: OwnershipAction) {
    const signal = active.current?.signal;
    if (!signal || !ownership || busy) return;
    const body = JSON.stringify({
      action,
      revision: ownership.revision,
      ...(action === "offer" && { nominee_id: nominee.trim() }),
    });
    if (pending.current?.body !== body)
      pending.current = { body, key: crypto.randomUUID() };
    setBusy(true);
    setProblem(null);
    setMessage("");
    try {
      await request(ownershipPath, {
        method: "PUT",
        body,
        signal,
        headers: { "Idempotency-Key": pending.current.key },
      });
      if (signal.aborted) return;
      pending.current = null;
      setConfirm(null);
      setNominee("");
      setMessage(completed[action]);
      await load();
    } catch (failure) {
      if (!signal.aborted) {
        const code = failure instanceof ApiError ? failure.status : 500;
        if (code === 401 || code === 403 || code === 428) {
          setOwnership(null);
          setConfirm(null);
        }
        setProblem(code);
      }
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }

  function begin(action: OwnershipAction, button: HTMLButtonElement) {
    trigger.current = button;
    setConfirm(action);
    setMessage("");
    setProblem(null);
  }

  function dismiss() {
    setConfirm(null);
    setProblem(null);
    requestAnimationFrame(() => trigger.current?.focus());
  }

  const currentOwner = Boolean(
    ownership &&
    (ownership.can_offer || (ownership.offer && !ownership.can_accept)),
  );
  return (
    <main className="content workspace-governance">
      <header className="page-heading">
        <h1>Ruoli e deleghe di piattaforma</h1>
        <a className="secondary" href="/precedente">
          <ArrowLeft size={16} aria-hidden="true" /> Torna a Forma
        </a>
      </header>
      <section
        className="card"
        aria-labelledby="ownership-heading"
        aria-busy={busy}
      >
        <h2 id="ownership-heading">Successione Owner</h2>
        {message && (
          <p ref={status} role="status" tabIndex={-1}>
            {message}
          </p>
        )}
        {!ownership && busy && (
          <p role="status">Caricamento della successione…</p>
        )}
        {problem === 428 ? (
          <>
            <FreshLogin
              membership
              newTab
              confirmed={() => void load()}
              description="Conferma l’accesso con autenticazione a più fattori per continuare."
            />
            <button
              type="button"
              className="secondary"
              onClick={() => void load()}
            >
              Ricarica dopo la verifica
            </button>
          </>
        ) : problem !== null ? (
          <>
            <p role="alert">
              {errors[problem] ?? "Operazione al momento non disponibile."}
            </p>
            {(problem === 409 || (!ownership && problem >= 500)) && (
              <button
                className="secondary"
                type="button"
                onClick={() => {
                  setConfirm(null);
                  void load();
                }}
              >
                Ricarica
              </button>
            )}
          </>
        ) : null}
        {ownership && (
          <>
            <p className="platform-account-reference">
              Owner attuale ·{" "}
              <strong>{ownership.owner.name || ownership.owner.id}</strong>
            </p>
            {ownership.offer && (
              <p className="platform-account-reference">
                {ownership.can_accept
                  ? "Hai ricevuto una proposta di successione"
                  : "Proposta a " +
                    (ownership.offer.nominee.name ||
                      ownership.offer.nominee.id)}
                . Scade il{" "}
                <time dateTime={ownership.offer.expires_at}>
                  {utcDate.format(new Date(ownership.offer.expires_at))} UTC
                </time>
                .
              </p>
            )}
            {confirm ? (
              <fieldset disabled={busy || problem === 409}>
                <legend>{actionLabels[confirm]}?</legend>
                <p className="platform-account-reference">
                  {confirm === "offer" ? (
                    <>
                      Il titolare dell’account <strong>{nominee.trim()}</strong>{" "}
                      avrà 24 ore per accettare.
                    </>
                  ) : confirm === "accept" ? (
                    "L’accesso di Owner passerà al tuo account quando confermi."
                  ) : (
                    "Il successore perderà la possibilità di accettare questa proposta."
                  )}
                </p>
                <div className="platform-governance-actions">
                  <button
                    type="button"
                    className="secondary"
                    ref={confirmation}
                    onClick={dismiss}
                  >
                    Indietro
                  </button>
                  <button
                    type="button"
                    className={confirm === "cancel" ? "secondary" : "primary"}
                    onClick={() => void change(confirm)}
                  >
                    {actionLabels[confirm]}
                  </button>
                </div>
              </fieldset>
            ) : ownership.offer ? (
              <div className="platform-governance-actions">
                <button
                  type="button"
                  disabled={busy}
                  className={ownership.can_accept ? "primary" : "secondary"}
                  onClick={(event) =>
                    begin(
                      ownership.can_accept ? "accept" : "cancel",
                      event.currentTarget,
                    )
                  }
                >
                  {ownership.can_accept
                    ? "Accetta la successione"
                    : "Ritira proposta"}
                </button>
              </div>
            ) : ownership.can_offer ? (
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  const button = (event.nativeEvent as SubmitEvent).submitter;
                  if (button instanceof HTMLButtonElement)
                    begin("offer", button);
                  else {
                    setConfirm("offer");
                    setMessage("");
                  }
                }}
              >
                <label>
                  ID account del successore
                  <input
                    value={nominee}
                    onChange={(event) => setNominee(event.target.value)}
                    pattern={accountPattern}
                    autoComplete="off"
                    required
                    maxLength={36}
                  />
                </label>
                <button type="submit" className="primary" disabled={busy}>
                  Prepara proposta
                </button>
              </form>
            ) : null}
          </>
        )}
      </section>
      {currentOwner && (
        <>
          <PlatformDelegationsConsole />
          <PlatformWorkspaceRoles />
          <PlatformOffboardingDelegation />
          <PlatformWorkspaceDefaults />
          <AssistedCredentialReset />
          <PlatformGovernanceAudit />
        </>
      )}
    </main>
  );
}
