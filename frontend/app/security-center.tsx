import { useEffect, useState } from "react";
import {
  Copy,
  KeyRound,
  Mail,
  Monitor,
  ShieldCheck,
  Smartphone,
} from "./icons";
import { accountEventLabels, ApiError, request } from "./model";
import { rememberReturn } from "./sign-in";
import { AccountSecurityPolicy } from "./account-security-policy";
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
type SecurityActivity = Partial<Record<AccountEvent["kind"], number>> & {
  starts_at: string;
  ends_at: string;
};
interface SecurityData {
  canManageCredentials: boolean;
  canEnrollPasskey?: true;
  canChangeRecoveryEmail?: true;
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

function SecurityActivityReport({
  timezone,
  onExpired,
  revision,
}: {
  timezone: string;
  onExpired: () => void;
  revision: number;
}) {
  const [report, setReport] = useState<SecurityActivity | null>(null);
  const [error, setError] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const abort = new AbortController();
    request<SecurityActivity>("me/security/activity", { signal: abort.signal })
      .then((result) => {
        if (!abort.signal.aborted) setReport(result);
      })
      .catch((reason) => {
        if (abort.signal.aborted) return;
        setReport(null);
        if (reason instanceof ApiError && reason.status === 401) onExpired();
        else setError(true);
      });
    return () => abort.abort();
  }, [onExpired, revision, retry]);

  return (
    <section className="settings-group" aria-labelledby="sec-activity">
      <h3 id="sec-activity">Attività di sicurezza negli ultimi 30 giorni</h3>
      {report ? (
        <>
          <p className="settings-meta">
            Dal {formatTime(report.starts_at, timezone)} al{" "}
            {formatTime(report.ends_at, timezone)}
          </p>
          <dl>
            <div className="settings-row">
              <dt>Accessi effettuati</dt>
              <dd>{report.signed_in}</dd>
            </div>
            <div className="settings-row">
              <dt>Disconnessioni</dt>
              <dd>{report.signed_out}</dd>
            </div>
            <div className="settings-row">
              <dt>Eventi di revoca delle sessioni</dt>
              <dd>{report.session_revoked}</dd>
            </div>
            <div className="settings-row">
              <dt>Nuovi tipi di browser</dt>
              <dd>{report.new_browser ?? 0}</dd>
            </div>
            <div className="settings-row">
              <dt>Avvisi per accessi ravvicinati</dt>
              <dd>{report.sign_in_burst ?? 0}</dd>
            </div>
          </dl>
        </>
      ) : error ? (
        <div className="settings-row">
          <p role="alert">Impossibile caricare il riepilogo di sicurezza.</p>
          <button
            type="button"
            className="secondary"
            onClick={() => {
              setError(false);
              setRetry((value) => value + 1);
            }}
          >
            Riprova
          </button>
        </div>
      ) : (
        <p role="status">Caricamento del riepilogo di sicurezza…</p>
      )}
    </section>
  );
}

