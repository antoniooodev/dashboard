"use client";

import { useEffect, useRef, useState } from "react";
import { localEventDay, request, type Overview } from "../model";
import { t } from "../text";
import { AreaObject, EmblemObject } from "./art";
import { useAttention } from "./attention";
import { useWhileSeen } from "./day-signals";
import { IconButton } from "./form-parts";
import { Icon } from "./icons";
import { useChatSignals } from "./messaggi/signals";
import {
  noticeKinds,
  noticeTarget,
  noticeTitle,
  readNotice,
  sourceLabels,
  sourceObjects,
  type Notice,
  type Source,
} from "./notices";
import { profileScreen, ScreenLink } from "./screen-link";
import { showSheets } from "./shelf";
import { FreshSignIn, Problem } from "./sheet";
import { useWaiting, type Waiting } from "./waiting";
import { nearDayLabel, sentence, timeLabel } from "./week";
import { useKept, useScreen, useWorkspace } from "./workspace";

const newsTime = 9_000;
/** Messages and calls have their own cards. */
const spoken = new Set<Source>(["chat", "calls"]);
/** Notices that the reader has already seen arrive, on any screen. */
const announced = new Map<string, Set<string>>();

/** What arrived since the last answer, for a card below the bell. */
function useNews(workspace: string, items: Notice[] | undefined) {
  const [news, setNews] = useState<Notice | null>(null);
  useEffect(() => {
    if (!items) return;
    const known = announced.get(workspace);
    announced.set(workspace, new Set(items.map(({ id }) => id)));
    // What was already there when the page opened is not news.
    const next =
      known &&
      items.find(
        (item) =>
          !item.is_read && !known.has(item.id) && !spoken.has(item.source),
      );
    if (next) setNews(next);
    else
      setNews((shown) =>
        shown && items.some(({ id, is_read }) => id === shown.id && !is_read)
          ? shown
          : null,
      );
  }, [workspace, items]);
  useEffect(() => {
    if (!news) return;
    const timer = setInterval(() => {
      // It waits for a reader who is looking at another tab.
      if (!document.hidden) setNews(null);
    }, newsTime);
    return () => clearInterval(timer);
  }, [news]);
  return [news, () => setNews(null)] as const;
}

/**
 * The bell of every screen. Its window holds what waits for a decision, then
 * the notices. It turns red while something is unread or waits.
 */
