"use client";

import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import type { RoomGrant } from "../../meeting-media";
import { request } from "../../model";
import { t } from "../../text";
import type { ProjectLook } from "../art";
import { isScreen, meetingScreen } from "../screen-link";
import type { Meeting } from "./meeting";

const Stage = dynamic(() => import("./stage").then((module) => module.Stage), {
  ssr: false,
});

/** Everything the room needs, because it outlives the screen that opened it. */
export interface Call {
  workspace: string;
  meeting: Meeting;
  project: (ProjectLook & { name: string }) | null;
  zone: string;
  /** The reader can create tasks in the project of the meeting. */
  tasks: boolean;
  grant: RoomGrant;
  start: { microphone: boolean; camera: boolean };
}
interface Calls {
  /** Meeting whose room is open in this tab. */
  active: string | null;
  join: (call: Call) => void;
  restore: () => void;
  /** Leaves without a word, because a call begins. */
  quit: () => void;
}
const Context = createContext<Calls | null>(null);

export function useCall() {
  const value = useContext(Context);
  if (!value) throw new Error("Call context is missing.");
  return value;
}

function leave({ workspace, meeting }: Call) {
  void request(`workspaces/${workspace}/meetings/${meeting.id}/leave`, {
    method: "POST",
  }).catch(() => {
    // The service also ends a session when its connection closes.
  });
}

/** Leaving the page would end the conversation, so it asks first. */
export function useKeepPage(busy: boolean) {
  useEffect(() => {
    if (!busy) return;
    // Pages outside the application shell replace the page, so they open
    // beside the call. Reloading asks first.
    function keep(event: MouseEvent) {
      const link =
        event.target instanceof Element && event.target.closest("a[href]");
      if (!(link instanceof HTMLAnchorElement)) return;
      if (link.target || link.hasAttribute("download")) return;
      const url = new URL(link.href);
      if (url.origin === location.origin && isScreen(url.pathname)) return;
      link.target = "_blank";
      setTimeout(() => link.removeAttribute("target"));
    }
    const ask = (event: BeforeUnloadEvent) => event.preventDefault();
    document.addEventListener("click", keep);
    window.addEventListener("beforeunload", ask);
    return () => {
      document.removeEventListener("click", keep);
      window.removeEventListener("beforeunload", ask);
    };
  }, [busy]);
}

/**
 * Keeps the meeting connected above the screens. The room fills the window or
 * waits in a strip while the reader works elsewhere.
 */
export function CallProvider({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const [call, setCall] = useState<Call | null>(null);
  const [small, setSmall] = useState(false);
  const [notice, setNotice] = useState("");
  const full = call !== null && !small;

  const join = useCallback(
    (next: Call) => {
      // One person sits in one room at a time.
      if (call && call.meeting.id !== next.meeting.id) leave(call);
      setNotice("");
      setSmall(false);
      setCall(next);
    },
    [call],
  );
  const restore = useCallback(() => setSmall(false), []);

  useKeepPage(call !== null);
  const quit = useCallback(() => {
    if (call) leave(call);
    setCall(null);
  }, [call]);

  function close(reason: string) {
    if (!call) return;
    const { workspace, meeting } = call;
    leave(call);
    setCall(null);
    setNotice(reason);
    if (full) router.push(meetingScreen(workspace, { meeting: meeting.id }));
  }
  async function reconnect() {
    if (!call) return;
    const { workspace, meeting } = call;
    const grant = await request<RoomGrant | { status: "waiting" }>(
      `workspaces/${workspace}/meetings/${meeting.id}/access`,
      { method: "POST" },
    );
    // A person put back outside waits in the lobby again.
    if (grant.status === "admitted") setCall({ ...call, grant });
    else close(t("To come back in, you need the organizer’s permission."));
  }
  function work(sheet?: string) {
    if (!call) return;
    setSmall(true);
    router.push(
      "/settimana?" +
        new URLSearchParams({ w: call.workspace, ...(sheet && { sheet }) }),
    );
  }

  const active = call?.meeting.id ?? null;
  const calls = useMemo(
    () => ({ active, join, restore, quit }),
    [active, join, restore, quit],
  );
  return (
    <Context.Provider value={calls}>
      <div className="app">
        <div className="app-screen" hidden={full}>
          {children}
        </div>
        {call && (
          <Stage
            key={call.grant.token}
            call={call}
            small={small}
            work={work}
            restore={restore}
            close={close}
            reconnect={reconnect}
          />
        )}
      </div>
      <CallNotice text={notice} close={() => setNotice("")} />
    </Context.Provider>
  );
}

/** Why a call or a meeting ended, or did not begin. */
export function CallNotice({
  text,
  close,
}: {
  text: string;
  close: () => void;
}) {
  return (
    text && (
      <div className="call-notice" role="status">
        <p>{text}</p>
        <button type="button" className="button" onClick={close}>
          {t("Got it")}
        </button>
      </div>
    )
  );
}
