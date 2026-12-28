"use client";

import dynamic from "next/dynamic";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { request } from "../../model";
import { t } from "../../text";
import { Icon } from "../icons";
import { Face } from "../person";
import { CallNotice, useCall, useKeepPage } from "../room/call";
import { useAction, useKept } from "../workspace";
import {
  callErrors,
  type ActiveCall,
  type CallGrant,
  type CallItem,
  type CallList,
} from "./calls";
import { useRingtone } from "./ringtone";
import { noteChatChange, useChatSignals } from "./signals";

const CallWindow = dynamic(
  () => import("./call-window").then((module) => module.CallWindow),
  { ssr: false },
);

interface Phone {
  /** Whether this installation can carry calls. */
  enabled: boolean;
  /** The calls going on around the reader. */
  going: CallItem[];
  /** Conversation of the call that this tab takes part in. */
  active: string | null;
  busy: boolean;
  /** Calls the others, or joins the call that goes on there. */
  call: (thread: { id: string; title: string }, video: boolean) => void;
}
const Context = createContext<Phone | null>(null);

export function usePhone() {
  const value = useContext(Context);
  if (!value) throw new Error("Phone context is missing.");
  return value;
}

const nothing = () => undefined;
/** A page out of sight holds no stream, but its phone must still ring. */
const hiddenPause = 8_000;
const noticeTime = 6_000;

/**
 * Calls above the screens: who calls shows up everywhere, and the call goes on
 * while the reader works elsewhere. One person sits in one call or meeting at
 * a time.
 */
export function PhoneProvider({
  workspace,
  children,
}: {
  /** The workspace on screen, when it has messages. */
  workspace: string | null;
  children: React.ReactNode;
}) {
  const [active, setActive] = useState<ActiveCall | null>(null);
  const [notice, setNotice] = useState("");
  const { revision } = useChatSignals(workspace);
  const [tick, setTick] = useState(0);
  const list = useKept<CallList>(
    workspace ? `workspaces/${workspace}/calls` : null,
    revision + tick,
  ).data;
  const { run, busy, problem, clear } = useAction(nothing);
  // How a call went also stays in the conversation, so this goes by itself.
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(""), noticeTime);
    return () => clearTimeout(timer);
  }, [notice]);
  const { active: meeting, quit } = useCall();
  useKeepPage(active !== null);

  useEffect(() => {
    if (!workspace) return;
    const timer = setInterval(() => {
      if (document.hidden) setTick((count) => count + 1);
    }, hiddenPause);
    return () => clearInterval(timer);
  }, [workspace]);

  const leave = useCallback((place: string, id: string) => {
    request(`workspaces/${place}/calls/${id}/leave`, { method: "POST" }).then(
      () => noteChatChange(place),
      // The service also ends a session when its connection closes.
      nothing,
    );
  }, []);
  const current = useRef(active);
  useEffect(() => {
    current.current = active;
  }, [active]);
  const hangUp = useCallback(
    (reason = "") => {
      const call = current.current;
      if (!call) return;
      leave(call.workspace, call.grant.id);
      setActive(null);
      setNotice(reason);
    },
    [leave],
  );
  // Entering a meeting ends the call.
  useEffect(() => {
    if (meeting) hangUp();
  }, [meeting, hangUp]);

  async function enter(
    place: string,
    call: Omit<ActiveCall, "grant" | "workspace">,
    ask: () => Promise<CallGrant>,
  ) {
    setNotice("");
    const before = current.current;
    if (before?.thread === call.thread && before.workspace === place) return;
    const granted = await run(ask, callErrors);
    if (!granted) return setTick((count) => count + 1);
    if (before && before.grant.id !== granted.value.id)
      leave(before.workspace, before.grant.id);
    quit();
    setActive({ ...call, workspace: place, grant: granted.value });
    noteChatChange(place);
  }
  const start = useRef(enter);
  useEffect(() => {
    start.current = enter;
  });
  const call = useCallback(
    (thread: { id: string; title: string }, video: boolean) => {
      if (!workspace) return;
      void start.current(
        workspace,
        { thread: thread.id, title: thread.title, video, own: true },
        () =>
          request<CallGrant>(`workspaces/${workspace}/calls`, {
            method: "POST",
            body: JSON.stringify({
              id: crypto.randomUUID(),
              thread_id: thread.id,
              video,
            }),
          }),
      );
    },
    [workspace],
  );
  const answer = (item: CallItem, video: boolean) => {
    if (!workspace) return;
    void enter(
      workspace,
      { thread: item.thread_id, title: item.title, video, own: false },
      () =>
        request<CallGrant>(`workspaces/${workspace}/calls/${item.id}/join`, {
          method: "POST",
        }),
    );
  };

  const [declined, setDeclined] = useState("");
  const going = useMemo(() => list?.items ?? [], [list]);
  const ringing = going.find(
    ({ id, state, own }) =>
      state === "ringing" && !own && id !== declined && id !== active?.grant.id,
  );
  useRingtone(ringing !== undefined, active !== null || meeting !== null);
  useTitle(ringing && t("{name} is calling", { name: ringing.caller.name }));

  const value = useMemo(
    () => ({
      enabled: list?.enabled ?? false,
      going,
      active: active?.thread ?? null,
      busy,
      call,
    }),
    [list?.enabled, going, active?.thread, busy, call],
  );
  return (
    <Context.Provider value={value}>
      {children}
      {ringing && workspace && (
        <Ringing
          key={ringing.id}
          call={ringing}
          workspace={workspace}
          busy={busy}
          elsewhere={active !== null || meeting !== null}
          answer={(video) => answer(ringing, video)}
          decline={() => {
            setDeclined(ringing.id);
            leave(workspace, ringing.id);
          }}
        />
      )}
      {active && (
        <CallWindow
          key={active.grant.token}
          call={active}
          hangUp={hangUp}
          reconnect={async () => {
            const grant = await run(
              () =>
                request<CallGrant>(
                  `workspaces/${active.workspace}/calls/${active.grant.id}/join`,
                  { method: "POST" },
                ),
              callErrors,
            );
            if (grant) setActive({ ...active, grant: grant.value });
          }}
        />
      )}
      <CallNotice
        text={problem || notice}
        close={() => {
          clear();
          setNotice("");
        }}
      />
    </Context.Provider>
  );
}

