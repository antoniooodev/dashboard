import { useEffect, useState } from "react";
import { ApiError, request } from "./model";
import { FreshLogin } from "./project-team";

type ApprovalTier = {
  currency: string;
  revision: number;
  minimum: string | null;
  reviewers: string[];
};
type Policy = {
  can_manage: boolean;
  approvers: { id: string; name: string }[];
  rules: ApprovalTier[];
};

export function FinanceApprovalTiers({
  path,
  expire,
  formatMoney,
}: {
  path: string;
  expire: () => void;
  formatMoney: (amount: string, currency: string) => string;
}) {
  const [open, setOpen] = useState(false);
  const [policy, setPolicy] = useState<Policy | null>(null);
  const [currency, setCurrency] = useState("");
  const [minimum, setMinimum] = useState("");
  const [reviewers, setReviewers] = useState<string[]>([]);
  const [requestNumber, setRequestNumber] = useState(0);
  const [fresh, setFresh] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const current = policy?.rules.find((rule) => rule.currency === currency);

  function choose(rule?: ApprovalTier) {
    setCurrency(rule?.currency ?? "");
    setMinimum(rule?.minimum ?? "");
    setReviewers(rule?.reviewers ?? []);
  }

  useEffect(() => {
    if (!open) return;
    const abort = new AbortController();
    request<Policy>(path, { signal: abort.signal }).then(
      (result) => {
        if (abort.signal.aborted) return;
        setPolicy(result);
        choose(result.rules[0]);
      },
      (reason) => {
        if (abort.signal.aborted) return;
        setPolicy(null);
        if (reason instanceof ApiError && reason.status === 401) expire();
        else if (reason instanceof ApiError && reason.status === 428)
          setFresh(true);
        else setError("Impossibile caricare le soglie di approvazione.");
      },
    );
    return () => abort.abort();
  }, [open, path, requestNumber, expire]);

  function reload() {
    setFresh(false);
    setError("");
    setRequestNumber((count) => count + 1);
  }

  async function save(clear = false) {
    if (!current || busy) return;
    setBusy(true);
    setNotice("");
    setError("");
    try {
      const result = await request<Policy>(path, {
        method: "PUT",
        body: JSON.stringify({
          currency,
          revision: current.revision,
          minimum: clear ? null : minimum.trim().replace(",", "."),
          reviewers: clear ? [] : reviewers,
        }),
      });
      setPolicy(result);
      choose(result.rules.find((rule) => rule.currency === currency));
      setNotice(
        clear
          ? "Secondo livello disattivato per la valuta."
          : "Soglia di approvazione salvata.",
      );
    } catch (reason) {
      const status = reason instanceof ApiError ? reason.status : 0;
      if (status === 401) expire();
      else if (status === 428) setFresh(true);
      else if (status === 409) {
        setPolicy(null);
        setError("La policy è cambiata. Ricarica le soglie.");
      } else
        setError(
          "Impossibile salvare la soglia. Verifica importo e deleghe dei revisori.",
        );
    } finally {
      setBusy(false);
    }
  }

  return (
    <details
      className="settings-group"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>Approvazioni a due livelli</summary>
      {policy && (
        <ul className="list">
          {policy.rules.map((rule) => (
            <li key={rule.currency}>
              {rule.currency} ·{" "}
              {rule.minimum === null
                ? "Un livello"
                : "Due livelli da " + formatMoney(rule.minimum, rule.currency)}
            </li>
          ))}
        </ul>
      )}
      {policy?.can_manage && current && (
        <form
          aria-label="Soglia di approvazione"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <fieldset disabled={busy}>
            <legend>Configura il secondo livello</legend>
            <label>
              Valuta{" "}
              <select
                aria-label="Valuta della soglia"
                value={currency}
                onChange={(event) => {
                  choose(
                    policy.rules.find(
                      (rule) => rule.currency === event.target.value,
                    ),
                  );
                  setNotice("");
                }}
              >
                {policy.rules.map((rule) => (
                  <option key={rule.currency} value={rule.currency}>
                    {rule.currency}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Importo minimo{" "}
              <input
                inputMode="decimal"
                maxLength={23}
                required
                value={minimum}
                onChange={(event) => setMinimum(event.target.value)}
              />
            </label>
            <fieldset>
              <legend>Revisori del secondo livello</legend>
              {policy.approvers.map(({ id, name }) => (
                <label key={id}>
                  <input
                    type="checkbox"
                    checked={reviewers.includes(id)}
                    disabled={reviewers.length === 8 && !reviewers.includes(id)}
                    onChange={(event) =>
                      setReviewers(
                        event.target.checked
                          ? [...reviewers, id]
                          : reviewers.filter((value) => value !== id),
                      )
                    }
                  />{" "}
                  {name}
                </label>
              ))}
            </fieldset>
            <p>
              La soglia vale per le nuove richieste. Il secondo revisore deve
              essere diverso dal richiedente e dal primo revisore.
            </p>
            <button
              type="submit"
              className="secondary"
              disabled={reviewers.length === 0}
            >
              Salva soglia
            </button>
            {current.minimum !== null && (
              <button
                type="button"
                className="secondary"
                onClick={() => void save(true)}
              >
                Disattiva secondo livello
              </button>
            )}
          </fieldset>
        </form>
      )}
      {fresh && (
        <FreshLogin
          membership
          newTab
          confirmed={reload}
          description="Conferma l’accesso per gestire le soglie di approvazione."
        />
      )}
      {(fresh || error) && !policy && (
        <button type="button" className="secondary" onClick={reload}>
          Ricarica soglie
        </button>
      )}
      {notice && <p role="status">{notice}</p>}
      {error && <p role="alert">{error}</p>}
    </details>
  );
}
