"use client";

import { useEffect, useRef, useState } from "react";
import { ApiError, request } from "./model";
import { FreshLogin } from "./project-team";

type Capacity = { member_limit: number | null; used: number; revision: number };

export function WorkspaceMemberLimit({ workspace }: { workspace: string }) {
  const [capacity, setCapacity] = useState<Capacity | null>(null);
  const [limit, setLimit] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const [fresh, setFresh] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const scope = useRef<AbortController>(null);
  const path = "platform/workspaces/" + workspace + "/member-limit";

  useEffect(() => {
    const abort = new AbortController();
    scope.current = abort;
    request<Capacity>(path, { signal: abort.signal }).then(
      (value) => {
        if (abort.signal.aborted) return;
        setFresh(false);
        setCapacity(value);
        setLimit(value.member_limit?.toString() ?? "");
      },
      (reason) => {
        if (abort.signal.aborted) return;
        if (reason instanceof ApiError && reason.status === 428) setFresh(true);
        else setError("Impossibile caricare il limite utenti.");
      },
    );
    return () => abort.abort();
  }, [path, attempt]);

  function reload() {
    setError("");
    setFresh(false);
    setCapacity(null);
    setAttempt((value) => value + 1);
  }

  async function save() {
    const signal = scope.current?.signal;
    if (!capacity || !signal || busy) return;
    setBusy(true);
    setSaved(false);
    setError("");
    try {
      const value = await request<Capacity>(path, {
        method: "PUT",
        signal,
        body: JSON.stringify({
          member_limit: limit.trim() ? Number(limit) : null,
          revision: capacity.revision,
        }),
      });
      if (signal.aborted) return;
      setCapacity(value);
      setLimit(value.member_limit?.toString() ?? "");
      setSaved(true);
    } catch (reason) {
      if (signal.aborted) return;
      const status = reason instanceof ApiError ? reason.status : 0;
      if (status === 409) {
        setCapacity(null);
        setError("Il limite è cambiato. Ricarica il valore corrente.");
      } else if (status === 422)
        setError("Il limite è inferiore ai posti già occupati.");
      else if (status === 428) {
        setCapacity(null);
        setFresh(true);
      } else setError("Impossibile salvare il limite utenti.");
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }

  return (
    <form
      aria-label="Limite utenti"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <fieldset disabled={busy || !capacity}>
        <legend>Limite utenti</legend>
        {capacity && (
          <p>
            Posti occupati · {capacity.used}. Gli utenti sospesi conservano il
            posto.
          </p>
        )}
        <label>
          Numero massimo di utenti
          <input
            type="number"
            min={1}
            max={2147483647}
            step={1}
            value={limit}
            placeholder="Nessun limite"
            onChange={(event) => {
              setLimit(event.target.value);
              setSaved(false);
            }}
          />
        </label>
        <button type="submit" className="secondary">
          Salva limite
        </button>
      </fieldset>
      {!capacity && !error && !fresh && (
        <p role="status">Caricamento del limite…</p>
      )}
      {saved && <p role="status">Limite utenti aggiornato.</p>}
      {error && <p role="alert">{error}</p>}
      {fresh && (
        <FreshLogin
          membership
          newTab
          confirmed={reload}
          description="Conferma l’accesso con autenticazione a più fattori, poi ricarica il limite."
        />
      )}
      {(fresh || error) && !capacity && (
        <button type="button" className="secondary" onClick={reload}>
          Ricarica limite
        </button>
      )}
    </form>
  );
}
