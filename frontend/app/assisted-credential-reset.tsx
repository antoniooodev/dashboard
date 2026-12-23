"use client";

import { useEffect, useRef, useState } from "react";
import { ApiError, request } from "./model";
import { FreshLogin } from "./project-team";

type Target = { workspace: string; id: string; name: string };
type ResetStatus = "accepted" | "rejected" | "delivery_unknown" | "sending";

const root = "platform/credential-resets";
const accountPattern = "[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}";
const feedback: Record<ResetStatus, string> = {
  accepted: "Il provider ha accettato l’invio del link di reset.",
  rejected: "Il provider ha rifiutato la richiesta di reset.",
  sending: "Il provider sta elaborando la richiesta.",
  delivery_unknown:
    "Il provider potrebbe avere già inviato il link. L’esito non è confermato.",
};
const errors: Record<number, string> = {
  400: "Verifica l’identificativo dell’account.",
  401: "Accedi di nuovo a Forma.",
  403: "L’invio del reset non è disponibile per questo account con la tua autorizzazione.",
  404: "Il reset assistito non è disponibile per questa richiesta.",
  409: "Questo account ha già una richiesta recente. Attendi prima di avviarne un’altra.",
};

export function AssistedCredentialReset({
  target,
  onClose,
}: {
  target?: Target;
  onClose?: () => void;
}) {
  const [available, setAvailable] = useState(Boolean(target));
  const [readProblem, setReadProblem] = useState<number | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [account, setAccount] = useState(target?.id ?? "");
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<number | null>(null);
  const [result, setResult] = useState<ResetStatus | null>(null);
  const active = useRef<AbortController>(null);
  const key = useRef<string | null>(null);
  const back = useRef<HTMLButtonElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const prepare = useRef<HTMLButtonElement>(null);
  const status = useRef<HTMLParagraphElement>(null);

  useEffect(() => {
    if (target) return;
    const controller = new AbortController();
    request<{ enabled: boolean }>(root + "/access", {
      signal: controller.signal,
    }).then(
      ({ enabled }) => {
        if (!controller.signal.aborted) setAvailable(enabled);
      },
      (error: unknown) => {
        const code = error instanceof ApiError ? error.status : 500;
        if (!controller.signal.aborted && ![401, 403, 404].includes(code))
          setReadProblem(code);
      },
    );
    return () => controller.abort();
  }, [target, attempt]);
  useEffect(() => () => active.current?.abort(), []);
  useEffect(() => {
    if (target) heading.current?.focus();
  }, [target]);
  useEffect(() => {
    if (confirm) back.current?.focus();
  }, [confirm]);
  useEffect(() => {
    if (result) status.current?.focus();
  }, [result]);

  async function submit() {
    if (busy) return;
    const requestPath = target
      ? `workspaces/${target.workspace}/admin/members/${target.id}/credential-reset`
      : root + "/" + account.trim().toLowerCase();
    const controller = new AbortController();
    active.current = controller;
    const signal = controller.signal;
    key.current ??= crypto.randomUUID();
    setBusy(true);
    setProblem(null);
    try {
      const { status } = await request<{ status: ResetStatus }>(requestPath, {
        method: "POST",
        headers: { "Idempotency-Key": key.current },
        signal,
      });
      if (!signal.aborted) {
        setResult(status);
        setConfirm(false);
      }
    } catch (failure) {
      if (!signal.aborted)
        setProblem(failure instanceof ApiError ? failure.status : 500);
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }

  function prepareRequest() {
    setProblem(null);
    setConfirm(true);
  }

  function goBack() {
    if (target) onClose?.();
    else {
      setConfirm(false);
      setProblem(null);
      requestAnimationFrame(() => prepare.current?.focus());
    }
  }

  function reloadAccess() {
    setReadProblem(null);
    setAttempt((n) => n + 1);
  }

  if (!available && !readProblem) return null;
  const Heading = target ? "h3" : "h2";
  return (
    <section
      className={target ? undefined : "card"}
      aria-label="Reset password assistito"
      aria-busy={busy}
    >
      <Heading ref={heading} tabIndex={target ? -1 : undefined}>
        Reset password assistito
      </Heading>
      {!available && readProblem === 428 ? (
        <>
          <FreshLogin
            membership
            newTab
            confirmed={reloadAccess}
            description="Conferma l’accesso con autenticazione a più fattori per aprire il reset assistito."
          />
          <button type="button" className="secondary" onClick={reloadAccess}>
            Ricarica dopo la verifica
          </button>
        </>
      ) : (
        !available &&
        readProblem !== null && (
          <>
            <p role="alert">
              Verifica della disponibilità del reset non riuscita.
            </p>
            <button type="button" className="secondary" onClick={reloadAccess}>
              Riprova
            </button>
          </>
        )
      )}
      {available && (
        <>
          <p>
            Il provider usa l’indirizzo verificato già associato all’account.
          </p>
          {problem === 428 ? (
            <FreshLogin
              membership
              newTab
              confirmed={() => {
                setProblem(null);
                void submit();
              }}
              description="Conferma l’accesso con autenticazione a più fattori per proseguire."
            />
          ) : (
            problem !== null && (
              <p role="alert">
                {errors[problem] ??
                  "Esito non disponibile. Controlla la stessa richiesta prima di avviarne un’altra."}
              </p>
            )
          )}
          {result && (
            <p ref={status} role="status" tabIndex={-1}>
              {feedback[result]}
            </p>
          )}
          {confirm ? (
            <fieldset disabled={busy}>
              <legend>Inviare il link di reset?</legend>
              <p className="platform-account-reference">
                Account · <strong>{target?.name || account}</strong>
              </p>
              <div className="platform-governance-actions">
                <button
                  type="button"
                  className="secondary"
                  ref={back}
                  onClick={goBack}
                >
                  Indietro
                </button>
                <button
                  type="button"
                  className="secondary"
                  onClick={() => void submit()}
                >
                  {busy
                    ? "Richiesta in corso…"
                    : problem && problem >= 500
                      ? "Controlla la richiesta"
                      : "Invia link di reset"}
                </button>
              </div>
            </fieldset>
          ) : result ? (
            <div className="platform-governance-actions">
              {result === "sending" && (
                <button
                  type="button"
                  className="secondary"
                  disabled={busy}
                  onClick={() => void submit()}
                >
                  Controlla esito
                </button>
              )}
              {target && (
                <button
                  type="button"
                  className="secondary"
                  disabled={busy}
                  onClick={onClose}
                >
                  Chiudi reset
                </button>
              )}
              {!target && result !== "sending" && (
                <button
                  type="button"
                  className="secondary"
                  onClick={() => {
                    setResult(null);
                    setProblem(null);
                    setAccount("");
                    key.current = null;
                  }}
                >
                  Altra richiesta
                </button>
              )}
            </div>
          ) : target ? (
            <div className="platform-governance-actions">
              <button type="button" className="secondary" onClick={onClose}>
                Chiudi reset
              </button>
              <button
                type="button"
                className="secondary"
                onClick={prepareRequest}
              >
                Prepara invio per {target.name}
              </button>
            </div>
          ) : (
            <form
              onSubmit={(event) => {
                event.preventDefault();
                prepareRequest();
              }}
            >
              <label>
                ID account per il reset
                <input
                  value={account}
                  onChange={(event) => {
                    setAccount(event.target.value);
                    setProblem(null);
                    key.current = null;
                  }}
                  pattern={accountPattern}
                  maxLength={36}
                  autoComplete="off"
                  required
                />
              </label>
              <button type="submit" className="secondary" ref={prepare}>
                Prepara reset
              </button>
            </form>
          )}
        </>
      )}
    </section>
  );
}
