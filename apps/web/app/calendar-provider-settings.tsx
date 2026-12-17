import { useEffect, useState } from "react";
import { ApiError, request } from "./model";

export const calendarProviderLabels = {
  google: "Google Calendar",
  microsoft: "Outlook",
};
type CalendarSource = {
  provider: keyof typeof calendarProviderLabels;
  available: boolean;
  synced_at: string | null;
};

export function CalendarProviderSettings({
  workspace,
  changed,
  expire,
}: {
  workspace: string;
  changed: () => void;
  expire: () => void;
}) {
  const [sources, setSources] = useState<CalendarSource[]>([]);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [error, setError] = useState("");
  const path = `workspaces/${workspace}/calendar/providers`;

  useEffect(() => {
    const abort = new AbortController();
    request<CalendarSource[]>(path, { signal: abort.signal }).then(
      (result) => {
        if (!abort.signal.aborted) setSources(result);
      },
      (reason) => {
        if (
          !abort.signal.aborted &&
          reason instanceof ApiError &&
          reason.status === 401
        )
          expire();
      },
    );
    const locationUrl = new URL(location.href);
    const status = locationUrl.searchParams.get("calendar_sync");
    if (locationUrl.searchParams.get("w") === workspace && status) {
      locationUrl.searchParams.delete("calendar_sync");
      history.replaceState(null, "", locationUrl.pathname + locationUrl.search);
      if (status === "success") setFeedback("Calendario esterno aggiornato.");
      else if (status === "cancelled") setFeedback("Collegamento annullato.");
      else setError("Aggiornamento del calendario non riuscito. Riprova.");
    }
    return () => abort.abort();
  }, [path, workspace, expire]);

  async function update(source: CalendarSource, disconnect = false) {
    if (busy) return;
    setBusy(true);
    setError("");
    setFeedback("");
    try {
      if (disconnect) {
        await request(path + "/" + source.provider, { method: "DELETE" });
        setSources((current) =>
          current.map((item) =>
            item.provider === source.provider
              ? { ...item, synced_at: null }
              : item,
          ),
        );
        setFeedback(calendarProviderLabels[source.provider] + " scollegato.");
        changed();
      } else {
        const { authorization_url } = await request<{
          authorization_url: string;
        }>(path + "/" + source.provider + "/sync", { method: "POST" });
        location.assign(authorization_url);
      }
    } catch (reason) {
      if (reason instanceof ApiError && reason.status === 401) expire();
      else setError("Operazione non riuscita. Riprova.");
    } finally {
      setBusy(false);
    }
  }

  const visible = sources.filter(
    ({ available, synced_at }) => available || synced_at,
  );
  if (!visible.length && !feedback && !error) return null;
  return (
    <>
      <details className="detail-disclosure">
        <summary>Calendari esterni</summary>
        <p>
          Gli eventi del calendario principale compaiono nell’Agenda personale
          in sola lettura. L’aggiornamento si avvia da qui.
        </p>
        {visible.map((source) => (
          <div className="toolbar" key={source.provider}>
            {source.available && (
              <button
                type="button"
                className="secondary"
                disabled={busy}
                onClick={() => void update(source)}
              >
                {source.synced_at ? "Aggiorna " : "Collega "}
                {calendarProviderLabels[source.provider]}
              </button>
            )}
            {source.synced_at && (
              <button
                type="button"
                className="secondary"
                disabled={busy}
                onClick={() => void update(source, true)}
              >
                Scollega {calendarProviderLabels[source.provider]}
              </button>
            )}
          </div>
        ))}
      </details>
      {feedback && <p role="status">{feedback}</p>}
      {error && <p role="alert">{error}</p>}
    </>
  );
}