export function SecurityCenter({
  accountId,
  onExpired,
  timezone,
  notice,
}: {
  accountId?: string;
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
  async function manageCredentials(
    action: "password" | "authenticator" | "recovery-email" | "passkey",
  ) {
    setError("");
    setBusy(true);
    try {
      const { authorizationUrl } = await request<{ authorizationUrl: string }>(
        "me/security/actions/" + action,
        { method: "POST" },
      );
      if (action === "recovery-email")
        sessionStorage.setItem(securityReturn, "1");
      rememberReturn();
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
        <div className="security-center">
          {accountId && (
            <section className="settings-group" aria-labelledby="sec-account">
              <h3 id="sec-account">Identificativo del mio account</h3>
              <div className="settings-row">
                <span className="settings-label">
                  ID account
                  <small>
                    Usalo per ricevere una delega o una proposta di successione.
                  </small>
                </span>
                <span className="account-id-field">
                  <label className="visually-hidden" htmlFor="sec-account-id">
                    ID account
                  </label>
                  <input
                    id="sec-account-id"
                    readOnly
                    value={accountId}
                    onFocus={(e) => e.currentTarget.select()}
                  />
                  <button
                    type="button"
                    className="secondary"
                    onClick={() => {
                      void navigator.clipboard
                        ?.writeText(accountId)
                        .then(() => setFeedback("ID account copiato."))
                        .catch(() => undefined);
                    }}
                  >
                    <Copy size={14} aria-hidden="true" />
                    Copia
                  </button>
                </span>
              </div>
            </section>
          )}
          {(data.canManageCredentials || data.canChangeRecoveryEmail) && (
            <section className="settings-group" aria-labelledby="sec-access">
              <h3 id="sec-access">Accesso</h3>
              {data.canManageCredentials && (
                <>
                  <div className="settings-row">
                    <span className="settings-label">
                      <KeyRound size={16} aria-hidden="true" />
                      Password
                    </span>
                    <button
                      type="button"
                      className="secondary"
                      disabled={busy}
                      onClick={() => void manageCredentials("password")}
                    >
                      Cambia password
                    </button>
                  </div>
                  <div className="settings-row">
                    <span className="settings-label">
                      <Smartphone size={16} aria-hidden="true" />
                      Autenticatore
                    </span>
                    <button
                      type="button"
                      className="secondary"
                      disabled={busy}
                      onClick={() => void manageCredentials("authenticator")}
                    >
                      Configura autenticatore
                    </button>
                  </div>
                </>
              )}
              {data.canEnrollPasskey && (
                <div className="settings-row">
                  <span className="settings-label">
                    <KeyRound size={16} aria-hidden="true" />
                    Passkey
                  </span>
                  <button
                    type="button"
                    className="secondary"
                    disabled={busy}
                    onClick={() => void manageCredentials("passkey")}
                  >
                    Registra passkey
                  </button>
                </div>
              )}
              {data.canChangeRecoveryEmail && (
                <div
                  className="settings-row"
                  role="group"
                  aria-labelledby="sec-recovery"
                  aria-describedby="sec-recovery-help"
                >
                  <span className="settings-label">
                    <Mail size={16} aria-hidden="true" />
                    <span id="sec-recovery">Email di recupero</span>
                    <small id="sec-recovery-help">
                      La nuova email diventa attiva dopo la conferma del link.
                    </small>
                  </span>
                  <button
                    type="button"
                    className="secondary"
                    disabled={busy}
                    onClick={() => void manageCredentials("recovery-email")}
                  >
                    Cambia email di recupero
                  </button>
                </div>
              )}
            </section>
          )}
          {data.selected && (
            <section className="settings-group" aria-labelledby="sec-selected">
              <h3 id="sec-selected">Evento della notifica</h3>
              <div className="settings-row">
                <span className="settings-label">
                  <ShieldCheck size={16} aria-hidden="true" />
                  {accountEventLabels[data.selected.kind]}
                </span>
                <small className="settings-meta">
                  {formatTime(data.selected.occurred_at, timezone)}
                </small>
              </div>
            </section>
          )}
          <section className="settings-group" aria-labelledby="sec-sessions">
            <div className="settings-group-head">
              <h3 id="sec-sessions">Sessioni attive</h3>
              {!fresh &&
                !confirmOthers &&
                data.sessions.some((item) => !item.current) && (
                  <button
                    className="text-btn"
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      setFeedback("");
                      setConfirmOthers(true);
                    }}
                  >
                    Revoca tutte le altre sessioni
                  </button>
                )}
            </div>
            {feedback && (
              <p role="status" className="settings-feedback">
                {feedback}
              </p>
            )}
            {fresh && (
              <FreshLogin
                bindSession
                description="Conferma l’accesso prima di revocare le altre sessioni."
                beforeRedirect={() =>
                  sessionStorage.setItem(securityReturn, "1")
                }
                confirmed={() => {
                  setFresh(false);
                  setRevision((n) => n + 1);
                }}
              />
            )}
            {!fresh && confirmOthers && (
              <fieldset className="settings-confirm" disabled={busy}>
                <legend>Revocare tutte le altre sessioni?</legend>
                <p>La revoca disconnette gli altri dispositivi da Forma.</p>
                <span className="settings-confirm-actions">
                  <button
                    className="secondary"
                    type="button"
                    onClick={() => setConfirmOthers(false)}
                  >
                    Annulla
                  </button>
                  <button
                    className="danger"
                    type="button"
                    onClick={() => void revokeOthers()}
                  >
                    Conferma revoca delle altre sessioni
                  </button>
                </span>
              </fieldset>
            )}
            {data.sessions.map((s) => (
              <div className="settings-row" key={s.id}>
                <span className="settings-label">
                  <Monitor size={16} aria-hidden="true" />
                  <span>
                    {s.browser_family === "Unknown"
                      ? "Browser"
                      : s.browser_family}
                    {s.current && (
                      <span className="settings-badge">Sessione corrente</span>
                    )}
                    <small>Scade il {formatTime(s.expires_at, timezone)}</small>
                  </span>
                </span>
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
          </section>
          <AccountSecurityPolicy
            key={"policy/" + accountId}
            onExpired={onExpired}
          />
          <SecurityActivityReport
            key={"activity/" + accountId}
            timezone={timezone}
            onExpired={onExpired}
            revision={revision}
          />
          <section className="settings-group" aria-labelledby="sec-events">
            <h3 id="sec-events">Eventi recenti</h3>
            {data.events
              .filter((e) => e.id !== data.selected?.id)
              .map((e) => (
                <div key={e.id} className="settings-row">
                  <span className="settings-label">
                    <i className="settings-dot" aria-hidden="true" />
                    {accountEventLabels[e.kind]}
                  </span>
                  <small className="settings-meta">
                    {formatTime(e.occurred_at, timezone)}
                  </small>
                </div>
              ))}
          </section>
        </div>
      )}
    </section>
  );
}
