"use client";

import { useRouter } from "next/navigation";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { localEventDay, type Overview, type Profile } from "../../model";
import { t } from "../../text";
import { AreaObject } from "../art";
import { IconButton } from "../form-parts";
import { grow } from "../grow";
import { Icon } from "../icons";
import { ScreenLink } from "../screen-link";
import { showSheets, splitSheet } from "../shelf";
import { ScreenProvider, type WorkspaceContext } from "../workspace";
import { useChat, type ThreadSummary } from "./chat";
import { Conversation } from "./conversation";
import { noteChatChange, useChatSignals } from "./signals";
import {
  preview,
  ThreadPicture,
  ThreadRow,
  UnreadCount,
  type ThreadPage,
} from "./thread-list";

interface Place {
  profile: Profile;
  workspace: string;
  overview: Overview;
  /** The area on screen. */
  current: string;
}
interface ChatWindows {
  /** The menu of each screen says where the reader is. */
  arrive: (place: Place | null) => void;
  unread: number;
}
const Context = createContext<ChatWindows | null>(null);

function useWindows() {
  const value = useContext(Context);
  if (!value) throw new Error("Chat window context is missing.");
  return value;
}

/** Unread messages of the workspace. */
export const useUnreadMessages = () => useWindows().unread;

/** Lets the messages follow the reader on this screen. */
export function useChatWindow({
  profile,
  workspace,
  overview,
  current,
}: Place) {
  const { arrive } = useWindows();
  useEffect(() => {
    arrive({ profile, workspace, overview, current });
    return () => arrive(null);
  }, [arrive, profile, workspace, overview, current]);
}

/**
 * Keeps the messages above the screens: a button with the unread count, the
 * preview of what arrives and a small window to answer from. They stay as they
 * are when another area opens, and leave the area of the messages to itself.
 */
export function ChatWindowProvider({
  children,
}: {
  children: React.ReactNode;
}) {
  const [place, setPlace] = useState<Place | null>(null);
  const [present, setPresent] = useState(false);
  const [unread, setUnread] = useState(0);
  const arrive = useCallback((next: Place | null) => {
    // Between two screens nobody is anywhere for a moment.
    if (next) setPlace(next);
    setPresent(next !== null);
  }, []);
  const value = useMemo(() => ({ arrive, unread }), [arrive, unread]);
  return (
    <Context.Provider value={value}>
      {children}
      {place?.overview.modules.chat && (
        <ChatWindow
          key={place.workspace}
          place={place}
          present={present}
          count={setUnread}
        />
      )}
    </Context.Provider>
  );
}

const nothing = () => undefined;
const previewTime = 8_000;
/** On touch screens the focus would raise the keyboard over the messages. */
const hasPointer = () => matchMedia("(hover: hover)").matches;

/** The newest message by somebody else since the last answer of the service. */
function useArrival(page: ThreadPage | undefined, elsewhere: boolean) {
  const known = useRef<Map<string, number> | null>(null);
  const [arrival, setArrival] = useState<ThreadSummary | null>(null);
  useEffect(() => {
    if (!elsewhere) {
      known.current = null;
      setArrival(null);
      return;
    }
    if (!page) return;
    const before = known.current;
    known.current = new Map(
      page.items.map(({ id, last_seq }) => [id, last_seq]),
    );
    // What was already there when the page opened is not news.
    if (!before) return;
    const next = page.items.find(
      ({ id, last_seq, unread, last }) =>
        unread > 0 &&
        last !== undefined &&
        !last.own &&
        !last.removed &&
        last_seq > (before.get(id) ?? 0),
    );
    setArrival((shown) => {
      if (next) return next;
      // Read elsewhere or removed meanwhile, the preview has nothing to say.
      const now = page.items.find(({ id }) => id === shown?.id);
      return now?.unread && !now.last?.removed ? shown : null;
    });
  }, [page, elsewhere]);
  return [arrival, useCallback(() => setArrival(null), [])] as const;
}