export function Bell({ overview }: { overview: Overview }) {
  const { id: workspace } = useWorkspace();
  const window = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [tick, setTick] = useState(0);
  const again = () => setTick((count) => count + 1);
  useWhileSeen(again);
  const { revision } = useChatSignals(overview.modules.chat ? workspace : null);
  const { revision: screen } = useScreen();
  const turn = tick + revision + screen;
  const { data, error } = useKept<{ unread: number; items: Notice[] }>(
    "me/notifications/bell?workspace=" + workspace,
    turn,
  );
  const attention = useAttention(workspace, turn).data;
  const [news, dismiss] = useNews(workspace, data?.items);
  const { waiting, count, hidden, busy, problem, fresh, clear, result } =
    useWaiting(attention);
  const unread = data?.unread ?? 0;
  const close = () => window.current?.hidePopover();

  // A decision above says more than the notice about it.
  const asked = new Set(
    waiting.flatMap(({ sheet }) => sheet.split(":").slice(1)),
  );
  const notices = (data?.items ?? []).filter(
    ({ resource_id }) => !asked.has(resource_id ?? ""),
  );
  const groups = [
    [t("New::notices"), notices.filter(({ is_read }) => !is_read)],
    [t("Earlier"), notices.filter(({ is_read }) => is_read).slice(0, 12)],
  ] as const;
  // The list ends after thirty, and the count goes on.
  const total = count + Math.max(groups[0][1].length, unread - asked.size);
  const show = (sheet: string) => {
    close();
    showSheets([sheet]);
  };
  const seen = (notice: Notice) => {
    if (!notice.is_read)
      void readNotice(notice, workspace).then(again, () => undefined);
  };
  return (
    <div className="bell">
      <button
        type="button"
        className="bell-button"
        popoverTarget="notifications"
        aria-label={
          t("Notifications") +
          (total ? ", " + t("{count} to look at", { count: total }) : "")
        }
        title={t("Notifications")}
      >
        <span key={news?.id} data-rings={news ? "" : undefined}>
          <AreaObject name="bell" tone={unread || count ? "red" : undefined} />
        </span>
        {total > 0 && (
          <span className="unread" aria-hidden="true">
            {Math.min(99, total)}
          </span>
        )}
      </button>
      <div className="bell-news" role="status">
        {news && !open && (
          <div className="news-card" key={news.id}>
            <button
              type="button"
              onClick={() => {
                dismiss();
                window.current?.showPopover();
              }}
            >
              <EmblemObject name={sourceObjects[news.source]} />
              <span className="thread-text">
                <strong>{noticeTitle(news)}</strong>
                <span>
                  {t(noticeKinds[news.kind] ?? sourceLabels[news.source])}
                </span>
              </span>
            </button>
            <IconButton icon="close" label={t("Hide")} onClick={dismiss} />
          </div>
        )}
      </div>
      <div
        ref={window}
        id="notifications"
        popover="auto"
        role="dialog"
        aria-label={t("Notifications")}
        className="drawer right notifications"
        onToggle={({ newState }) => setOpen(newState === "open")}
      >
        <header>
          <AreaObject name="bell" tone={unread || count ? "red" : undefined} />
          <h2>{t("Notifications")}</h2>
          {unread > 0 && (
            <button
              type="button"
              className="link"
              onClick={() =>
                void request("me/notifications/read?workspace=" + workspace, {
                  method: "PUT",
                }).then(again, again)
              }
            >
              {t("Mark all as read")}
            </button>
          )}
        </header>
        <div className="notifications-scroll">
          {open && (
            <>
              <Problem>{problem}</Problem>
              {fresh && <FreshSignIn confirmed={clear} />}
              <p role="status" className="answer-result">
                {result}
              </p>
              {waiting.length > 0 && (
                <section>
                  <h3>{t("To decide")}</h3>
                  <ul>
                    {waiting.map((item) => (
                      <Decision key={item.key} {...{ item, busy, show }} />
                    ))}
                  </ul>
                  {hidden > 0 && (
                    <p className="quiet">
                      {t(
                        "{hidden} more will appear here once you’ve answered these.",
                        { hidden },
                      )}
                    </p>
                  )}
                </section>
              )}
              {groups.map(
                ([title, items]) =>
                  items.length > 0 && (
                    <section key={title}>
                      <h3>{title}</h3>
                      <ul>
                        {items.map((notice) => (
                          <NoticeRow
                            key={notice.source + notice.id}
                            {...{ notice, workspace, seen, show }}
                          />
                        ))}
                      </ul>
                    </section>
                  ),
              )}
              {!waiting.length && !notices.length && (
                <div className="empty">
                  <img src="/art/calm.webp" alt="" width={120} height={120} />
                  <p role={error ? "alert" : undefined}>
                    {data
                      ? t("Nothing new. What concerns you will appear here.")
                      : error === undefined
                        ? t("Loading…")
                        : t("The list may not be up to date.")}
                  </p>
                </div>
              )}
            </>
          )}
        </div>
        <footer>
          <ScreenLink
            className="link"
            href={profileScreen(workspace, { section: "inbox" })}
            onClick={close}
          >
            {t("See them all")}
          </ScreenLink>
          <ScreenLink
            className="square bare"
            href={profileScreen(workspace, { section: "notices" })}
            aria-label={t("Choose what to be told")}
            title={t("Choose what to be told")}
            onClick={close}
          >
            <Icon name="options" />
          </ScreenLink>
        </footer>
      </div>
    </div>
  );
}

/** Something to answer, with its answers. */
function Decision({
  item,
  busy,
  show,
}: {
  item: Waiting;
  busy: boolean;
  show: (sheet: string) => void;
}) {
  const { title, figure, detail, sheet, accept, refuse } = item;
  return (
    <li className="decision">
      <button
        type="button"
        className="settings-open"
        onClick={() => show(sheet)}
      >
        <strong>{figure ? figure + ", " + title : title}</strong>
        <span>{detail}</span>
      </button>
      <div className="actions">
        {accept && refuse ? (
          [accept, refuse].map(({ label, name, act }, index) => (
            <button
              key={label}
              type="button"
              className={"button" + (index ? "" : " primary")}
              disabled={busy}
              aria-label={name}
              onClick={act}
            >
              {label}
            </button>
          ))
        ) : (
          <button
            type="button"
            className="button primary"
            onClick={() => show(sheet)}
          >
            {t("Look and decide")}
          </button>
        )}
      </div>
    </li>
  );
}

function NoticeRow({
  notice,
  workspace,
  seen,
  show,
}: {
  notice: Notice;
  workspace: string;
  seen: (notice: Notice) => void;
  show: (sheet: string) => void;
}) {
  const { zone, today } = useScreen();
  const { sheet, href } = noticeTarget(notice, workspace);
  const { occurred_at: at, source, kind } = notice;
  const day = at && localEventDay(at, zone);
  const content = (
    <>
      <EmblemObject name={sourceObjects[source]} />
      <span>
        <strong>{noticeTitle(notice)}</strong>
        <span>{t(noticeKinds[kind] ?? sourceLabels[source])}</span>
      </span>
      {day && (
        <time dateTime={at}>
          {day === today && source !== "deadline"
            ? timeLabel(at, zone)
            : sentence(nearDayLabel(day, today))}
        </time>
      )}
    </>
  );
  return (
    <li data-unread={!notice.is_read || undefined}>
      {sheet ? (
        <button
          type="button"
          onClick={() => {
            seen(notice);
            show(sheet);
          }}
        >
          {content}
        </button>
      ) : (
        <ScreenLink href={href!} onClick={() => seen(notice)}>
          {content}
        </ScreenLink>
      )}
    </li>
  );
}
