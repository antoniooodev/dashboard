"use client";

import { useSearchParams } from "next/navigation";
import { useCallback, useState } from "react";
import { t } from "../../text";
import { AreaObject } from "../art";
import { localEventDay, type CalendarEvent } from "../../model";
import { useAttention } from "../attention";
import { PhoneNav } from "../phone-nav";
import { Areas, Rail } from "../rail";
import { usePulse, type Meeting, type PermanentRoom } from "../room/meeting";
import { WorkspaceSession, type Session } from "../session";
import { ResourceSheet } from "../sheets";
import { SheetStack } from "../sheet-stack";
import {
  maximumSheets,
  splitSheet,
  useFocusReturn,
  useShelfKeys,
  useWide,
} from "../shelf";
import { isDay } from "../week";
import {
  useResource,
  ScreenProvider,
  type WorkspaceContext,
} from "../workspace";
import { groupMeetings, MeetingList, type MeetingPage } from "./meeting-list";
import { MeetingView, RoomView } from "./meeting-view";
import { ScheduleSheet } from "./schedule-sheet";

/** The address holds the meeting or permanent room and the open sheets. */
function useMeetingAddress() {
  const parameters = useSearchParams();
  const go = useCallback(
    (
      change: {
        workspace?: string;
        meeting?: string | null;
        room?: string;
        sheets?: string[];
      },
      replace = false,
    ) => {
      const next = new URLSearchParams(location.search);
      if (change.workspace) next.set("w", change.workspace);
      if (change.meeting !== undefined || change.room) {
        next.delete("meeting");
        next.delete("room");
      }
      if (change.meeting) next.set("meeting", change.meeting);
      if (change.room) next.set("room", change.room);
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
  return {
    workspace: parameters.get("w"),
    meeting: parameters.get("meeting"),
    room: parameters.get("room"),
    sheets: parameters.getAll("sheet").slice(0, maximumSheets),
    go,
  };
}

export default function MeetingsPage() {
  const { workspace: wanted, ...address } = useMeetingAddress();
  const { go } = address;
  const choose = useCallback(
    (workspace: string) => go({ workspace, meeting: null, sheets: [] }, true),
    [go],
  );
  return (
    <WorkspaceSession
      wanted={wanted}
      choose={choose}
      subject={t("the meetings")}
    >
      {(session) => (
        <Meetings key={session.workspace} {...session} address={address} />
      )}
    </WorkspaceSession>
  );
}

function Meetings({
  workspace,
  profile,
  overview,
  revision: loaded,
  refresh: reload,
  address,
}: Session & {
  address: Omit<ReturnType<typeof useMeetingAddress>, "workspace">;
}) {
  const { sheets, room, go } = address;
  const wide = useWide();
  const [areas, setAreas] = useState(false);
  const [changes, setChanges] = useState(0);
  const changed = useCallback(() => setChanges((count) => count + 1), []);
  const revision = loaded + changes;
  const zone = profile.timezone;
  const today = localEventDay(new Date().toISOString(), zone);
  const attention = useAttention(workspace, loaded);
  const list = useResource<MeetingPage>(
    `workspaces/${workspace}/meetings`,
    // Meetings start and end without a signal, so the list is read again.
    revision + usePulse(15_000),
  );
  const rooms = useResource<{ items: PermanentRoom[] }>(
    `workspaces/${workspace}/meeting-rooms`,
    revision,
  );
  // Wide screens open what comes first. Phones start from the list.
  const { live, planned, past } = groupMeetings(list.data?.items ?? []);
  const first = live[0] ?? planned[0] ?? past[0];
  const meeting =
    address.meeting ?? (wide && !room ? (first?.id ?? null) : null);
  const chosen = address.meeting ?? room;

  const keep = (count: number) => go({ sheets: sheets.slice(0, count) });
  useFocusReturn(sheets);
  useShelfKeys(workspace, sheets, keep);
  const projects = new Map(
    overview.projects.map((project) => [project.id, project]),
  );
  const open = (sheet: string, after = -1) =>
    go({
      ...(meeting && { meeting }),
      sheets: [...sheets.slice(0, after + 1), sheet].slice(-maximumSheets),
    });
  const context: WorkspaceContext = {
    id: workspace,
    profile,
    overview,
    projects,
    events: [] as CalendarEvent[],
    zone,
    today,
    revision: loaded,
    refresh: () => {
      reload();
      changed();
    },
    open,
  };
  const selected = list.data?.items.find(({ id }) => id === meeting);
  const project = projects.get(selected?.project_id ?? "");

  function content(sheet: string) {
    const [kind, id] = splitSheet(sheet);
    // Finished forms must not come back with the Back button.
    const saved = ({ id: next }: Meeting) => {
      changed();
      go({ meeting: next, sheets: [] }, true);
    };
    if (kind === "new") {
      const [project, day] = id.split("/");
      return (
        <ScheduleSheet
          project={project}
          day={isDay(day) && day >= today ? day : undefined}
          saved={saved}
        />
      );
    }
    if (kind === "edit") return <ScheduleSheet edit={id} saved={saved} />;
    return <ResourceSheet kind={kind} id={id} project={project} />;
  }
  const back = () => go({ meeting: null, sheets: [] });

  return (
    <ScreenProvider value={context}>
      <div className="shell">
        <Rail {...{ profile, workspace, overview }} current="meetings" />
        {areas ? (
          <Areas {...{ profile, workspace, overview }} current="meetings" />
        ) : (
          <main className="shelf chat" data-thread={chosen ? true : undefined}>
            <section
              className="panel threads"
              aria-label={t("List of meetings")}
              data-spine={(!wide && sheets.length > 0) || undefined}
            >
              {!wide && sheets.length > 0 ? (
                <button type="button" className="spine" onClick={() => keep(0)}>
                  <AreaObject name="meetings" />
                  <span className="spine-title">{t("Meetings")}</span>
                </button>
              ) : (
                <MeetingList
                  page={list.data}
                  rooms={rooms.data?.items ?? []}
                  error={list.error}
                  retry={list.retry}
                  selected={room ?? meeting}
                  choose={(kind, id) => go({ [kind]: id, sheets: [] })}
                  schedule={
                    overview.canScheduleMeeting ? () => open("new") : undefined
                  }
                />
              )}
            </section>
            <section className="panel conversation" aria-label={t("Meeting")}>
              {room ? (
                <RoomView
                  key={room}
                  room={room}
                  choose={(id) => {
                    changed();
                    go({ meeting: id, sheets: [] });
                  }}
                  back={back}
                />
              ) : meeting ? (
                <MeetingView
                  key={meeting}
                  meeting={meeting}
                  revision={revision}
                  changed={changed}
                  back={back}
                />
              ) : (
                <div className="empty">
                  <AreaObject name="meetings" />
                  <p role="status">
                    {list.data || list.error !== undefined
                      ? t("Choose a meeting from the list.")
                      : t("Loading…")}
                  </p>
                </div>
              )}
            </section>
            <SheetStack {...{ sheets, context, open, keep, content }} />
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
    </ScreenProvider>
  );
}
