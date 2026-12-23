import { useEffect, useState } from "react";
import { ApiError, request } from "./model";
import { FreshLogin } from "./fresh-login";
type Policy = {
  revision: number;
  anomaly_notices: boolean;
  session_hours: number;
};

export function AccountSecurityPolicy({
  onExpired,
}: {
  onExpired: () => void;
}) {
  const [policy, setPolicy] = useState<Policy | null>(null);
  const [error, setError] = useState(0);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(true);
  const [generation, reload] = useState(0);
  useEffect(() => {
    const abort = new AbortController();
    request<Policy>("me/security/policy", { signal: abort.signal }).then(
      (result) => {
        if (!abort.signal.aborted) {
          setPolicy(result);
          setBusy(false);
        }
      },
      (reason) => {
        if (!abort.signal.aborted) {
          if (reason instanceof ApiError && reason.status === 401) onExpired();
          else setError(reason instanceof ApiError ? reason.status : 500);
          setBusy(false);
        }
      },
    );
    return () => abort.abort();
  }, [generation, onExpired]);

  async function save() {
    setBusy(true);
    setSaved(false);
    setError(0);
    try {
      setPolicy(
        await request<Policy>("me/security/policy", {
          method: "PUT",
          body: JSON.stringify(policy),
        }),
      );
      setSaved(true);
    } catch (reason) {
      if (reason instanceof ApiError && reason.status === 401) onExpired();
      else setError(reason instanceof ApiError ? reason.status : 500);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section
      className="settings-group"
      aria-labelledby="account-policy-heading"
    >
      <h3 id="account-policy-heading">Avvisi e durata delle sessioni</h3>
      {policy && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <fieldset disabled={busy || error === 428}>
            <legend>Impostazioni di sicurezza</legend>
            <label>
              <input
                type="checkbox"
                checked={policy.anomaly_notices}
                onChange={(event) =>
                  setPolicy({
                    ...policy,
                    anomaly_notices: event.target.checked,
                  })
                }
              />{" "}
              Avvisi per nuovi tipi di browser e accessi ravvicinati
            </label>
            <label>
              Durata massima delle nuove sessioni
              <select
                value={policy.session_hours}
                onChange={(event) =>
                  setPolicy({
                    ...policy,
                    session_hours: Number(event.target.value),
                  })
                }
              >
                <option value={2}>2 ore</option>
                <option value={4}>4 ore</option>
                <option value={8}>8 ore</option>
              </select>
            </label>
            <button type="submit" className="secondary">
              Salva impostazioni di sicurezza
            </button>
          </fieldset>
        </form>
      )}
      {error === 428 ? (
        <FreshLogin newTab confirmed={() => setError(0)} />
      ) : (
        error !== 0 && (
          <>
            <p role="alert">Impostazioni di sicurezza indisponibili.</p>
            <button
              className="secondary"
              type="button"
              onClick={() => {
                setError(0);
                reload((value) => value + 1);
              }}
            >
              Ricarica impostazioni
            </button>
          </>
        )
      )}
      {saved && <p role="status">Impostazioni di sicurezza salvate.</p>}
    </section>
  );
}
