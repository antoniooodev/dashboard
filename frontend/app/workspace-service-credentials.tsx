import { useEffect, useRef, useState } from "react";
import { ApiError, request } from "./model";
import { FreshLogin } from "./project-team";

type Credential = { id: string; label: string; expires_at: string };
type Change = { id: string; method: "PUT" | "DELETE"; body?: string };
const expires = new Intl.DateTimeFormat("it-IT", {
  dateStyle: "short",
  timeStyle: "short",
});

export function WorkspaceServiceCredentials({
  workspace,
}: {
  workspace: string;
}) {
  const path = "platform/workspaces/" + workspace + "/service-credentials";
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<Credential[] | null>(null);
  const [secret, setSecret] = useState("");
  const [show, setShow] = useState(false);
  const [label, setLabel] = useState("");
  const [minutes, setMinutes] = useState("60");
  const [rotate, setRotate] = useState<Credential | null>(null);
  const [fresh, setFresh] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [feedback, setFeedback] = useState("");
  const [revision, setRevision] = useState(0);
  const pending = useRef<Change | null>(null);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    request<{ items: Credential[] }>(path, { signal: controller.signal }).then(
      ({ items }) => {
        if (!controller.signal.aborted) setItems(items);
      },
      (reason) => {
        if (controller.signal.aborted) return;
        if (reason instanceof ApiError && reason.status === 428) setFresh(true);
        else setError("Credenziali di servizio non disponibili.");
      },
    );
    return () => controller.abort();
  }, [open, path, revision]);

  async function apply(change: Change) {
    pending.current = change;
    setBusy(true);
    setFresh(false);
    setError("");
    setFeedback("");
    try {
      const result = await request<{ token?: string } | undefined>(
        path + "/" + change.id,
        {
          method: change.method,
          body: change.body,
        },
      );
      setSecret(result?.token ?? "");
      setShow(false);
      setFeedback(
        change.method === "DELETE"
          ? "Credenziale revocata."
          : result?.token
            ? "Credenziale creata."
            : "Credenziale già creata. Ruotala per ottenere un nuovo token.",
      );
      pending.current = null;
      setRotate(null);
      setLabel("");
      setRevision((value) => value + 1);
    } catch (reason) {
      if (reason instanceof ApiError && reason.status === 428) setFresh(true);
      else {
        pending.current = null;
        setError("Impossibile aggiornare la credenziale.");
      }
    } finally {
      setBusy(false);
    }
  }

  function retry() {
    setFresh(false);
    if (pending.current) void apply(pending.current);
    else setRevision((value) => value + 1);
  }

  return (
    <details
      className="settings-group"
      onToggle={(event) => {
        setOpen(event.currentTarget.open);
        if (!event.currentTarget.open) {
          setSecret("");
          setShow(false);
        }
      }}
    >
      <summary>Credenziali di servizio</summary>
      <p>
        Accesso in sola lettura allo stato e ai moduli attivi di questo
        workspace.
      </p>
      {items && (
        <>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              const body = JSON.stringify({
                label,
                minutes: Number(minutes),
                replaces: rotate?.id,
              });
              const id =
                pending.current?.body === body
                  ? pending.current.id
                  : crypto.randomUUID();
              void apply({ id, method: "PUT", body });
            }}
          >
            <fieldset disabled={busy}>
              <legend>
                {rotate ? "Ruota credenziale" : "Nuova credenziale"}
              </legend>
              <label>
                Nome{" "}
                <input
                  value={label}
                  onChange={(event) => setLabel(event.target.value)}
                  maxLength={100}
                  required
                />
              </label>
              <label>
                Validità in minuti{" "}
                <input
                  type="number"
                  min={5}
                  max={1440}
                  required
                  value={minutes}
                  onChange={(event) => setMinutes(event.target.value)}
                />
              </label>
              <button type="submit">
                {rotate ? "Ruota credenziale" : "Crea credenziale"}
              </button>
              {rotate && (
                <button
                  type="button"
                  className="secondary"
                  onClick={() => {
                    setRotate(null);
                    setLabel("");
                  }}
                >
                  Annulla
                </button>
              )}
            </fieldset>
          </form>
          {secret && (
            <div>
              <label>
                Token{" "}
                <input
                  type={show ? "text" : "password"}
                  value={secret}
                  readOnly
                />
              </label>
              <button
                type="button"
                className="secondary"
                onClick={() => setShow(!show)}
              >
                {show ? "Nascondi token" : "Mostra token"}
              </button>
              <button
                type="button"
                className="secondary"
                onClick={() => {
                  void navigator.clipboard.writeText(secret).then(
                    () => setFeedback("Token copiato."),
                    () => setShow(true),
                  );
                }}
              >
                Copia token
              </button>
            </div>
          )}
          {items.length > 0 && (
            <ul className="list">
              {items.map((item) => (
                <li className="settings-row" key={item.id}>
                  <span>
                    {item.label} ·{" "}
                    <time dateTime={item.expires_at}>
                      {expires.format(new Date(item.expires_at))}
                    </time>
                  </span>
                  <button
                    type="button"
                    className="secondary"
                    disabled={busy}
                    onClick={() => {
                      setRotate(item);
                      setLabel(item.label);
                    }}
                  >
                    Ruota
                  </button>
                  <button
                    type="button"
                    className="secondary"
                    disabled={busy}
                    onClick={() =>
                      void apply({ id: item.id, method: "DELETE" })
                    }
                  >
                    Revoca
                  </button>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      {fresh && (
        <>
          <FreshLogin
            membership
            newTab
            description="Conferma l’accesso per gestire le credenziali."
            confirmed={retry}
          />
          <button type="button" className="secondary" onClick={retry}>
            Riprova dopo la conferma
          </button>
        </>
      )}
      {error && <p role="alert">{error}</p>}
      {feedback && <p role="status">{feedback}</p>}
    </details>
  );
}
