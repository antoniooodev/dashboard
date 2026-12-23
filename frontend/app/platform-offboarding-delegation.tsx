"use client";

import { useEffect, useRef, useState } from "react";
import { ApiError, request } from "./model";
import { ScopePicker } from "./platform-delegations-console";
import { FreshLogin } from "./project-team";

type Delegation = { expires_at: string | null; revision: number };
const uuidPattern = "[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}";
const errors: Record<number, string> = {
  400: "Verifica che gli ID siano validi e che il delegato e il membro siano distinti.",
  401: "Accedi di nuovo a Forma.",
  403: "L’operazione è riservata all’Owner. Scegli un delegato diverso dal tuo account.",
  404: "Il delegato e il membro devono appartenere al workspace selezionato.",
  409: "La delega è cambiata. Verifica di nuovo prima di modificarla.",
  422: "Verifica che il delegato sia attivo e autorizzato per il membro. La scadenza deve rientrare nella durata dei suoi permessi e nei prossimi 90 giorni.",
};

export function PlatformOffboardingDelegation() {
  const [workspace, setWorkspace] = useState("");
  const [operator, setOperator] = useState("");
  const [member, setMember] = useState("");
  const [state, setState] = useState<Delegation | null>(null);
  const [expires, setExpires] = useState("");
  const [busy, setBusy] = useState(false);
  const [revoking, setRevoking] = useState(false);
  const [problem, setProblem] = useState<number | null>(null);
  const [feedback, setFeedback] = useState("");
  const active = useRef<AbortController>(null);
  const receipt = useRef<{ path: string; body: string; key: string } | null>(
    null,
  );
  const cancel = useRef<HTMLButtonElement>(null);
  const revoke = useRef<HTMLButtonElement>(null);
  const path =
    "platform/offboarding-delegations/" +
    workspace +
    "/" +
    operator +
    "/" +
    member;

  useEffect(() => () => active.current?.abort(), []);
  useEffect(() => {
    if (revoking) cancel.current?.focus();
  }, [revoking]);

  function reset() {
    setState(null);
    setExpires("");
    setProblem(null);
    setFeedback("");
  }

  async function load(next?: string | null) {
    if (busy) return;
    setBusy(true);
    setProblem(null);
    setFeedback("");
    const controller = new AbortController();
    active.current = controller;
    const { signal } = controller;
    try {
      let options: RequestInit = { signal };
      if (next !== undefined && state) {
        const body = JSON.stringify({
          revision: state.revision,
          expected_expires_at: state.expires_at,
          expires_at: next,
        });
        if (receipt.current?.body !== body || receipt.current.path !== path)
          receipt.current = { body, path, key: crypto.randomUUID() };
        options = {
          ...options,
          method: "PUT",
          body,
          headers: { "Idempotency-Key": receipt.current.key },
        };
      }
      const current = await request<Delegation>(path, options);
      if (signal.aborted) return;
      setState(current);
      setRevoking(false);
      setExpires(current.expires_at?.slice(0, 16) ?? "");
      if (next !== undefined) {
        receipt.current = null;
        setFeedback(
          next
            ? "Delega di offboarding salvata."
            : "Delega di offboarding revocata.",
        );
      }
    } catch (failure) {
      if (signal.aborted) return;
      const code = failure instanceof ApiError ? failure.status : 500;
      setProblem(code);
      if ([401, 403, 404, 409, 428].includes(code)) {
        setState(null);
        setRevoking(false);
      }
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }

  return (
    <section
      className="card"
      aria-labelledby="offboarding-delegation-heading"
      aria-busy={busy}
    >
      <h2 id="offboarding-delegation-heading">Delega di offboarding</h2>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void load();
        }}
      >
        <fieldset disabled={busy || revoking}>
          <legend>Verifica la delega</legend>
          <ScopePicker
            domain="workspace"
            selected={workspace}
            select={(id) => {
              setWorkspace(id);
              reset();
            }}
          />
          {(
            [
              ["ID workspace", workspace, setWorkspace],
              ["ID account delegato", operator, setOperator],
              ["ID membro in uscita", member, setMember],
            ] as const
          ).map(([label, value, setValue]) => (
            <label key={label}>
              {label}
              <input
                value={value}
                onChange={(event) => {
                  setValue(event.target.value.trim().toLowerCase());
                  reset();
                }}
                pattern={uuidPattern}
                maxLength={36}
                autoComplete="off"
                required
              />
            </label>
          ))}
          <button type="submit" className="secondary">
            Verifica delega
          </button>
        </fieldset>
      </form>
      {busy && <p role="status">Aggiornamento delega…</p>}
      {feedback && <p role="status">{feedback}</p>}
      {problem === 428 ? (
        <FreshLogin
          membership
          newTab
          confirmed={() => void load()}
          description="Conferma l’accesso con autenticazione a più fattori per gestire la delega."
        />
      ) : (
        problem !== null && (
          <p role="alert">
            {errors[problem] ?? "Impossibile aggiornare la delega. Riprova."}
          </p>
        )
      )}
      {state &&
        (revoking ? (
          <fieldset disabled={busy}>
            <legend>
              Revocare la delega di offboarding per questo membro?
            </legend>
            <div className="platform-governance-actions">
              <button
                type="button"
                className="secondary"
                ref={cancel}
                onClick={() => {
                  setRevoking(false);
                  requestAnimationFrame(() => revoke.current?.focus());
                }}
              >
                Annulla
              </button>
              <button
                type="button"
                className="danger"
                onClick={() => void load(null)}
              >
                Conferma revoca delega
              </button>
            </div>
          </fieldset>
        ) : (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void load(expires + ":00Z");
            }}
          >
            <fieldset disabled={busy}>
              <legend>
                {state.expires_at ? "Modifica la delega" : "Assegna la delega"}
              </legend>
              <label>
                Scadenza (UTC)
                <input
                  type="datetime-local"
                  value={expires}
                  onChange={(event) => setExpires(event.target.value)}
                  required
                />
              </label>
              <div className="platform-governance-actions">
                <button type="submit" className="secondary">
                  Salva delega di offboarding
                </button>
                {state.expires_at && (
                  <button
                    type="button"
                    className="secondary"
                    ref={revoke}
                    onClick={() => setRevoking(true)}
                  >
                    Revoca delega
                  </button>
                )}
              </div>
            </fieldset>
          </form>
        ))}
    </section>
  );
}