function ChatWindow({
  place: { profile, workspace, overview, current },
  present,
  count,
}: {
  place: Place;
  present: boolean;
  count: (unread: number) => void;
}) {
  const router = useRouter();
  const elsewhere = current !== "messages";
  const [open, setOpen] = useState(false);
  const [thread, setThread] = useState<string | null>(null);
  const [held, setHeld] = useState(false);
  const panel = useRef<HTMLElement>(null);
  const bubble = useRef<HTMLButtonElement>(null);
  const signals = useChatSignals(workspace);
  // The area of the messages reads the same list for itself.
  const list = useChat<ThreadPage>(
    elsewhere ? `workspaces/${workspace}/threads` : null,
    signals.revision,
  );
  const [arrival, dismiss] = useArrival(list.data, elsewhere);
  const items = list.data?.items ?? [];
  const unread = items.reduce((sum, item) => sum + item.unread, 0);
  useEffect(() => count(unread), [count, unread]);
  useEffect(() => {
    if (!elsewhere) setOpen(false);
  }, [elsewhere]);

  const news = open ? null : arrival;
  useEffect(() => {
    if (!news || held) return;
    const timer = setInterval(() => {
      // It waits for a reader who is looking at another tab.
      if (!document.hidden) dismiss();
    }, previewTime);
    return () => clearInterval(timer);
  }, [news, held, dismiss]);

  const zone = profile.timezone;
  const refresh = useCallback(() => noteChatChange(workspace), [workspace]);
  const messages = useCallback(
    (parameters: Record<string, string> = {}) =>
      "/messaggi?" + new URLSearchParams({ w: workspace, ...parameters }),
    [workspace],
  );
  const context = useMemo<WorkspaceContext>(
    () => ({
      id: workspace,
      profile,
      overview,
      projects: new Map(
        overview.projects.map((project) => [project.id, project]),
      ),
      events: [],
      zone,
      today: localEventDay(new Date().toISOString(), zone),
      revision: 0,
      refresh: nothing,
      open(sheet) {
        const [kind] = splitSheet(sheet);
        // These sheets belong to a conversation, so they open beside it.
        if (thread && (kind === "about" || kind === "from"))
          return router.push(messages({ thread, sheet }));
        showSheets([sheet]);
        // On a phone the window would cover what it opens.
        if (matchMedia("(max-width: 820px)").matches) setOpen(false);
      },
    }),
    [workspace, profile, overview, zone, thread, router, messages],
  );

  function show(next: string | null) {
    if (panel.current) grow(panel.current, bubble.current);
    dismiss();
    setHeld(false);
    setThread(next);
    setOpen(true);
  }
  function minimize() {
    setOpen(false);
    bubble.current?.focus();
  }
  // The keyboard goes where the reader can write.
  useEffect(() => {
    if (!open) return;
    const section = panel.current;
    const field = hasPointer() ? section?.querySelector("textarea") : null;
    (field ?? section)?.focus({ preventScroll: true });
  }, [open, thread]);

  if (!elsewhere) return null;
  const others = items.reduce(
    (sum, item) => sum + (item.id === thread ? 0 : item.unread),
    0,
  );
  const controls = (
    <div className="window-controls">
      <ScreenLink
        className="square bare"
        aria-label={t("Open in Messages")}
        title={t("Open in Messages")}
        href={messages(thread ? { thread } : {})}
      >
        <Icon name="expand" />
      </ScreenLink>
      <IconButton icon="minus" label={t("Minimize")} onClick={minimize} />
    </div>
  );
  return (
    <ScreenProvider value={context}>
      <div
        className="chat-float"
        hidden={!present}
        data-open={open || undefined}
        data-engaged={thread !== null || unread > 0 || undefined}
      >
        <div
          className="chat-news"
          role="status"
          onPointerEnter={() => setHeld(true)}
          onPointerLeave={() => setHeld(false)}
          onFocus={() => setHeld(true)}
          onBlur={() => setHeld(false)}
        >
          {news && (
            <div className="news-card" key={news.id + news.last_seq}>
              <button
                type="button"
                data-opens={"thread:" + news.id}
                onClick={() => show(news.id)}
              >
                <ThreadPicture
                  title={news.title}
                  person={news.person}
                  project={context.projects.get(news.project_id ?? "")}
                />
                <span className="thread-text">
                  <span className="visually-hidden">{t("New message")} </span>
                  <strong>{news.title}</strong>
                  <span>{preview(news)}</span>
                </span>
              </button>
              <IconButton icon="close" label={t("Hide")} onClick={dismiss} />
            </div>
          )}
        </div>
        <button
          ref={bubble}
          type="button"
          className="chat-bubble"
          aria-expanded={open}
          onClick={() => (open ? minimize() : show(thread))}
        >
          {open ? <Icon name="chevronDown" /> : <AreaObject name="messages" />}
          <span className="visually-hidden">
            {open ? t("Minimize") : t("Messages")}{" "}
          </span>
          {!open && <UnreadCount count={unread} />}
        </button>
        <section
          ref={panel}
          className="chat-window"
          aria-label={t("Messages")}
          tabIndex={-1}
          inert={!open}
          onKeyDown={(event) => {
            if (event.key !== "Escape" || event.defaultPrevented) return;
            event.preventDefault();
            minimize();
          }}
        >
          {thread ? (
            <div className="conversation">
              <Conversation
                key={thread}
                thread={thread}
                anchor={null}
                revision={signals.revision}
                live={signals.live}
                refresh={refresh}
                back={() => setThread(null)}
                latest={nothing}
                frame={{
                  controls,
                  waiting: others,
                  write: open && hasPointer(),
                }}
                reading={open && present}
              />
            </div>
          ) : (
            <>
              <header className="window-head">
                <h2>{t("Messages")}</h2>
                {controls}
              </header>
              <ul className="window-threads">
                {items.map((item) => (
                  <li key={item.id}>
                    <ThreadRow thread={item} choose={setThread} />
                  </li>
                ))}
              </ul>
              {items.length === 0 && (
                <p className="quiet" role="status">
                  {list.error !== undefined
                    ? t("The conversations may not be up to date.")
                    : list.data
                      ? t("You have no conversations yet. Start one.")
                      : t("Loading…")}
                </p>
              )}
            </>
          )}
        </section>
      </div>
    </ScreenProvider>
  );
}
