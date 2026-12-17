import { useState } from "react";
import type { CalendarEvent, Project } from "./model";
import { QuickEvent } from "./quick-event";

const minutesPerDay = 1440;
const defaultStartHour = 8;
const defaultEndHour = 19;

type Block = {
  event: CalendarEvent;
  start: number;
  end: number;
  lane: number;
  lanes: number;
};

/**
 * Hour grid for the week view. It places timed events by their wall-clock
 * time in the viewer's zone, so daylight-saving days keep correct positions.
 * All-day events and deadlines stay in the week header row; this grid is a
 * visual supplement to the selected-day list, which remains the full record.
 */
export function WeekTimeline({
  days,
  events,
  zone,
  today,
  projects,
  openEvent,
  create,
  more,
  busy = false,
}: {
  days: string[];
  events: CalendarEvent[];
  zone: string;
  today: string;
  projects: Map<string, Project>;
  openEvent: (id: string) => void;
  /** Creates a personal timed event from the quick composer. */
  create?: (fields: object) => void;
  /** Opens the full event form for a day. */
  more?: (day: string) => void;
  busy?: boolean;
}) {
  const [draft, setDraft] = useState<{
    day: string;
    start: number;
    at: { x: number; y: number };
  } | null>(null);
  const localDay = new Intl.DateTimeFormat("en-CA", {
    timeZone: zone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  const localTime = new Intl.DateTimeFormat("en-GB", {
    timeZone: zone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  const clock = new Intl.DateTimeFormat("it-IT", {
    timeZone: zone,
    hour: "2-digit",
    minute: "2-digit",
  });
  function minutes(instant: Date) {
    const parts = localTime.formatToParts(instant);
    const value = (type: string) =>
      Number(parts.find((part) => part.type === type)?.value ?? 0);
    return value("hour") * 60 + value("minute");
  }

  const columns = days.map((day) => {
    const blocks: Block[] = [];
    for (const event of events) {
      if (!event.starts_at || !event.ends_at) continue;
      const startsAt = new Date(event.starts_at);
      const endsAt = new Date(event.ends_at);
      const firstDay = localDay.format(startsAt);
      const lastDay = localDay.format(endsAt);
      if (day < firstDay || day > lastDay) continue;
      const start = day === firstDay ? minutes(startsAt) : 0;
      const end = day === lastDay ? minutes(endsAt) : minutesPerDay;
      if (end <= start && day !== firstDay) continue;
      blocks.push({
        event,
        start,
        end: Math.max(end, start + 15),
        lane: 0,
        lanes: 1,
      });
    }
    blocks.sort((a, b) => a.start - b.start || b.end - a.end);
    // Greedy lanes within each cluster of overlapping events.
    let cluster: Block[] = [];
    let clusterEnd = -1;
    const closeCluster = () => {
      const lanes = Math.max(1, ...cluster.map((block) => block.lane + 1));
      for (const block of cluster) block.lanes = lanes;
      cluster = [];
    };
    for (const block of blocks) {
      if (block.start >= clusterEnd) closeCluster();
      const used = new Set(
        cluster
          .filter((other) => other.end > block.start)
          .map((other) => other.lane),
      );
      while (used.has(block.lane)) block.lane += 1;
      cluster.push(block);
      clusterEnd = Math.max(clusterEnd, block.end);
    }
    closeCluster();
    return { day, blocks };
  });

  const all = columns.flatMap((column) => column.blocks);
  const firstHour = Math.min(
    defaultStartHour,
    ...all.map((block) => Math.floor(block.start / 60)),
  );
  const lastHour = Math.max(
    defaultEndHour,
    ...all.map((block) => Math.ceil(block.end / 60)),
  );
  const span = (lastHour - firstHour) * 60;
  const position = (value: number) =>
    (Math.min(Math.max(value - firstHour * 60, 0), span) / span) * 100;
  const now = minutes(new Date());
  const showNow =
    days.includes(today) && now >= firstHour * 60 && now <= lastHour * 60;

  return (
    <section
      className="week-timeline"
      aria-label="Orari della settimana"
      style={{ "--week-hours": lastHour - firstHour } as React.CSSProperties}
    >
      <div className="week-timeline-hours" aria-hidden="true">
        {Array.from({ length: lastHour - firstHour }, (_, index) => (
          <span key={index}>
            {String(firstHour + index).padStart(2, "0")}:00
          </span>
        ))}
      </div>
      {columns.map(({ day, blocks }) => (
        <div
          key={day}
          className={"week-timeline-day" + (day === today ? " today" : "")}
          onClick={(event) => {
            // Pointer shortcut; the per-day button below is the keyboard path.
            if (!create || event.target !== event.currentTarget) return;
            const rect = event.currentTarget.getBoundingClientRect();
            const offset = ((event.clientY - rect.top) / rect.height) * span;
            const start = Math.min(
              firstHour * 60 + Math.floor(offset / 30) * 30,
              23 * 60 + 30,
            );
            setDraft({
              day,
              start,
              at: { x: event.clientX, y: event.clientY },
            });
          }}
        >
          {create && (
            <button
              type="button"
              className="week-slot-add"
              onClick={(event) => {
                const rect = event.currentTarget.getBoundingClientRect();
                setDraft({
                  day,
                  start: Math.max(firstHour, 9) * 60,
                  at: { x: rect.right, y: rect.top },
                });
              }}
            >
              <span className="visually-hidden">
                {"Nuovo evento rapido, " +
                  new Intl.DateTimeFormat("it-IT", {
                    weekday: "long",
                    day: "numeric",
                    month: "long",
                    timeZone: "UTC",
                  }).format(new Date(day + "T12:00:00Z"))}
              </span>
            </button>
          )}
          {draft?.day === day && (
            <i
              className="week-event-ghost"
              aria-hidden="true"
              style={{
                top: position(draft.start) + "%",
                height:
                  Math.max(
                    position(draft.start + 60) - position(draft.start),
                    2,
                  ) + "%",
              }}
            />
          )}
          {blocks.map((block) => {
            const EventBlock = block.event.external_provider ? "div" : "button";
            return (
              <EventBlock
                key={block.event.id + "/" + day}
                type={block.event.external_provider ? undefined : "button"}
                className={
                  "week-event " +
                  (block.event.project_id
                    ? (projects.get(block.event.project_id)?.color ?? "blue")
                    : block.event.visibility === "workspace"
                      ? "teal"
                      : "blue") +
                  (block.event.cancelled ? " cancelled" : "") +
                  (block.end - block.start < 45 ? " compact" : "")
                }
                style={{
                  top: position(block.start) + "%",
                  height:
                    Math.max(position(block.end) - position(block.start), 2) +
                    "%",
                  left: (block.lane / block.lanes) * 100 + "%",
                  width: 100 / block.lanes + "%",
                }}
                onClick={
                  block.event.external_provider
                    ? undefined
                    : () => openEvent(block.event.id)
                }
              >
                <strong>
                  {block.event.cancelled ? "Annullato · " : ""}
                  {block.event.title}
                </strong>
                <small>
                  {clock.format(new Date(block.event.starts_at as string))}
                </small>
              </EventBlock>
            );
          })}
          {showNow && day === today && (
            <i
              className="week-timeline-now"
              aria-hidden="true"
              style={{ top: position(now) + "%" }}
            />
          )}
        </div>
      ))}
      {draft && create && (
        <QuickEvent
          key={draft.day + draft.start}
          day={draft.day}
          start={draft.start}
          at={draft.at}
          zone={zone}
          busy={busy}
          create={(fields) => {
            create(fields);
            setDraft(null);
          }}
          more={() => {
            const day = draft.day;
            setDraft(null);
            more?.(day);
          }}
          close={() => setDraft(null)}
        />
      )}
    </section>
  );
}
