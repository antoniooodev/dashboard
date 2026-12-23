import { useEffect, useRef, useState } from "react";
import { accountEventLabels, ApiError, request } from "./model";
import { ListFilter } from "./icons";
import { NotificationDeliverySettings } from "./notification-delivery-settings";
import { PropertyChip } from "./composer-ui";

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
      source: "storage";
      event_day: null;
      kind: "storage_warning" | "storage_full";
    }
  | {
      source: "chat";
      event_day: null;
      kind: "chat_message" | "chat_mention";
      message_sequence?: number;
    }
  | { source: "notes"; event_day: null; kind: "note_mention" }
  | {
      source: "finance";
      event_day: null;
      kind:
        | "expense_submitted"
        | "expense_approved"
        | "expense_rejected"
        | "expense_cancelled"
        | "expense_reimbursed";
    }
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
type SourceFilter = "all" | WorkspaceNotice["source"];
const rsvpLabels = {
  accepted: "Partecipo",
  tentative: "Forse",
  declined: "Non partecipo",
};
const labels = {
  invitation: "Invito",
  updated: "Evento modificato",
  cancelled: "Evento annullato",
  assigned: "Attività assegnata",
  due: "In scadenza oggi",
  overdue: "Scadenza superata",
  expense_submitted: "Da esaminare",
  expense_approved: "Approvata",
  expense_rejected: "Rifiutata",
  expense_cancelled: "Annullata",
  expense_reimbursed: "Rimborso registrato",
  storage_warning: "Quota quasi esaurita",
  storage_full: "Quota esaurita",
  chat_message: "Messaggio",
  chat_mention: "Menzione in Chat",
  note_mention: "Menzione in una nota",
};

type NotificationProps = {
  workspace: string;
  chatEnabled: boolean;
  notesEnabled: boolean;
  zone: string;
  refresh: number;
  expire: () => void;
  changed: () => void;
  open: (notice: Notice, signal: AbortSignal) => void | Promise<void>;
};

