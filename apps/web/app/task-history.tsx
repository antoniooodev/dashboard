import { useEffect, useState } from "react";
import { ApiError, request, statusLabels, type TaskStatus } from "./model";

interface Transition {
  version: number;
  kind: "status" | "assignment";
  previous_assignee: string | null;
  assignee: string | null;
  previous_status: TaskStatus;
  status: TaskStatus;
  changed_at: string;
}

export function TaskHistory({
  path,
  timezone,
  expire,
  shared = false,
}: {
  path: string;
  timezone: string;
  expire: () => void;
  shared?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [before, setBefore] = useState<number | null>(null);
  const [next, setNext] = useState<number | null>(null);
  const [entries, setEntries] = useState<Transition[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!open) return;
    const abort = new AbortController();
    setBusy(true);
    setError("");
    request<{ entries: Transition[]; nextBefore: number | null }>(
      path + (before ? "?before=" + before : ""),
      { signal: abort.signal },
    ).then(
      (page) => {
        if (abort.signal.aborted) return;
        setEntries((older) =>
          before ? [...older, ...page.entries] : page.entries,
        );
        setNext(page.nextBefore);
        setBusy(false);
      },
      (e) => {
        if (abort.signal.aborted) return;
        setBusy(false);
        if (e instanceof ApiError && e.status === 401) expire();
        else {
          if (e instanceof ApiError && (e.status === 403 || e.status === 404)) {
            setEntries([]);
            setNext(null);
          }
          setError("Impossibile leggere la cronologia.");
        }
      },
    );
    return () => abort.abort();
  }, [path, before, open, attempt, expire]);
  const format = new Intl.DateTimeFormat("it-IT", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: timezone,
  });
  return (
    <details
      className="task-history"
      onToggle={(e) => {
        const expanded = e.currentTarget.open;
        if (!expanded) {
          setBefore(null);
          setEntries([]);
          setNext(null);
          setError("");
        }
        setOpen(expanded);
      }}
    >
      <summary>
        {shared ? "Cronologia attività" : "Cronologia degli stati"}
      </summary>
      {open && (
        <>
          {entries.length > 0 && (
            <ol tabIndex={0} aria-label="Modifiche, dalla più recente">
              {entries.map((entry) => (
                <li key={entry.version}>
                  <span>
                    {entry.kind === "assignment"
                      ? entry.assignee
                        ? "Assegnata a " + entry.assignee
                        : "Assegnazione rimossa"
                      : statusLabels[entry.previous_status] +
                        " → " +
                        statusLabels[entry.status]}
                  </span>
                  <time dateTime={entry.changed_at}>
                    {format.format(new Date(entry.changed_at))}
                  </time>
                </li>
              ))}
            </ol>
          )}
          {busy ? (
            <p role="status">Caricamento cronologia…</p>
          ) : error ? (
            <>
              <p role="alert">{error}</p>
              <button
                type="button"
                className="secondary"
                onClick={() => setAttempt((n) => n + 1)}
              >
                Riprova
              </button>
            </>
          ) : next ? (
            <button
              type="button"
              className="secondary"
              onClick={() => setBefore(next)}
            >
              Mostra precedenti
            </button>
          ) : (
            !entries.length && <p>Nessun cambio di stato registrato.</p>
          )}
        </>
      )}
    </details>
  );
}
