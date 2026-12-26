import { useState } from "react";
import { request } from "../../model";
import { Confirm } from "../amministrazione/parts";
import { useReceipt, useResource, useScreen } from "../workspace";
import { useChange, useMoment } from "./parts";
import { SubjectSheet } from "./subject-sheet";

interface Credential {
  id: string;
  label: string;
  expires_at: string;
}
const lifetimes = {
  15: "15 minuti",
  60: "1 ora",
  480: "8 ore",
  1440: "24 ore",
};

/** The token appears once, stays in memory and leaves with the sheet. */
export function KeysSheet({ workspace }: { workspace: string }) {
  const { revision } = useScreen();
  const path = `platform/workspaces/${workspace}/service-credentials`;
  const resource = useResource<{ items: Credential[] }>(path, revision);
  return (
    <SubjectSheet
      title="Credenziali di servizio"
      object="key"
      workspace={workspace}
      resource={resource}
    >
      {({ items }) => <Credentials path={path} items={items} />}
    </SubjectSheet>
  );
}

function Credentials({ path, items }: { path: string; items: Credential[] }) {
  const moment = useMoment();
  const receipt = useReceipt();
  const change = useChange();
  const [label, setLabel] = useState("");
  const [minutes, setMinutes] = useState(60);
  const [asking, setAsking] = useState<{
    id: string;
    replace: boolean;
  } | null>(null);
  const [token, setToken] = useState("");
  const [shown, setShown] = useState(false);
  const [copied, setCopied] = useState("");
  async function issue(name: string, replaces?: string) {
    setToken("");
    setShown(false);
    setCopied("");
    const body = JSON.stringify({ label: name, minutes, replaces });
    const saved = await change.save(
      () =>
        request<{ token?: string }>(
          `${path}/${receipt(body)["Idempotency-Key"]}`,
          { method: "PUT", body },
        ),
      "Credenziale creata.",
    );
    if (!saved) return;
    setToken(saved.value.token ?? "");
    setLabel("");
    setAsking(null);
  }
  async function revoke({ id }: Credential) {
    const saved = await change.save(
      () => request(`${path}/${id}`, { method: "DELETE" }),
      "Credenziale revocata.",
    );
    if (saved) setAsking(null);
  }
  return (
    <>
      <p>
        Permettono a un altro programma di leggere lo stato del workspace e i
        suoi moduli attivi. Non danno accesso ai contenuti.
      </p>
      {change.feedback}
      {token && (
        <section>
          <h3>Copia il codice adesso</h3>
          <p>Non si potrà più rivedere dopo aver chiuso questo foglio.</p>
          <label className="field">
            Codice
            <input
              className="input"
              readOnly
              type={shown ? "text" : "password"}
              autoComplete="off"
              value={token}
            />
          </label>
          <div role="status">{copied && <p>{copied}</p>}</div>
          <div className="actions">
            <button
              type="button"
              className="button primary"
              onClick={() =>
                void navigator.clipboard.writeText(token).then(
                  () => setCopied("Copiato."),
                  () => {
                    setShown(true);
                    setCopied("Non riesco a copiarlo. Selezionalo a mano.");
                  },
                )
              }
            >
              Copia
            </button>
            <button
              type="button"
              className="button"
              onClick={() => setShown(!shown)}
            >
              {shown ? "Nascondi" : "Mostra"}
            </button>
          </div>
        </section>
      )}
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void issue(label.trim());
        }}
      >
        <label className="field">
          A cosa serve
          <input
            className="input"
            required
            maxLength={100}
            value={label}
            onChange={({ target }) => setLabel(target.value)}
          />
        </label>
        <label className="field">
          Durata
          <select
            className="input"
            value={minutes}
            onChange={({ target }) => setMinutes(Number(target.value))}
          >
            {Object.entries(lifetimes).map(([value, name]) => (
              <option key={value} value={value}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <div className="actions">
          <button className="button" disabled={change.busy || !label.trim()}>
            Crea la credenziale
          </button>
        </div>
      </form>
      {items.length > 0 && (
        <section>
          <h3>Attive</h3>
          <ul className="settings-list">
            {items.map((item) => (
              <li key={item.id}>
                <div>
                  <strong>{item.label}</strong>
                  <span>Scade il {moment(item.expires_at)}</span>
                </div>
                {asking?.id === item.id ? (
                  <Confirm
                    label={`${asking.replace ? "Sostituisci" : "Revoca"} ${item.label}?`}
                    effect={
                      asking.replace
                        ? "Il codice attuale smette di funzionare e ne ricevi uno nuovo, con la durata scelta qui sopra."
                        : "Il programma che la usa smette subito di leggere."
                    }
                    action={asking.replace ? "Sostituisci" : "Revoca"}
                    busy={change.busy}
                    confirm={() =>
                      void (asking.replace
                        ? issue(item.label, item.id)
                        : revoke(item))
                    }
                    cancel={() => setAsking(null)}
                  />
                ) : (
                  <div className="actions">
                    <button
                      type="button"
                      className="button"
                      onClick={() => setAsking({ id: item.id, replace: true })}
                    >
                      Sostituisci
                      <span className="visually-hidden"> {item.label}</span>
                    </button>
                    <button
                      type="button"
                      className="button"
                      onClick={() => setAsking({ id: item.id, replace: false })}
                    >
                      Revoca
                      <span className="visually-hidden"> {item.label}</span>
                    </button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
