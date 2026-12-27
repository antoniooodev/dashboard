"use client";

import { useSearchParams } from "next/navigation";
import { useCallback, useState } from "react";
import { t } from "../../text";
import { AreaObject } from "../art";
import { localEventDay } from "../../model";
import { useAttention } from "../attention";
import { PhoneNav } from "../phone-nav";
import { Areas, Rail, useAreas } from "../rail";
import { WorkspaceSession, type Session } from "../session";
import { SheetStack } from "../sheet-stack";
import { ResourceSheet } from "../sheets";
import {
  beside,
  maximumSheets,
  splitSheet,
  useFocusReturn,
  useShelfKeys,
  useWide,
} from "../shelf";
import {
  useResource,
  ScreenProvider,
  type WorkspaceContext,
} from "../workspace";
import { AboutSheet } from "./about-sheet";
import { useChat, type Resources } from "./chat";
import { Conversation } from "./conversation";
import { FromMessageSheet } from "./from-message-sheet";
import { ResourceList } from "./resources";
import { noteChatChange, useChatSignals } from "./signals";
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
    <WorkspaceSession
      wanted={wanted}
      choose={choose}
      subject={t("the messages")}
    >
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
  const [areas, setAreas] = useAreas();
  const signals = useChatSignals(workspace);
  const changed = useCallback(() => noteChatChange(workspace), [workspace]);
  const revision = loaded + signals.revision;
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
  const keep = (count: number) => go({ sheets: sheets.slice(0, count) });
  useFocusReturn(sheets);
  useShelfKeys(workspace, sheets, keep);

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
  const project = projects.get(current?.project_id ?? "");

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
    return <ResourceSheet kind={kind} id={id} project={project} />;
  }

  return (
    <ScreenProvider value={context}>
      <div className="shell">
        <Rail {...{ profile, workspace, overview }} current="messages" />
        {areas ? (
          <Areas {...{ profile, workspace, overview }} current="messages" />
        ) : (
          <main className="shelf chat" data-thread={chosen ? true : undefined}>
            <section
              className="panel threads"
              aria-label={t("Conversations")}
              data-spine={(!wide && beside(sheets) > 0) || undefined}
            >
              {!wide && beside(sheets) > 0 ? (
                <button
                  type="button"
                  className="spine"
                  onClick={() => go({ sheets: [] })}
                >
                  <AreaObject name="messages" />
                  <span className="spine-title">{t("Messages")}</span>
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
            <section
              className="panel conversation"
              aria-label={t("Conversation")}
            >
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
                <div className="empty">
                  <AreaObject name="messages" />
                  <p role="status">
                    {list.data
                      ? t("Choose a conversation or start one.")
                      : t("Loading…")}
                  </p>
                </div>
              )}
            </section>
            <SheetStack {...{ sheets, context, open, keep, content }} />
            {wide && thread && beside(sheets) === 0 && (
              <aside
                className="panel gather"
                aria-label={t("In this conversation")}
              >
                <h2>{t("In this conversation")}</h2>
                <ResourceList resources={resources.data} thread={thread} />
              </aside>
            )}
          </main>
        )}
        {(areas || (!chosen && beside(sheets) === 0)) && (
          <PhoneNav
            workspace={workspace}
            count={attention.data?.total ?? 0}
            current={areas ? "areas" : null}
            areas={() => setAreas(!areas)}
          />
        )}
      </div>
    </ScreenProvider>
  );
}
