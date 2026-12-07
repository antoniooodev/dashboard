"use client";

import { useEffect, useRef, useState } from "react";
import { ApiError, request } from "./model";
import { ScopePicker } from "./platform-delegations-console";
import { FreshLogin } from "./project-team";

type RoleState = { role: "user" | "admin"; revision: number };
const uuidPattern = "[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}";
const roles = { user: "User", admin: "Admin" };
const errors: Record<number, string> = {
  400: "Verifica gli identificativi inseriti.",
  401: "Accedi di nuovo a Forma.",
  403: "Questa modifica richiede l’Owner e un account diverso dal suo.",
  404: "L’account o la membership attiva sono indisponibili in questo workspace.",
  409: "Il ruolo è cambiato. Verifica di nuovo prima di modificarlo.",
};

export function PlatformWorkspaceRoles() {
  const [workspace, setWorkspace] = useState("");
  const [account, setAccount] = useState("");
  const [state, setState] = useState<RoleState | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<number | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [message, setMessage] = useState("");
  const pending = useRef<AbortController>(null);
  const receipt = useRef<{ body: string; path: string; key: string } | null>(
    null,
  );
  const cancel = useRef<HTMLButtonElement>(null);
  const change = useRef<HTMLButtonElement>(null);
  const path =
    "platform/workspace-roles/" +
    workspace.toLowerCase() +
    "/" +
    account.toLowerCase();
  useEffect(() => () => pending.current?.abort(), []);
  useEffect(() => {
    if (confirming) cancel.current?.focus();
  }, [confirming]);

  function reset() {
    pending.current?.abort();
    setBusy(false);
    setState(null);
    setConfirming(false);
    setProblem(null);
    setMessage("");
  }

  async function load(apply?: RoleState) {
    if (busy) return;
    setBusy(true);
    setProblem(null);
    setMessage("");
    const controller = new AbortController();
    pending.current = controller;
    const signal = controller.signal;
    try {
      let options: RequestInit = { signal };
      if (apply) {
        const body = JSON.stringify({
          role: apply.role === "admin" ? "user" : "admin",
          revision: apply.revision,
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
      const next = await request<RoleState>(path, options);
      if (!signal.aborted) {
        if (apply) receipt.current = null;
        setState(next);
        setConfirming(false);
        if (apply) setMessage("Ruolo aggiornato a " + roles[next.role] + ".");
      }
    } catch (failure) {
      if (!signal.aborted) {
        const code = failure instanceof ApiError ? failure.status : 500;
        setProblem(code);
        if (code < 500) {
          setState(null);
          setConfirming(false);
        }
      }
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }

  return (
    <section
      className="card"
      aria-labelledby="platform-workspace-roles-heading"
      aria-busy={busy}
    >
      <h2 id="platform-workspace-roles-heading">Ruolo nel workspace</h2>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void load();
        }}
      >
        <fieldset disabled={busy || confirming}>
          <legend>Verifica appartenenza</legend>
          <ScopePicker
            domain="workspace"
            selected={workspace}
            select={(id) => {
              setWorkspace(id);
              reset();
            }}
          />
          <label>
            ID workspace
            <input
              value={workspace}
              onChange={(event) => {
                setWorkspace(event.target.value);
                reset();
              }}
              pattern={uuidPattern}
              maxLength={36}
              required
              autoComplete="off"
            />
          </label>
          <label>
            ID account nel workspace
            <input
              value={account}
              onChange={(event) => {
                setAccount(event.target.value);
                reset();
              }}
              pattern={uuidPattern}
              maxLength={36}
              required
              autoComplete="off"
            />
          </label>
          <button type="submit" className="secondary">
            Verifica ruolo
          </button>
        </fieldset>
      </form>
      {busy && !state && <p role="status">Verifica del ruolo…</p>}
      {message && <p role="status">{message}</p>}
      {problem === 428 ? (
        <>
          <FreshLogin
            membership
            newTab
            confirmed={() => void load()}
            description="Conferma l’accesso con autenticazione a più fattori per gestire il ruolo."
          />
          <button
            type="button"
            className="secondary"
            onClick={() => void load()}
          >
            Verifica di nuovo
          </button>
        </>
      ) : (
        problem !== null && (
          <p role="alert">
            {errors[problem] ?? "Operazione al momento non disponibile."}
          </p>
        )
      )}
      {state && (
        <>
          <p>
            Ruolo attuale · <strong>{roles[state.role]}</strong>
          </p>
          {confirming ? (
            <fieldset disabled={busy}>
              <legend>
                Confermare il ruolo {state.role === "admin" ? "User" : "Admin"}?
              </legend>
              <p className="platform-account-reference">
                La modifica riguarda l’account {account} nel workspace
                selezionato.
              </p>
              <div className="platform-governance-actions">
                <button
                  type="button"
                  className="secondary"
                  ref={cancel}
                  onClick={() => {
                    setConfirming(false);
                    requestAnimationFrame(() => change.current?.focus());
                  }}
                >
                  Indietro
                </button>
                <button
                  type="button"
                  className="secondary"
                  onClick={() => void load(state)}
                >
                  Conferma modifica
                </button>
              </div>
            </fieldset>
          ) : (
            <button
              type="button"
              className="secondary"
              ref={change}
              onClick={() => setConfirming(true)}
            >
              Imposta come {state.role === "admin" ? "User" : "Admin"}
            </button>
          )}
        </>
      )}
    </section>
  );
}
