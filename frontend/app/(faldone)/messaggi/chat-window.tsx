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
import { PhoneProvider } from "./phone";
import { noteChatChange, useChatSignals } from "./signals";
import {
  preview,
  ThreadPicture,
  ThreadRow,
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
  /** Conversations to read that no button on the screen counts. */
  waiting: number;
}
const Context = createContext<ChatWindows | null>(null);

function useWindows() {
  const value = useContext(Context);
  if (!value) throw new Error("Chat window context is missing.");
  return value;
}

export const useWaitingChats = () => useWindows().waiting;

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
 * Keeps the messages above the screens. A button appears when something
 * arrives, with the number of conversations to read. It opens a small window
 * to answer from, and goes away until the next message when it is dismissed.
 * They stay as they are when another area opens, and leave the area of the
 * messages to itself.
 */
export function ChatWindowProvider({
  children,
}: {
  children: React.ReactNode;
}) {
  const [place, setPlace] = useState<Place | null>(null);
  const [present, setPresent] = useState(false);
  const [waiting, setWaiting] = useState(0);
  const arrive = useCallback((next: Place | null) => {
    // Between two screens nobody is anywhere for a moment.
    if (next) setPlace(next);
    setPresent(next !== null);
  }, []);
  const value = useMemo(() => ({ arrive, waiting }), [arrive, waiting]);
  return (
    <Context.Provider value={value}>
      <PhoneProvider
        workspace={place?.overview.modules.chat ? place.workspace : null}
      >
        {children}
        {place?.overview.modules.chat && (
          <ChatWindow
            key={place.workspace}
            place={place}
            present={present}
            count={setWaiting}
          />
        )}
      </PhoneProvider>
    </Context.Provider>
  );
}

const nothing = () => undefined;
const previewTime = 8_000;
/** On touch screens the focus would raise the keyboard over the messages. */
const hasPointer = () => matchMedia("(hover: hover)").matches;

/**
 * The last message of each conversation when the reader dismissed the button.
 * Only something newer brings it back, also after the page loads again.
 */
function useDismissed(workspace: string) {
  const key = "forma-chats-dismissed:" + workspace;
  const [seen, setSeen] = useState<Record<string, number>>(() => {
    try {
      return JSON.parse(localStorage.getItem(key) ?? "{}");
    } catch {
      return {};
    }
  });
  return [
    seen,
    (items: ThreadSummary[]) => {
      const next = Object.fromEntries(
        items.map(({ id, last_seq }) => [id, last_seq]),
      );
      setSeen(next);
      try {
        localStorage.setItem(key, JSON.stringify(next));
      } catch {
        // Without storage it lasts until the page loads again.
      }
    },
  ] as const;
}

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
  count: (chats: number) => void;
}) {
  const router = useRouter();
  const elsewhere = current !== "messages";
  const [open, setOpen] = useState(false);
  const [thread, setThread] = useState<string | null>(null);
  const [held, setHeld] = useState(false);
  /** A window that was minimized leaves its button to come back to it. */
  const [kept, setKept] = useState(false);
  const [seen, dismissAll] = useDismissed(workspace);
  const panel = useRef<HTMLElement>(null);
  const bubble = useRef<HTMLButtonElement>(null);
  const signals = useChatSignals(workspace);
  const list = useChat<ThreadPage>(
    `workspaces/${workspace}/threads`,
    signals.revision,
  );
  const [arrival, dismiss] = useArrival(list.data, elsewhere);
  const items = list.data?.items ?? [];
  const toRead = items.filter(({ unread }) => unread > 0);
  const raised =
    elsewhere &&
    (open ||
      kept ||
      toRead.some(({ id, last_seq }) => last_seq > (seen[id] ?? 0)));
  const waiting = raised ? 0 : toRead.length;
  useEffect(() => count(waiting), [count, waiting]);
  useEffect(() => {
    if (elsewhere) return;
    setOpen(false);
    setKept(false);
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
    setKept(true);
    setOpen(true);
  }
  const returning = useRef(false);
  function minimize() {
    returning.current = true;
    setOpen(false);
  }
  useEffect(() => {
    if (open || !returning.current) return;
    returning.current = false;
    bubble.current?.focus();
  }, [open]);
  function putAway() {
    dismiss();
    dismissAll(items);
    setThread(null);
    setKept(false);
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
        data-raised={raised || undefined}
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
                  <strong>
                    {news.mentions
                      ? t("{name} mentioned you", {
                          name: news.last?.author ?? news.title,
                        })
                      : news.title}
                  </strong>
                  <span>{preview(news)}</span>
                </span>
              </button>
              <IconButton icon="close" label={t("Hide")} onClick={dismiss} />
            </div>
          )}
        </div>
        {raised && (
          <div className="chat-bubble" inert={open}>
            <button
              ref={bubble}
              type="button"
              aria-expanded={open}
              // One conversation to read opens by itself.
              onClick={() =>
                show(thread ?? (toRead.length === 1 ? toRead[0].id : null))
              }
            >
              {/* A new message makes it jump. */}
              <span key={news?.last_seq}>
                <AreaObject name="chats" />
              </span>
              <span className="visually-hidden">{t("Messages")} </span>
              {toRead.length > 0 && (
                <span className="unread">
                  {toRead.length}
                  <span className="visually-hidden">
                    {" "}
                    {t("conversations to read")}
                  </span>
                </span>
              )}
            </button>
            <button
              type="button"
              className="bubble-close"
              aria-label={t("Hide until the next message")}
              title={t("Hide until the next message")}
              onClick={putAway}
            >
              <Icon name="close" size={14} />
            </button>
          </div>
        )}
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
                reach={(message) =>
                  router.push(messages({ thread, message: String(message) }))
                }
                unread={items.find(({ id }) => id === thread)?.unread}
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
