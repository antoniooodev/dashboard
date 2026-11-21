import { useEffect, useState } from "react";
import { Monitor } from "lucide-react";
import { accountEventLabels, ApiError, request } from "./model";
import { FreshLogin } from "./project-team";

interface AccountSession {
  id: string;
  browser_family: string;
  created_at: string;
  expires_at: string;
  current: boolean;
}
type AccountEvent = {
  id: string;
  kind: keyof typeof accountEventLabels;
  occurred_at: string;
};
interface SecurityData {
  canManageCredentials: boolean;
  sessions: AccountSession[];
  events: AccountEvent[];
  selected?: AccountEvent;
}
export const securityReturn = "forma:return-to-security";
const formatTime = (v: string, timezone: string) =>
  new Date(v).toLocaleString("it-IT", {
    timeZone: timezone,
    dateStyle: "short",
    timeStyle: "short",
  });

export function SecurityCenter({
  onExpired,
  timezone,
  notice,
}: {
  onExpired: () => void;
  timezone: string;
  notice?: string;
}) {
  const [data, setData] = useState<SecurityData | null>(null),
    [error, setError] = useState(""),
    [revision, setRevision] = useState(0),
    [busy, setBusy] = useState(false);
  const [confirmOthers, setConfirmOthers] = useState(false);
  const [fresh, setFresh] = useState(false);
  const [feedback, setFeedback] = useState("");
  useEffect(() => {
    const abort = new AbortController();
    request<SecurityData>("me/security" + (notice ? "?notice=" + notice : ""), {
      signal: abort.signal,
    }).then(
      (d) => {
        if (!abort.signal.aborted) setData(d);
      },
      (e) => {
        if (abort.signal.aborted) return;
        setData(null);
        if (e instanceof ApiError && e.status === 401) onExpired();
        else
          setError(
            e instanceof ApiError && e.status === 404
              ? "L’evento della notifica non è disponibile."
              : "Caricamento delle sessioni non riuscito.",
          );
      },
    );
    return () => abort.abort();
  }, [revision, onExpired, notice]);
  async function revoke(id: string) {
    setError("");
    setBusy(true);
    try {
      await request("me/sessions/" + id, { method: "DELETE" });
      setRevision((n) => n + 1);
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) onExpired();
      else setError("Revoca non riuscita. Aggiorna e riprova.");
    } finally {
      setBusy(false);
    }
  }
  async function revokeOthers() {
    setBusy(true);
    setError("");
    setFeedback("");
    try {
      const { revoked } = await request<{ revoked: number }>(
        "me/sessions/revoke-others",
        { method: "POST" },
      );
      setConfirmOthers(false);
      setFeedback(
        revoked === 0
          ? "Le altre sessioni risultano già disconnesse."
          : revoked === 1
            ? "Revocata 1 sessione."
            : "Revocate " + revoked + " sessioni.",
      );
      setRevision((n) => n + 1);
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) onExpired();
      else if (e instanceof ApiError && e.status === 428) {
        setConfirmOthers(false);
        setFresh(true);
      } else setError("Revoca non riuscita. Aggiorna e riprova.");
    } finally {
      setBusy(false);
    }
  }
  async function manageCredentials(action: "password" | "authenticator") {
    setError("");
    setBusy(true);
    try {
      const { authorizationUrl } = await request<{ authorizationUrl: string }>(
        "me/security/actions/" + action,
        { method: "POST" },
      );
      window.location.assign(authorizationUrl);
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) onExpired();
      else setError("Impossibile aprire la gestione delle credenziali.");
      setBusy(false);
    }
  }
  return (
    <section>
      {error && (
        <p role="alert" className="error">
          {error}{" "}
          <button
            onClick={() => {
              setError("");
              setRevision((n) => n + 1);
            }}
          >
            Aggiorna
          </button>
        </p>
      )}
      {!data && !error && <p role="status">Caricamento sessioni…</p>}
      {data && (
        <>
          {data.canManageCredentials && (
            <fieldset className="security-credential-actions" disabled={busy}>
              <legend>Credenziali</legend>
              <button
                className="secondary"
                onClick={() => void manageCredentials("password")}
              >
                Cambia password
              </button>
              <button
                className="secondary"
                onClick={() => void manageCredentials("authenticator")}
              >
                Configura autenticatore
              </button>
            </fieldset>
          )}
          {data.selected && (
            <>
              <h3>Evento della notifica</h3>
              <div className="task-row">
                <div className="row-body">
                  <strong>{accountEventLabels[data.selected.kind]}</strong>
                  <small>
                    {formatTime(data.selected.occurred_at, timezone)}
                  </small>
                </div>
              </div>
            </>
          )}
          <h3>Sessioni attive</h3>
          {feedback && <p role="status">{feedback}</p>}
          {fresh ? (
            <FreshLogin
              bindSession
              description="Conferma l’accesso prima di revocare le altre sessioni."
              beforeRedirect={() => sessionStorage.setItem(securityReturn, "1")}
              confirmed={() => {
                setFresh(false);
                setRevision((n) => n + 1);
              }}
            />
          ) : confirmOthers ? (
            <fieldset className="security-credential-actions" disabled={busy}>
              <legend>Revocare tutte le altre sessioni?</legend>
              <p>La revoca disconnette gli altri dispositivi da Forma.</p>
              <button
                className="primary"
                type="button"
                onClick={() => void revokeOthers()}
              >
                Conferma revoca delle altre sessioni
              </button>
              <button
                className="secondary"
                type="button"
                onClick={() => setConfirmOthers(false)}
              >
                Annulla
              </button>
            </fieldset>
          ) : (
            data.sessions.some((item) => !item.current) && (
              <button
                className="secondary"
                type="button"
                disabled={busy}
                onClick={() => {
                  setFeedback("");
                  setConfirmOthers(true);
                }}
              >
                Revoca tutte le altre sessioni
              </button>
            )
          )}
          {data.sessions.map((s) => (
            <div className="task-row" key={s.id}>
              <Monitor size={17} />
              <div className="row-body">
                <strong>
                  {s.browser_family === "Unknown"
                    ? "Browser"
                    : s.browser_family}
                  {s.current ? " · Sessione corrente" : ""}
                </strong>
                <small>Scade il {formatTime(s.expires_at, timezone)}</small>
              </div>
              {!s.current && (
                <button
                  className="secondary"
                  disabled={busy || confirmOthers}
                  onClick={() => revoke(s.id)}
                >
                  Revoca
                </button>
              )}
            </div>
          ))}
          <h3>Eventi recenti</h3>
          {data.events
            .filter((e) => e.id !== data.selected?.id)
            .map((e) => (
              <div key={e.id} className="task-row">
                <div className="row-body">
                  <strong>{accountEventLabels[e.kind]}</strong>
                  <small>{formatTime(e.occurred_at, timezone)}</small>
                </div>
              </div>
            ))}
        </>
      )}
    </section>
  );
}
