import { useEffect, useState } from "react";
import { Monitor } from "lucide-react";
import { accountEventLabels, ApiError, request } from "./model";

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
  sessions: AccountSession[];
  events: AccountEvent[];
  selected?: AccountEvent;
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
