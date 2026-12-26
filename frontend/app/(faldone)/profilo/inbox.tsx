import { useRef, useState } from "react";
import { displayDay, request, type Overview } from "../../model";
import { EmblemObject, type Emblem } from "../art";
import { SectionStatus } from "../amministrazione/parts";
import { AreaSection } from "../places";
import { usePages } from "../pages";
import { useMoment } from "../piattaforma/parts";
import { ScreenLink } from "../screen-link";
import { Problem } from "../sheet";
import { useAction, useScreen } from "../workspace";

type Source =
  | "calendar"
  | "assignment"
  | "deadline"
  | "finance"
  | "storage"
  | "chat"
  | "notes"
  | "security";
export interface Notice {
  source: Source;
  id: string;
  kind: string;
  occurred_at: string | null;
  is_read: boolean;
  /** Account notices name no resource. */
  resource_id?: string;
  title?: string;
  due?: string | null;
  message_sequence?: number;
}
export interface NoticePage {
  items: Notice[];
  next: string | null;
}
const kinds: Record<string, string> = {
  invitation: "Invito",
  updated: "Appuntamento modificato",
  cancelled: "Appuntamento annullato",
  assigned: "Attività assegnata",
  due: "Scade oggi",
  overdue: "Scadenza passata",
  expense_submitted: "Da esaminare",
  expense_approved: "Approvata",
  expense_rejected: "Rifiutata",
  expense_cancelled: "Annullata",
  expense_reimbursed: "Rimborsata",
  storage_warning: "Quasi esaurito",
  storage_full: "Esaurito",
  chat_message: "Messaggio",
  chat_mention: "Ti hanno menzionato in un messaggio",
  note_mention: "Ti hanno menzionato in una nota",
};
export type AccountEvent = keyof typeof accountEvents;
const accountEvents = {
  signed_in: "Accesso",
  signed_out: "Uscita",
  session_revoked: "Dispositivo fatto uscire",
  new_browser: "Accesso da un nuovo tipo di browser",
  sign_in_burst: "Tanti accessi in poco tempo",
};
export const accountEvent = (kind: string) =>
  accountEvents[kind as AccountEvent] ?? "Evento dell’account";
const sourceLabels: Record<Source, string> = {
  calendar: "Appuntamenti",
  assignment: "Attività assegnate",
  deadline: "Scadenze",
  finance: "Rimborsi",
  storage: "Spazio per i file",
  chat: "Messaggi",
  notes: "Note",
  security: "Sicurezza dell’account",
};
const sourceObjects: Record<Source, Emblem> = {
  calendar: "calendar",
  assignment: "tasks",
  deadline: "hourglass",
  finance: "expenses",
  storage: "documents",
  chat: "messages",
  notes: "book",
  security: "key",
};
const sheets: Partial<Record<Source, string>> = {
  calendar: "event",
  assignment: "task",
  deadline: "task",
  finance: "claim",
  notes: "note",
};
export const securityNotices = "me/notifications/security";

