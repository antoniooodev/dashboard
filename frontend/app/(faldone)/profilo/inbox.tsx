import { useRef, useState } from "react";
import { displayDay, type Overview } from "../../model";
import { msg, t } from "../../text";
import { EmblemObject } from "../art";
import { SectionStatus } from "../amministrazione/parts";
import {
  noticeKinds,
  noticeTarget,
  noticeTitle,
  readNotice,
  sourceLabels,
  sourceObjects,
  type Notice,
  type NoticePage,
  type Source,
} from "../notices";
import { AreaSection } from "../places";
import { usePages } from "../pages";
import { useMoment } from "../piattaforma/parts";
import { ScreenLink } from "../screen-link";
import { Problem } from "../sheet";
import { useAction, useScreen } from "../workspace";

export const securityNotices = "me/notifications/security";

/** Everything received. What waits for a decision is also under the bell. */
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
    calls: modules?.chat,
    transfers: modules?.storage,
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
    const saved = await run(() => readNotice(notice, workspace), {
      404: msg("The alert is no longer available."),
    });
    if (!saved) return;
    setDone(t("Marked as read."));
    // The button leaves the page with its notice.
    filter.current?.focus();
  }
  return (
    <AreaSection
      object="megaphone"
      title={t("Alerts received")}
      summary={t("What waits for your decision is also in the notifications")}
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

function NoticeText({
  notice,
  workspace,
}: {
  notice: Notice;
  workspace?: string;
}) {
  const { open } = useScreen();
  const moment = useMoment();
  const { source } = notice;
  const facts = [
    !notice.is_read && t("Unread"),
    source !== "security" &&
      t(noticeKinds[notice.kind] ?? sourceLabels[source]),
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
  const { sheet, href } = noticeTarget(notice, workspace);
  if (sheet)
    return (
      <button
        type="button"
        className="settings-open"
        data-opens={sheet}
        onClick={() => open(sheet)}
      >
        {text}
      </button>
    );
  return href ? (
    <ScreenLink className="settings-open" href={href}>
      {text}
    </ScreenLink>
  ) : (
    <div>{text}</div>
  );
}