export function Notifications(props: NotificationProps) {
  const [account, setAccount] = useState(false);
  const [unread, setUnread] = useState(false);
  const [source, setSource] = useState<SourceFilter>("all");
  const [chatRevision, setChatRevision] = useState(0);
  useEffect(() => {
    if (!props.workspace || !props.chatEnabled) return;
    const stream = new EventSource(
      "/api/chat/v1/workspaces/" + props.workspace + "/events",
    );
    stream.addEventListener("update", () =>
      setChatRevision((value) => value + 1),
    );
    stream.addEventListener("revoked", () => {
      stream.close();
      setChatRevision((value) => value + 1);
    });
    return () => stream.close();
  }, [props.workspace, props.chatEnabled]);
  const filterButton = useRef<HTMLButtonElement>(null);
  const security = account || !props.workspace;
  const workspaceSource = security ? "all" : source;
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
      <div className="filter-bar" role="group" aria-label="Filtro notifiche">
        <button
          className="secondary"
          type="button"
          ref={unread ? undefined : filterButton}
          aria-pressed={!unread}
          onClick={() => setUnread(false)}
        >
          Tutte
        </button>
        <button
          className="secondary"
          type="button"
          ref={unread ? filterButton : undefined}
          aria-pressed={unread}
          onClick={() => setUnread(true)}
        >
          Da leggere
        </button>
        {!security && (
          <PropertyChip icon={<ListFilter />} label="Tipo di notifica">
            <select
              value={source}
              onChange={(event) =>
                setSource(event.target.value as SourceFilter)
              }
            >
              <option value="all">Tutti i tipi</option>
              <option value="calendar">Eventi</option>
              <option value="assignment">Assegnazioni</option>
              <option value="deadline">Scadenze</option>
              <option value="finance">Rimborsi</option>
              <option value="storage">Spazio</option>
              {props.chatEnabled && <option value="chat">Chat</option>}
              {props.notesEnabled && <option value="notes">Note</option>}
            </select>
          </PropertyChip>
        )}
      </div>
      {!security && (
        <NotificationDeliverySettings
          key={props.workspace}
          workspace={props.workspace}
          zone={props.zone}
          expire={props.expire}
        />
      )}
      <NotificationList
        key={`${security ? "account" : props.workspace}:${unread}:${workspaceSource}`}
        {...props}
        workspace={security ? "" : props.workspace}
        refresh={props.refresh + chatRevision}
        source={workspaceSource}
        unread={unread}
        focusFilter={() => filterButton.current?.focus()}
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
  unread,
  source,
  focusFilter,
}: NotificationProps & {
  unread: boolean;
  source: SourceFilter;
  focusFilter: () => void;
}) {
  const [pages, setPages] = useState<string[]>([]);
  const [result, setResult] = useState<NoticePage | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [announcement, setAnnouncement] = useState("");
  const before = pages.at(-1);
  const path = "me/notifications";
  const query = new URLSearchParams({
    ...(workspace ? { workspace } : {}),
    ...(before ? { before } : {}),
    ...(unread ? { status: "unread" } : {}),
    ...(source !== "all" ? { source } : {}),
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
        if (controller.signal.aborted) return;
        if (unread && before && !rows.items.length) {
          setPages([]);
          return;
        }
        setResult(rows);
      },
      (reason) => {
        if (controller.signal.aborted) return;
        if (reason instanceof ApiError && reason.status === 401) expire();
        else setError("Impossibile caricare le notifiche.");
      },
    );
    return () => controller.abort();
  }, [listPath, refresh, expire, attempt, unread, before]);
  /** Answers a calendar invitation straight from the inbox. */
  async function rsvp(notice: Notice, response: keyof typeof rsvpLabels) {
    if (notice.source !== "calendar" || action.current) return;
    setBusy(true);
    setAnnouncement("");
    const event =
      "workspaces/" + workspace + "/calendar/events/" + notice.resource_id;
    try {
      const current = await request<{ version: number }>(event);
      await request(event + "/rsvp", {
        method: "PUT",
        body: JSON.stringify({ version: current.version, response }),
      });
      setAnnouncement("Risposta inviata: " + rsvpLabels[response] + ".");
      changed();
    } catch (reason) {
      if (reason instanceof ApiError && reason.status === 401) expire();
      else setAnnouncement("Impossibile rispondere all’invito. Riprova.");
    } finally {
      setBusy(false);
    }
  }
  async function act(notice: Notice, markButton?: HTMLButtonElement) {
    if (action.current) return;
    const controller = new AbortController();
    action.current = controller;
    const restoreFocus = document.activeElement === markButton;
    setBusy(true);
    setAnnouncement("");
    try {
      if (markButton) {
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
        // Acknowledging a notice refreshes the inbox even if its scope changes.
        await request(readPath, { method: "PUT" });
        changed();
        if (controller.signal.aborted) return;
        setAnnouncement(
          notice.source === "calendar"
            ? "Notifiche fino a qui segnate come lette."
            : "Notifica segnata come letta.",
        );
      } else {
        await open(notice, controller.signal);
      }
    } catch (reason) {
      if (controller.signal.aborted) return;
      if (reason instanceof ApiError && reason.status === 401) expire();
      else {
        setResult(null);
        setError(
          markButton
            ? "Impossibile aggiornare la notifica."
            : "La risorsa della notifica non è disponibile.",
        );
      }
    } finally {
      if (!controller.signal.aborted) {
        action.current = null;
        setBusy(false);
        if (
          restoreFocus &&
          (document.activeElement === markButton ||
            document.activeElement === document.body)
        )
          focusFilter();
      }
    }
  }
  return (
    <>
      <span className="visually-hidden" role="status">
        {announcement}
      </span>
      {error && (
        <p role="alert">
          {error}{" "}
          <button onClick={() => setAttempt((n) => n + 1)}>Riprova</button>
        </p>
      )}
      {!result && !error && <p role="status">Caricamento notifiche…</p>}
      {result && (
        <>
          {!result.items.length && (
            <p role="status" className="empty">
              {unread ? "Nessuna notifica da leggere." : "Nessuna notifica."}
            </p>
          )}
          <div className="list">
            {result.items.map((n) => (
              <div className="event-notice" key={n.source + ":" + n.id}>
                <button
                  className="agenda-row"
                  disabled={busy}
                  onClick={() => void act(n)}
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
                {n.source === "calendar" && n.kind === "invitation" && (
                  <span
                    className="notice-rsvp"
                    role="group"
                    aria-label={"Rispondi all’invito " + n.title}
                  >
                    {(["accepted", "tentative", "declined"] as const).map(
                      (response) => (
                        <button
                          key={response}
                          type="button"
                          className="secondary"
                          disabled={busy}
                          onClick={() => void rsvp(n, response)}
                        >
                          {rsvpLabels[response]}
                        </button>
                      ),
                    )}
                  </span>
                )}
                {!n.is_read && (
                  <button
                    className="secondary"
                    disabled={busy}
                    onClick={(event) => void act(n, event.currentTarget)}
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
              disabled={busy}
              onClick={() => setPages((p) => p.slice(0, -1))}
            >
              Più recenti
            </button>
          )}
          {result.next && (
            <button
              className="secondary"
              disabled={busy}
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