/** Everything received. What waits for a decision is also in the queue. */
export function Inbox({
  workspace,
  modules,
  source: wanted,
  unread,
  change,
}: {
  /** People without a workspace receive only notices about their account. */
  workspace?: string;
  modules?: Overview["modules"];
  source: string;
  unread: boolean;
  change: (filters: { source?: string; unread?: boolean }) => void;
}) {
  const { refresh } = useScreen();
  const { run, busy, problem } = useAction(refresh);
  const [done, setDone] = useState("");
  const filter = useRef<HTMLButtonElement>(null);
  const enabled: Partial<Record<Source, boolean>> = {
    calendar: modules?.calendar,
    assignment: modules?.tasks,
    deadline: modules?.tasks,
    finance: modules?.finance,
    storage: modules?.storage,
    chat: modules?.chat,
    notes: modules?.notes,
    security: true,
  };
  const sources = (Object.keys(sourceLabels) as Source[]).filter(
    (source) => enabled[source],
  );
  const source = workspace
    ? sources.find((other) => other === wanted)
    : "security";
  const personal = !workspace || source === "security";
  const query = new URLSearchParams({
    ...(!personal && { workspace }),
    ...(!personal && source && { source }),
    status: unread ? "unread" : "all",
  });
  const { data, items, pager, error, retry } = usePages<NoticePage, Notice>(
    `${personal ? securityNotices : "me/notifications"}?${query}`,
    (page) => page.items,
    "before",
    "Mostra i precedenti",
  );
  async function markRead(notice: Notice) {
    setDone("");
    const saved = await run(
      () =>
        request(
          notice.source === "calendar"
            ? `workspaces/${workspace}/calendar/notifications/${notice.id}/read`
            : `me/notifications/${notice.source}/${notice.id}/read` +
                (personal ? "" : "?workspace=" + workspace),
          { method: "PUT" },
        ),
      { 404: "L’avviso non è più disponibile." },
    );
    if (!saved) return;
    setDone("Segnato come letto.");
    // The button leaves the page with its notice.
    filter.current?.focus();
  }
  return (
    <AreaSection
      object="megaphone"
      title="Avvisi ricevuti"
      summary="Quello che aspetta una tua decisione è anche in «Tocca a te»"
    >
      <div className="filters">
        <div
          className="choices track"
          role="group"
          aria-label="Avvisi da mostrare"
        >
          {[false, true].map((only) => (
            <button
              key={String(only)}
              ref={only === unread ? filter : undefined}
              type="button"
              aria-pressed={only === unread}
              onClick={() => change({ unread: only })}
            >
              {only ? "Da leggere" : "Tutti"}
            </button>
          ))}
        </div>
        {workspace && (
          <select
            className="filter"
            aria-label="Argomento"
            value={source ?? ""}
            onChange={({ target }) => change({ source: target.value })}
          >
            <option value="">Tutto il workspace</option>
            {sources.map((option) => (
              <option key={option} value={option}>
                {sourceLabels[option]}
              </option>
            ))}
          </select>
        )}
      </div>
      <div role="status">{done && <p>{done}</p>}</div>
      <Problem>{problem}</Problem>
      {!data ? (
        <SectionStatus error={error} retry={retry} />
      ) : items.length ? (
        <>
          <ul className="settings-list" aria-label="Avvisi">
            {items.map((notice) => (
              <li
                key={notice.source + notice.id}
                data-unread={!notice.is_read || undefined}
              >
                <EmblemObject name={sourceObjects[notice.source]} />
                <NoticeText notice={notice} workspace={workspace} />
                {!notice.is_read && (
                  <button
                    type="button"
                    className="button"
                    disabled={busy}
                    onClick={() => void markRead(notice)}
                  >
                    Segna come letto
                    <span className="visually-hidden">
                      {" "}
                      {noticeTitle(notice)}
                    </span>
                  </button>
                )}
              </li>
            ))}
          </ul>
          {pager}
        </>
      ) : (
        <p role="status">
          {unread ? "Hai letto tutto." : "Nessun avviso ricevuto."}
        </p>
      )}
    </AreaSection>
  );
}

const noticeTitle = ({ source, kind, title }: Notice) =>
  source === "security" ? accountEvent(kind) : (title ?? sourceLabels[source]);

function NoticeText({
  notice,
  workspace,
}: {
  notice: Notice;
  workspace?: string;
}) {
  const { open } = useScreen();
  const moment = useMoment();
  const { source, resource_id: resource } = notice;
  const facts = [
    !notice.is_read && "Da leggere",
    source !== "security" && (kinds[notice.kind] ?? sourceLabels[source]),
    notice.due
      ? displayDay(notice.due)
      : notice.occurred_at && moment(notice.occurred_at),
  ].filter(Boolean);
  const text = (
    <>
      <strong>{noticeTitle(notice)}</strong>
      <span>{facts.join(" · ")}</span>
    </>
  );
  const sheet = sheets[source];
  if (sheet && resource)
    return (
      <button
        type="button"
        className="settings-open"
        data-opens={`${sheet}:${resource}`}
        onClick={() => open(`${sheet}:${resource}`)}
      >
        {text}
      </button>
    );
  if (!workspace || source === "security") return <div>{text}</div>;
  return (
    <ScreenLink
      className="settings-open"
      href={
        source === "chat" && resource
          ? "/messaggi?" +
            new URLSearchParams({
              w: workspace,
              thread: resource,
              ...(notice.message_sequence && {
                message: String(notice.message_sequence),
              }),
            })
          : "/documenti?w=" + workspace
      }
    >
      {text}
    </ScreenLink>
  );
}
