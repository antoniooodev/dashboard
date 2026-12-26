import { useRef, useState } from "react";
import { displayDay, request, type Overview } from "../../model";
import { type Message, msg, t } from "../../text";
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
const kinds: Record<string, Message> = {
  invitation: msg("Invitation"),
  updated: msg("Event changed"),
  cancelled: msg("Event cancelled"),
  assigned: msg("Task assigned"),
  due: msg("Due today"),
  overdue: msg("Past due"),
  expense_submitted: msg("To review"),
  expense_approved: msg("Approved"),
  expense_rejected: msg("Refused"),
  expense_cancelled: msg("Cancelled::expense"),
  expense_reimbursed: msg("Reimbursed"),
  storage_warning: msg("Almost used up"),
  storage_full: msg("Used up"),
  chat_message: msg("Message"),
  chat_mention: msg("You were mentioned in a message"),
  note_mention: msg("You were mentioned in a note"),
};
export type AccountEvent = keyof typeof accountEvents;
const accountEvents = {
  signed_in: msg("Sign-in::alert"),
  signed_out: msg("Sign-out"),
  session_revoked: msg("Device signed out"),
  new_browser: msg("Sign-in from a new kind of browser"),
  sign_in_burst: msg("Many sign-ins in a short time"),
};
export const accountEvent = (kind: string) =>
  t(accountEvents[kind as AccountEvent] ?? msg("Account event"));
const sourceLabels: Record<Source, Message> = {
  calendar: msg("Events"),
  assignment: msg("Assigned tasks"),
  deadline: msg("Due dates"),
  finance: msg("Reimbursements"),
  storage: msg("Space for files"),
  chat: msg("Messages"),
  notes: msg("Notes"),
  security: msg("Account security"),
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
    t("Show earlier ones"),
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
      { 404: msg("The alert is no longer available.") },
    );
    if (!saved) return;
    setDone(t("Marked as read."));
    // The button leaves the page with its notice.
    filter.current?.focus();
  }
  return (
    <AreaSection
      object="megaphone"
      title={t("Alerts received")}
      summary={t("What waits for your decision is also in “Your turn”")}
    >
      <div className="filters">
        <div
          className="choices track"
          role="group"
          aria-label={t("Alerts to show")}
        >
          {[false, true].map((only) => (
            <button
              key={String(only)}
              ref={only === unread ? filter : undefined}
              type="button"
              aria-pressed={only === unread}
              onClick={() => change({ unread: only })}
            >
              {only ? t("Unread") : t("All::alerts")}
            </button>
          ))}
        </div>
        {workspace && (
          <select
            className="filter"
            aria-label={t("Topic")}
            value={source ?? ""}
            onChange={({ target }) => change({ source: target.value })}
          >
            <option value="">{t("The whole workspace")}</option>
            {sources.map((option) => (
              <option key={option} value={option}>
                {t(sourceLabels[option])}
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
          <ul className="settings-list" aria-label={t("Alerts")}>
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
                    {t("Mark as read")}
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
          {unread ? t("You’ve read everything.") : t("No alerts received.")}
        </p>
      )}
    </AreaSection>
  );
}

const noticeTitle = ({ source, kind, title }: Notice) =>
  source === "security"
    ? accountEvent(kind)
    : (title ?? t(sourceLabels[source]));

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
    !notice.is_read && t("Unread"),
    source !== "security" && t(kinds[notice.kind] ?? sourceLabels[source]),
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
