import { useState } from "react";
import { localEventDay, request } from "../../model";
import { FreshSignIn, Problem } from "../sheet";
import { fullDayLabel, timeLabel } from "../week";
import { useAction, useResource, useWorkspace } from "../workspace";

const sections = {
  tasks: "Attività condivise",
  calendar: "Appuntamenti del responsabile",
  notes: "Note condivise con il progetto",
} as const;
type Section = keyof typeof sections;
interface Grant {
  account_id: string;
  sections: Section[];
  revision: number;
  expires_at: string | null;
}
const durations = [
  [1, "24 ore"],
  [7, "7 giorni"],
  [29, "29 giorni"],
] as const;

/** People outside the workspace who can read parts of the project for a while. */
export function Guests({ path }: { path: string }) {
  const { revision, refresh, zone } = useWorkspace();
  const { data, error, retry } = useResource<{ items: Grant[] }>(
    path,
    revision,
  );
  const { run, busy, problem, fresh, clear } = useAction(refresh);
  const [adding, setAdding] = useState(false);
  const [account, setAccount] = useState("");
  const [days, setDays] = useState(1);
  const [allowed, setAllowed] = useState<Section[]>(["tasks"]);
  const [done, setDone] = useState("");
  const current =
    data?.items.filter(
      ({ expires_at: until }) => until && Date.parse(until) > Date.now(),
    ) ?? [];

  async function save(id: string, expires_at: string | null, parts: Section[]) {
    setDone("");
    const saved = await run(
      () =>
        request(`${path}/${id}`, {
          method: "PUT",
          body: JSON.stringify({
            revision:
              data?.items.find(({ account_id }) => account_id === id)
                ?.revision ?? 0,
            sections: parts,
            expires_at,
          }),
        }),
      {
        400: "Controlla il codice dell’account e che cosa può vedere.",
        403: "Questo account non può ricevere un accesso ospite.",
        404: "Non trovo questo account, oppure qui gli accessi ospite non sono attivi.",
      },
    );
    if (!saved) return;
    setDone(expires_at ? "Accesso concesso." : "Accesso tolto.");
    setAdding(false);
    setAccount("");
  }

  return (
    <section>
      <h3>Ospiti esterni</h3>
      {!data ? (
        error === undefined ? (
          <p role="status">Carico…</p>
        ) : (
          <p className="problem" role="alert">
            Non riesco a caricare gli ospiti.{" "}
            <button type="button" className="link" onClick={retry}>
              Riprova
            </button>
          </p>
        )
      ) : (
        <>
          {!current.length && (
            <p className="quiet">Nessuno da fuori vede il progetto.</p>
          )}
          <ul className="roster">
            {current.map((grant) => (
              <li key={grant.account_id}>
                <div>
                  <strong>{grant.account_id}</strong>
                  <span className="quiet">
                    Fino a{" "}
                    {fullDayLabel(localEventDay(grant.expires_at!, zone))},{" "}
                    {timeLabel(grant.expires_at!, zone)}.{" "}
                    {grant.sections
                      .map((section) => sections[section])
                      .join(", ")}
                    .
                  </span>
                </div>
                <div className="actions">
                  <button
                    type="button"
                    className="button"
                    disabled={busy}
                    onClick={() =>
                      void save(grant.account_id, null, grant.sections)
                    }
                  >
                    Togli l’accesso
                    <span className="visually-hidden">
                      {" "}
                      a {grant.account_id}
                    </span>
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
      <div role="status">{done && <p>{done}</p>}</div>
      <Problem>{problem}</Problem>
      {fresh && (
        <FreshSignIn
          reason="Per gli accessi ospite serve un accesso recente con doppia verifica. Conferma, poi ripeti la modifica."
          confirmed={clear}
        />
      )}
      {data && !adding && (
        <div className="actions">
          <button
            type="button"
            className="button"
            onClick={() => setAdding(true)}
          >
            Fai entrare un ospite
          </button>
        </div>
      )}
      {data && adding && (
        <form
          className="part"
          onSubmit={(event) => {
            event.preventDefault();
            void save(
              account.trim().toLowerCase(),
              new Date(Date.now() + days * 86_400_000).toISOString(),
              allowed,
            );
          }}
        >
          <label className="field">
            Codice dell’account
            <input
              className="input"
              required
              maxLength={36}
              autoComplete="off"
              pattern="\s*[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}\s*"
              title="Il codice che l’ospite trova nel suo Centro sicurezza"
              value={account}
              onChange={({ target }) => setAccount(target.value)}
            />
          </label>
          <p className="quiet">
            L’ospite lo trova nel suo Centro sicurezza. Potrà solo leggere.
          </p>
          <fieldset className="plain">
            <legend>Che cosa vede</legend>
            {(Object.keys(sections) as Section[]).map((section) => (
              <label key={section} className="check">
                <input
                  type="checkbox"
                  role="switch"
                  checked={allowed.includes(section)}
                  onChange={({ target }) =>
                    setAllowed(
                      target.checked
                        ? [...allowed, section]
                        : allowed.filter((entry) => entry !== section),
                    )
                  }
                />
                <span>{sections[section]}</span>
              </label>
            ))}
          </fieldset>
          <div className="choices" role="group" aria-label="Per quanto tempo">
            {durations.map(([count, label]) => (
              <button
                key={count}
                type="button"
                aria-pressed={days === count}
                onClick={() => setDays(count)}
              >
                {label}
              </button>
            ))}
          </div>
          <div className="actions">
            <button className="button" disabled={busy || !allowed.length}>
              Concedi l’accesso
            </button>
            <button
              type="button"
              className="button"
              onClick={() => setAdding(false)}
            >
              Annulla
            </button>
          </div>
        </form>
      )}
    </section>
  );
}