/** The name of the tab says who calls, for a reader who looks at another one. */
function useTitle(title: string | undefined) {
  useEffect(() => {
    if (!title) return;
    const before = document.title;
    document.title = title;
    return () => {
      document.title = before;
    };
  }, [title]);
}

/** Who calls, over any screen. It takes no focus from what is being written. */
function Ringing({
  call: { caller, group, title, video },
  workspace,
  busy,
  elsewhere,
  answer,
  decline,
}: {
  call: CallItem;
  workspace: string;
  busy: boolean;
  elsewhere: boolean;
  answer: (video: boolean) => void;
  decline: () => void;
}) {
  return (
    <section className="ringing night" aria-label={t("Incoming call")}>
      <span className="ringing-face">
        <Face person={caller} workspace={workspace} />
      </span>
      <div role="alert">
        <strong>{caller.name}</strong>
        <p>
          {group
            ? t("is calling {title}", { title })
            : video
              ? t("is calling you with video")
              : t("is calling you")}
        </p>
        {elsewhere && (
          <p>{t("Answering ends the call or meeting you’re in.")}</p>
        )}
      </div>
      <div className="actions">
        <button
          type="button"
          className="tool hang-up"
          aria-label={t("Decline")}
          title={t("Decline")}
          disabled={busy}
          onClick={decline}
        >
          <Icon name="phone" size={22} />
        </button>
        {video && (
          <button
            type="button"
            className="tool"
            aria-label={t("Answer without video")}
            title={t("Answer without video")}
            disabled={busy}
            onClick={() => answer(false)}
          >
            <Icon name="phone" size={22} />
          </button>
        )}
        <button
          type="button"
          className="tool answer"
          disabled={busy}
          onClick={() => answer(video)}
        >
          <Icon name={video ? "camera" : "phone"} size={22} />
          {t("Answer")}
        </button>
      </div>
    </section>
  );
}
