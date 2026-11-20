import { useEffect, useRef, useState } from "react";
import { accountEventLabels, ApiError, request } from "./model";

type WorkspaceNotice = {
  id: string;
  resource_id: string;
  title: string;
  occurred_at: string | null;
  is_read: boolean;
} & (
  | {
      source: "calendar";
      event_day: string;
      kind: "invitation" | "updated" | "cancelled";
    }
  | { source: "assignment"; event_day: null; kind: "assigned" }
  | {
      source: "deadline";
      event_day: null;
      kind: "due" | "overdue";
      due: string;
    }
);
type SecurityNotice = {
  source: "security";
  id: string;
  kind: keyof typeof accountEventLabels;
  occurred_at: string;
  is_read: boolean;
};
type Notice = WorkspaceNotice | SecurityNotice;
type NoticePage = { items: Notice[]; next: string | null };
const labels = {
  invitation: "Invito",
  updated: "Evento modificato",
  cancelled: "Evento annullato",
  assigned: "Attività assegnata",
  due: "In scadenza oggi",
  overdue: "Scadenza superata",
};

type NotificationProps = {
  workspace: string;
  zone: string;
  refresh: number;
  expire: () => void;
  changed: () => void;
  open: (notice: Notice, signal: AbortSignal) => void | Promise<void>;
};

export function Notifications(props: NotificationProps) {
  const [account, setAccount] = useState(false);
  const security = account || !props.workspace;
  return (
    <>
      {props.workspace ? (
        <div className="tabs" role="group" aria-label="Ambito notifiche">
          <button
            type="button"
            aria-pressed={!security}
            onClick={() => setAccount(false)}
          >
            Workspace
          </button>
          <button
            type="button"
            aria-pressed={security}
            onClick={() => setAccount(true)}
          >
            Sicurezza account
          </button>
        </div>
      ) : (
        <h3>Sicurezza account</h3>
      )}
      <NotificationList
        key={security ? "account" : props.workspace}
        {...props}
        workspace={security ? "" : props.workspace}
      />
    </>
  );
}

function NotificationList({
  workspace,
  zone,
  refresh,
  expire,
  changed,
  open,
}: NotificationProps) {
  const [pages, setPages] = useState<string[]>([]);
  const [result, setResult] = useState<NoticePage | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const before = pages.at(-1);
  const path = "me/notifications";
  const query = new URLSearchParams({
    ...(workspace ? { workspace } : {}),
    ...(before ? { before } : {}),
  }).toString();
  const listPath =
    (workspace ? path : path + "/security") + (query ? "?" + query : "");
  const action = useRef<AbortController>(null);
  useEffect(() => () => action.current?.abort(), []);
  useEffect(() => {
    const controller = new AbortController();
    setResult(null);
    setError("");
    request<NoticePage>(listPath, {
      signal: controller.signal,
    }).then(
      (rows) => {
        if (!controller.signal.aborted) setResult(rows);
      },
      (reason) => {
        if (controller.signal.aborted) return;
        if (reason instanceof ApiError && reason.status === 401) expire();
        else setError("Impossibile caricare le notifiche.");
      },
    );
    return () => controller.abort();
  }, [listPath, refresh, expire, attempt]);
  async function act(notice: Notice, markAsRead: boolean) {
    if (busy) return;
    const controller = new AbortController();
    action.current = controller;
    setBusy(true);
    try {
      if (markAsRead) {
        const readPath =
          notice.source === "security"
            ? path + "/security/" + notice.id + "/read"
            : notice.source === "calendar"
              ? "workspaces/" +
                workspace +
                "/calendar/notifications/" +
                notice.id +
                "/read"
              : path +
                "/" +
                notice.source +
                "/" +
                notice.id +
                "/read?workspace=" +
                workspace;
        await request(readPath, { method: "PUT", signal: controller.signal });
        if (!controller.signal.aborted) changed();
      } else {
        await open(notice, controller.signal);
      }
    } catch (reason) {
      if (controller.signal.aborted) return;
      if (reason instanceof ApiError && reason.status === 401) expire();
      else {
        setResult(null);
        setError(
          markAsRead
            ? "Impossibile aggiornare la notifica."
            : "La risorsa della notifica non è disponibile.",
        );
      }
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }
  return (
    <>
      {error && (
        <p role="alert">
          {error}{" "}
          <button onClick={() => setAttempt((n) => n + 1)}>Riprova</button>
        </p>
      )}
      {!result && !error && <p role="status">Caricamento notifiche…</p>}
      {result && (
        <>
          {!result.items.length && <p>Nessuna notifica.</p>}
          <div className="list">
            {result.items.map((n) => (
              <div className="event-notice" key={n.source + ":" + n.id}>
                <button
                  className="agenda-row"
                  disabled={busy}
                  onClick={() => void act(n, false)}
                >
                  <span className="row-body">
                    <strong>
                      {n.source === "security"
                        ? accountEventLabels[n.kind]
                        : n.title}
                    </strong>
                    <small>
                      {n.source === "security" ? null : labels[n.kind] + " · "}
                      {n.is_read ? "Letta" : "Da leggere"}
                      {n.source === "deadline"
                        ? " · " +
                          new Date(n.due + "T12:00:00Z").toLocaleDateString(
                            "it-IT",
                            {
                              dateStyle: "medium",
                              timeZone: "UTC",
                            },
                          )
                        : n.occurred_at &&
                          " · " +
                            new Date(n.occurred_at).toLocaleString("it-IT", {
                              dateStyle: "short",
                              timeStyle: "short",
                              timeZone: zone,
                            })}
                    </small>
                  </span>
                </button>
                {!n.is_read && (
                  <button
                    className="secondary"
                    disabled={busy}
                    onClick={() => void act(n, true)}
                  >
                    {n.source === "calendar"
                      ? "Segna come letto fino a qui"
                      : "Segna come letta"}
                  </button>
                )}
              </div>
            ))}
          </div>
          {!!pages.length && (
            <button
              className="secondary"
              onClick={() => setPages((p) => p.slice(0, -1))}
            >
              Più recenti
            </button>
          )}
          {result.next && (
            <button
              className="secondary"
              onClick={() => setPages((p) => [...p, result.next!])}
            >
              Precedenti
            </button>
          )}
        </>
      )}
    </>
  );
}
