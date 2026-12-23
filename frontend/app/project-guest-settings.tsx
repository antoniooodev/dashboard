import { useEffect, useState } from "react";
import { ApiError, request } from "./model";
import { FreshLogin } from "./fresh-login";

const shareSections = {
  tasks: "Attività condivise",
  calendar: "Eventi del responsabile",
  notes: "Note condivise con il progetto",
};
type Section = keyof typeof shareSections;
type Grant = {
  account_id: string;
  sections: Section[];
  revision: number;
  expires_at: string | null;
};

export function ProjectGuestSettings({ path }: { path: string }) {
  const [items, setItems] = useState<Grant[]>([]);
  const [account, setAccount] = useState("");
  const [hours, setHours] = useState(24);
  const [sections, setSections] = useState<Section[]>(["tasks"]);
  const [problem, setProblem] = useState(0);
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(true);
  const [generation, setGeneration] = useState(0);
  const refresh = () => setGeneration((n) => n + 1);

  useEffect(() => {
    const abort = new AbortController();
    request<{ items: Grant[] }>(path + "/guests", {
      signal: abort.signal,
    }).then(
      (data) => {
        if (!abort.signal.aborted) {
          setItems(data.items);
          setBusy(false);
        }
      },
      (error) => {
        if (!abort.signal.aborted) {
          setProblem(error instanceof ApiError ? error.status : 500);
          setBusy(false);
        }
      },
    );
    return () => abort.abort();
  }, [path, generation]);

  async function save(id: string, grant: Grant | undefined, revoke = false) {
    setBusy(true);
    setProblem(0);
    setStatus("");
    try {
      await request(path + "/guests/" + id, {
        method: "PUT",
        body: JSON.stringify({
          revision: grant?.revision ?? 0,
          expires_at: revoke
            ? null
            : new Date(Date.now() + hours * 3600000).toISOString(),
          sections: revoke ? grant?.sections : sections,
        }),
      });
      setStatus(revoke ? "Accesso revocato." : "Accesso ospite salvato.");
      refresh();
    } catch (error) {
      setProblem(error instanceof ApiError ? error.status : 500);
      setBusy(false);
      if (error instanceof ApiError && error.status === 409) refresh();
    }
  }

  return (
    <section className="settings-group" aria-labelledby="guest-project-heading">
      <h3 id="guest-project-heading">Accessi ospite al progetto</h3>
      <p>Indica l’ID che l’ospite trova nel Centro sicurezza di Forma.</p>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          const id = account.toLowerCase();
          void save(
            id,
            items.find((item) => item.account_id === id),
          );
        }}
      >
        <fieldset disabled={busy || problem === 428}>
          <legend>Concedi o rinnova l’accesso</legend>
          <label>
            ID account ospite
            <input
              required
              maxLength={36}
              pattern="[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}"
              value={account}
              onChange={(event) => setAccount(event.target.value)}
            />
          </label>
          <label>
            Validità
            <select
              value={hours}
              onChange={(event) => setHours(Number(event.target.value))}
            >
              <option value={24}>24 ore</option>
              <option value={168}>7 giorni</option>
              <option value={696}>29 giorni</option>
            </select>
          </label>
          {(Object.keys(shareSections) as Section[]).map((section) => (
            <label key={section}>
              <input
                type="checkbox"
                checked={sections.includes(section)}
                onChange={(event) =>
                  setSections(
                    event.target.checked
                      ? [...sections, section]
                      : sections.filter((value) => value !== section),
                  )
                }
              />
              {shareSections[section]}
            </label>
          ))}
          <button
            type="submit"
            className="secondary"
            disabled={!sections.length}
          >
            Salva accesso ospite
          </button>
        </fieldset>
      </form>
      <ul className="list">
        {items.map((item) => (
          <li key={item.account_id}>
            <span>
              {item.account_id} ·{" "}
              {item.expires_at
                ? new Date(item.expires_at).toLocaleString("it-IT")
                : "Revocato"}
            </span>
            {item.expires_at && (
              <button
                className="secondary"
                type="button"
                disabled={busy}
                onClick={() => void save(item.account_id, item, true)}
              >
                Revoca accesso
              </button>
            )}
          </li>
        ))}
      </ul>
      {problem === 428 ? (
        <FreshLogin
          membership
          newTab
          confirmed={() => {
            setProblem(0);
            refresh();
          }}
        />
      ) : (
        problem !== 0 && (
          <p role="alert">
            Accesso ospite indisponibile. Verifica l’identificativo e i
            permessi.
          </p>
        )
      )}
      <p role="status">{status}</p>
    </section>
  );
}
