import { useCallback, useEffect, useState } from "react";
import { ApiError, request } from "./model";
import { FreshLogin } from "./project-team";

interface QuotaPolicy {
  quota_bytes: string;
  used_bytes: string;
  max_quota_bytes: string;
  revision: number;
}

export function StorageQuota({
  workspace,
  expire,
  changed,
}: {
  workspace: string;
  expire: () => void;
  changed: () => void;
}) {
  const path = "workspaces/" + workspace + "/storage/quota";
  const [policy, setPolicy] = useState<QuotaPolicy | null>(null);
  const [value, setValue] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [fresh, setFresh] = useState(false);
  const [busy, setBusy] = useState(false);
  const [needsReload, setNeedsReload] = useState(false);

  const showFailure = useCallback(
    (reason: unknown) => {
      const code = reason instanceof ApiError ? reason.status : null;
      if (code === 401) expire();
      else if (code === 428) setFresh(true);
      else if (code === 403) {
        setPolicy(null);
        setError("Gestione quota non disponibile.");
      } else if (code === 409) {
        setNeedsReload(true);
        setError("La quota è cambiata. Ricarica i dati prima di salvare.");
      } else if (code === 422) {
        setError(
          "La quota deve coprire i byte occupati e rispettare il limite delegato.",
        );
      } else setError("Operazione sulla quota non riuscita.");
    },
    [expire],
  );

  useEffect(() => {
    const abort = new AbortController();
    request<QuotaPolicy>(path, { signal: abort.signal }).then(
      (current) => {
        if (abort.signal.aborted) return;
        setPolicy(current);
        setValue(current.quota_bytes);
        setNeedsReload(false);
      },
      (reason) => {
        if (!abort.signal.aborted) showFailure(reason);
      },
    );
    return () => abort.abort();
  }, [path, attempt, showFailure]);

  function reload() {
    setFresh(false);
    setPolicy(null);
    setError("");
    setStatus("");
    setAttempt((previous) => previous + 1);
  }

  async function save() {
    if (!policy || busy || needsReload || value === policy.quota_bytes) return;
    setBusy(true);
    setError("");
    setStatus("");
    try {
      const update = await request<QuotaPolicy>(path, {
        method: "PUT",
        body: JSON.stringify({ quota_bytes: value, revision: policy.revision }),
      });
      setPolicy(update);
      setValue(update.quota_bytes);
      setStatus("Quota aggiornata.");
      changed();
    } catch (reason) {
      showFailure(reason);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="note-controls" aria-label="Quota di archiviazione">
      {status && <p role="status">{status}</p>}
      {error && <p role="alert">{error}</p>}
      {fresh ? (
        <FreshLogin membership confirmed={reload} />
      ) : policy ? (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <p>
            {BigInt(policy.used_bytes).toLocaleString("it")} byte occupati ·
            Limite delegato{" "}
            {BigInt(policy.max_quota_bytes).toLocaleString("it")} byte.
          </p>
          <label>
            Quota in byte
            <input
              type="text"
              inputMode="numeric"
              pattern="[1-9][0-9]{0,18}"
              maxLength={19}
              required
              disabled={busy || needsReload}
              value={value}
              onChange={(event) => setValue(event.target.value)}
            />
          </label>
          <button
            className="primary"
            disabled={busy || needsReload || value === policy.quota_bytes}
          >
            Salva quota
          </button>
        </form>
      ) : (
        !error && <p role="status">Caricamento quota…</p>
      )}
      {error && !fresh && (
        <button className="secondary" type="button" onClick={reload}>
          Ricarica quota
        </button>
      )}
    </section>
  );
}
