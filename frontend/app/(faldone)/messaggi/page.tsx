"use client";

import { useSearchParams } from "next/navigation";
import { useCallback, useState } from "react";
import { localEventDay } from "../../model";
import { useAttention } from "../attention";
import { PhoneNav } from "../phone-nav";
import { Areas, Rail } from "../rail";
import { WorkspaceSession, type Session } from "../session";
import { SheetFrameProvider } from "../sheet";
import { ResourceSheet } from "../sheets";
import {
  maximumSheets,
  splitSheet,
  useFocusReturn,
  useShelf,
  useShelfKeys,
  useWide,
} from "../shelf";
import {
  useResource,
  WorkspaceProvider,
  type WorkspaceContext,
} from "../workspace";
import { AboutSheet } from "./about-sheet";
import { useChat, useChatSignals, type Resources } from "./chat";
import { Conversation } from "./conversation";
import { FromMessageSheet } from "./from-message-sheet";
import { ResourceList } from "./resources";
import { StartSheet } from "./start-sheet";
import { ThreadList, type ThreadPage } from "./thread-list";
import type { CalendarEvent } from "../../model";
import { addDays } from "../week";

/** The address holds the conversation and the sheets open beside it. */
function useChatAddress() {
  const parameters = useSearchParams();
  const go = useCallback(
    (
      change: {
        workspace?: string;
        thread?: string | null;
        message?: null;
        sheets?: string[];
      },
      replace = false,
    ) => {
      const next = new URLSearchParams(location.search);
      if (change.workspace) next.set("w", change.workspace);
      if (change.thread) next.set("thread", change.thread);
      if (change.thread === null) next.delete("thread");
      if (change.message === null || change.thread !== undefined)
        next.delete("message");
      if (change.sheets) {
        next.delete("sheet");
        for (const sheet of change.sheets) next.append("sheet", sheet);
      }
      const url = "?" + next;
      if (replace) history.replaceState(null, "", url);
      else history.pushState(null, "", url);
    },
    [],
  );
  const message = Number(parameters.get("message"));
  return {
    workspace: parameters.get("w"),
    thread: parameters.get("thread"),
    message:
      Number.isInteger(message) && message > 0 && message < 2147483647
        ? message
        : null,
    sheets: parameters.getAll("sheet").slice(0, maximumSheets),
    go,
  };
}

export default function MessagesPage() {
  const { workspace: wanted, ...address } = useChatAddress();
  const { go } = address;
  const choose = useCallback(
    (workspace: string) => go({ workspace, thread: null, sheets: [] }, true),
    [go],
  );
  return (
    <WorkspaceSession wanted={wanted} choose={choose} subject="i messaggi">
      {(session) => (
        <Messages key={session.workspace} {...session} address={address} />
      )}
    </WorkspaceSession>
  );
}

