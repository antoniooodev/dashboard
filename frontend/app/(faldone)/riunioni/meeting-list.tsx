"use client";

import { useEffect, useState } from "react";
import { localEventDay, request } from "../../model";
import { lowered, t } from "../../text";
import { AreaObject, ProjectSolid } from "../art";
import { IconButton } from "../form-parts";
import {
  meetingPhase,
  meetingTime,
  phaseLabels,
  type Meeting,
  type PermanentRoom,
} from "../room/meeting";
import { Problem } from "../sheet";
import { dayNumber, weekdayLabel } from "../week";
import { useAction, useWorkspace } from "../workspace";

export interface MeetingPage {
  items: Meeting[];
  next: string | null;
}

/** The service lists the latest start first. Upcoming meetings read forward. */
export function groupMeetings(items: Meeting[]) {
  const live: Meeting[] = [];
  const planned: Meeting[] = [];
  const past: Meeting[] = [];
  for (const meeting of items) {
    const phase = meetingPhase(meeting);
    (phase === "live" ? live : phase === "scheduled" ? planned : past).push(
      meeting,
    );
  }
  return { live, planned: planned.reverse(), past };
}

export function MeetingList({
  page,
  rooms,
  error,
  retry,
  selected,
  choose,
  schedule,
}: {
  page: MeetingPage | undefined;
  rooms: PermanentRoom[];
  error: number | undefined;
  retry: () => void;
  selected: string | null;
  choose: (kind: "meeting" | "room", id: string) => void;
  /** Missing when the reader cannot schedule meetings. */
  schedule?: () => void;
}) {
  const { id, projects, zone, today } = useWorkspace();
  const [older, setOlder] = useState<MeetingPage | null>(null);
  const { run, busy, problem } = useAction(() => {});
  // A new first page can change the order, so older pages start again.
  const first = page?.items.map((meeting) => meeting.id).join();
  useEffect(() => setOlder(null), [first]);
  const next = older ? older.next : page?.next;
  const items = [
    ...(page?.items ?? []),
    ...(older?.items ?? []).filter(
      (item) => !page?.items.some((entry) => entry.id === item.id),
    ),
  ];
  const { live, planned, past } = groupMeetings(items);

  async function more() {
    const result = await run(() =>
      request<MeetingPage>(
        `workspaces/${id}/meetings?after=${encodeURIComponent(next!)}`,
      ),
    );
    if (result)
      setOlder((previous) => ({
        items: [...(previous?.items ?? []), ...result.value.items],
        next: result.value.next,
      }));
  }
  const group = (label: string, meetings: Meeting[]) =>
    meetings.length > 0 && (
      <section aria-label={label}>
        <h2 className="list-title">{label}</h2>
        <ul>
          {meetings.map((meeting) => {
            const phase = meetingPhase(meeting);
            const project = projects.get(meeting.project_id ?? "");
            const day = localEventDay(meeting.starts_at, zone);
            return (
              <li key={meeting.id}>
                <button
                  type="button"
                  className="thread"
                  aria-current={meeting.id === selected ? "true" : undefined}
                  onClick={() => choose("meeting", meeting.id)}
                >
                  <span className="thread-day" aria-hidden="true">
                    <span>{weekdayLabel(day)}</span>
                    {dayNumber(day)}
                  </span>
                  <span className="thread-text">
                    <strong>{meeting.title}</strong>
                    <span>
                      {meetingTime(meeting, zone, today)}
                      {["missed", "cancelled"].includes(phase) &&
                        ", " + lowered(t(phaseLabels[phase]))}
                    </span>
                  </span>
                  {project && <ProjectSolid project={project} />}
                </button>
              </li>
            );
          })}
        </ul>
      </section>
    );

  return (
    <div className="thread-scroll">
      <div className="thread-head">
        <span className="phone-only">
          <AreaObject name="meetings" />
        </span>
        <h1>{t("Meetings")}</h1>
        {schedule && (
          <IconButton
            icon="plus"
            label={t("New meeting")}
            bare={false}
            data-opens="new"
            onClick={schedule}
          />
        )}
      </div>
      {error !== undefined && (
        <p className="problem" role="alert">
          {error === 403
            ? t("Meetings aren’t active in this workspace.")
            : t("The list may not be up to date.")}{" "}
          <button type="button" className="link" onClick={retry}>
            {t("Try again")}
          </button>
        </p>
      )}
      {!page && error === undefined && (
        <p role="status" className="loading">
          {t("Loading…")}
        </p>
      )}
      {page && !items.length && !rooms.length && (
        <div className="empty">
          <AreaObject name="meetings" />
          <p>
            {schedule
              ? t("No meetings. Schedule the first one.")
              : t("No meetings. The ones you’re invited to appear here.")}
          </p>
        </div>
      )}
      {group(t("Now"), live)}
      {group(t("Scheduled"), planned)}
      {rooms.length > 0 && (
        <section aria-label={t("Permanent rooms")}>
          <h2 className="list-title">{t("Permanent rooms")}</h2>
          <ul>
            {rooms.map((room) => (
              <li key={room.id}>
                <button
                  type="button"
                  className="thread"
                  aria-current={room.id === selected ? "true" : undefined}
                  onClick={() => choose("room", room.id)}
                >
                  <AreaObject name="meetings" />
                  <span className="thread-text">
                    <strong>{room.title}</strong>
                    <span>
                      {room.meeting_id ? t("Open now") : t("Closed::room")}
                    </span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
      {group(t("Past"), past)}
      <Problem>{problem}</Problem>
      {next && (
        <button
          type="button"
          className="button thread-more"
          disabled={busy}
          onClick={() => void more()}
        >
          {t("Earlier meetings")}
        </button>
      )}
    </div>
  );
}
