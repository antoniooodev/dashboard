import { useEffect, useState } from "react";
import { Monitor } from "lucide-react";
import { ApiError, request } from "./model";

interface AccountSession {
  id: string;
  browser_family: string;
  created_at: string;
  expires_at: string;
  current: boolean;
}
const labels = {
  signed_in: "Accesso effettuato",
  signed_out: "Disconnessione",
  session_revoked: "Sessione revocata",
};
interface SecurityData {
  sessions: AccountSession[];
  events: { id: string; kind: keyof typeof labels; occurred_at: string }[];
}
const formatTime = (v: string, timezone: string) =>
  new Date(v).toLocaleString("it-IT", {
    timeZone: timezone,
    dateStyle: "short",
    timeStyle: "short",
  });

export function SecurityCenter({
  onExpired,
  timezone,
}: {
  onExpired: () => void;
  timezone: string;
}) {
  const [data, setData] = useState<SecurityData | null>(null),
    [error, setError] = useState(""),
    [revision, setRevision] = useState(0),
    [busy, setBusy] = useState(false);
  useEffect(() => {
    const abort = new AbortController();
    request<SecurityData>("me/security", { signal: abort.signal }).then(
      (d) => {
        if (!abort.signal.aborted) setData(d);
      },
      (e) => {
        if (abort.signal.aborted) return;
        setData(null);
        if (e instanceof ApiError && e.status === 401) onExpired();
        else setError("Caricamento delle sessioni non riuscito.");
      },
    );
    return () => abort.abort();
  }, [revision, onExpired]);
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
          <h3>Sessioni attive</h3>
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
                  disabled={busy}
                  onClick={() => revoke(s.id)}
                >
                  Revoca
                </button>
              )}
            </div>
          ))}
          <h3>Eventi recenti</h3>
          {data.events.map((e) => (
            <div key={e.id} className="task-row">
              <div className="row-body">
                <strong>{labels[e.kind]}</strong>
                <small>{formatTime(e.occurred_at, timezone)}</small>
              </div>
            </div>
          ))}
        </>
      )}
    </section>
  );
}