function Messages({
  workspace,
  profile,
  overview,
  revision: loaded,
  refresh: reload,
  address,
}: Session & {
  address: Omit<ReturnType<typeof useChatAddress>, "workspace">;
}) {
  const { sheets, message, go } = address;
  const wide = useWide();
  const [areas, setAreas] = useState(false);
  const signals = useChatSignals(workspace);
  const [changes, setChanges] = useState(0);
  const changed = useCallback(() => setChanges((count) => count + 1), []);
  const revision = loaded + signals.revision + changes;
  const zone = profile.timezone;
  const today = localEventDay(new Date().toISOString(), zone);
  const attention = useAttention(workspace, loaded);
  const list = useChat<ThreadPage>(`workspaces/${workspace}/threads`, revision);
  // Wide screens always show a conversation. Phones start from the list.
  const [gone, setGone] = useState("");
  // The address and the list can lag behind after leaving a conversation.
  const chosen = address.thread === gone ? null : address.thread;
  const thread =
    chosen ??
    (wide ? list.data?.items.find(({ id }) => id !== gone)?.id : null);
  const resources = useChat<Resources>(
    thread && wide
      ? `workspaces/${workspace}/threads/${thread}/resources`
      : null,
    revision,
  );
  const calendar = useResource<CalendarEvent[]>(
    overview.modules.calendar && sheets.some((key) => key.startsWith("event:"))
      ? `workspaces/${workspace}/calendar/events?from=${addDays(today, -7)}&to=${addDays(today, 21)}`
      : null,
    loaded,
  );
  const shelf = useShelf(sheets);
  const close = (index: number) => go({ sheets: sheets.slice(0, index) });
  useFocusReturn(sheets);
  useShelfKeys(workspace, sheets, close);

  const projects = new Map(
    overview.projects.map((project) => [project.id, project]),
  );
  const open = (sheet: string, after = -1) =>
    go({
      thread: thread ?? undefined,
      sheets: [...sheets.slice(0, after + 1), sheet].slice(-maximumSheets),
    });
  const context: WorkspaceContext = {
    id: workspace,
    profile,
    overview,
    projects,
    events: calendar.data ?? [],
    zone,
    today,
    revision: loaded,
    refresh: () => {
      reload();
      changed();
    },
    open,
  };
  const current = list.data?.items.find(({ id }) => id === thread);
  const color = projects.get(current?.project_id ?? "")?.color ?? "none";

  function content(sheet: string, index: number) {
    const [kind, id] = splitSheet(sheet);
    // Finished forms must not come back with the Back button.
    const created = (next: string) =>
      go({ sheets: [...sheets.slice(0, index), next] }, true);
    if (kind === "start")
      return (
        <StartSheet
          started={(next) => {
            changed();
            go({ thread: next, sheets: [] }, true);
          }}
        />
      );
    if (!thread) return null;
    if (kind === "about")
      return (
        <AboutSheet
          thread={thread}
          revision={revision}
          refresh={changed}
          left={() => {
            setGone(thread);
            go({ thread: null, sheets: [] }, true);
            changed();
          }}
        />
      );
    if (kind === "from" && Number(id) > 0)
      return (
        <FromMessageSheet thread={thread} seq={Number(id)} created={created} />
      );
    return <ResourceSheet kind={kind} id={id} color={color} />;
  }

  return (
    <WorkspaceProvider value={context}>
      <div className="shell">
        <Rail {...{ profile, workspace, overview }} current="Messaggi" />
        {areas ? (
          <Areas {...{ profile, workspace, overview }} current="Messaggi" />
        ) : (
          <main className="shelf chat" data-thread={chosen ? true : undefined}>
            <section
              className="panel threads"
              aria-label="Conversazioni"
              data-spine={(!wide && sheets.length > 0) || undefined}
            >
              {!wide && sheets.length > 0 ? (
                <button
                  type="button"
                  className="spine"
                  onClick={() => go({ sheets: [] })}
                >
                  <span className="spine-title">Messaggi</span>
                </button>
              ) : (
                <ThreadList
                  page={list.data}
                  error={list.error}
                  retry={list.retry}
                  selected={thread ?? null}
                  choose={(next) => {
                    setGone("");
                    go({ thread: next, sheets: [] });
                  }}
                  start={() => open("start")}
                />
              )}
            </section>
            <section className="panel conversation" aria-label="Conversazione">
              {thread ? (
                <Conversation
                  key={thread}
                  thread={thread}
                  anchor={message}
                  revision={revision}
                  live={signals.live}
                  refresh={changed}
                  back={() => go({ thread: null, sheets: [] })}
                  latest={() => go({ message: null })}
                />
              ) : (
                <p className="chat-wait quiet">
                  {list.data
                    ? "Scegli una conversazione o iniziane una."
                    : "Carico…"}
                </p>
              )}
            </section>
            {shelf.map((sheet, index) => {
              const leaving = index >= sheets.length;
              return (
                <WorkspaceProvider
                  key={index + sheet}
                  value={{ ...context, open: (next) => open(next, index) }}
                >
                  <SheetFrameProvider
                    value={{
                      leaving,
                      spine: !leaving && index < sheets.length - 1,
                      reopen: () => go({ sheets: sheets.slice(0, index + 1) }),
                      close: () => close(index),
                    }}
                  >
                    {content(sheet, index)}
                  </SheetFrameProvider>
                </WorkspaceProvider>
              );
            })}
            {wide && thread && sheets.length === 0 && (
              <aside
                className="panel gather"
                aria-label="In questa conversazione"
              >
                <h2>In questa conversazione</h2>
                <ResourceList resources={resources.data} thread={thread} />
              </aside>
            )}
          </main>
        )}
        {(areas || (!chosen && sheets.length === 0)) && (
          <PhoneNav
            workspace={workspace}
            count={attention.data?.total ?? 0}
            current={areas ? "areas" : null}
            areas={() => setAreas(!areas)}
          />
        )}
      </div>
    </WorkspaceProvider>
  );
}
