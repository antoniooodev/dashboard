import { useEffect, useState } from "react";
import type { CalendarEvent, Overview, Profile } from "../model";
import { AreaObject } from "./art";
import { durationLabel } from "./attention";
import { ScreenLink } from "./screen-link";
import { timeLabel } from "./week";
import { useResource } from "./workspace";

type Reminder = Pick<CalendarEvent, "id" | "title" | "event_day"> & {
  starts_at: string;
};

/** Dismissed until the page loads again. */
const seen = new Set<string>();

/**
 * The next appointment that is about to start, on every screen. The service
 * applies the lead time and the quiet hours that the reader chose.
 */
export function Reminders({
  profile,
  workspace,
  overview,
}: {
  profile: Profile;
  workspace: string;
  overview: Overview;
}) {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const update = () => {
      if (!document.hidden) setTick((count) => count + 1);
    };
    const timer = setInterval(update, 30_000);
    document.addEventListener("visibilitychange", update);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", update);
    };
  }, []);
  const { data } = useResource<Reminder[]>(
    overview.modules.calendar
      ? `workspaces/${workspace}/calendar/reminders`
      : null,
    tick,
  );
  const now = Date.now();
  const [next, ...others] = (data ?? []).filter(
    ({ id, starts_at }) =>
      Date.parse(starts_at) > now && !seen.has(id + starts_at),
  );
  if (!next) return null;
  const minutes = Math.ceil((Date.parse(next.starts_at) - now) / 60_000);
  const address = (path: string, parameters: Record<string, string> = {}) =>
    `${path}?${new URLSearchParams({ w: workspace, ...parameters })}`;
  return (
    <section className="reminder night" aria-label="Promemoria">
      <AreaObject name="calendar" />
      {/* The countdown stays outside, so that only a new event is announced. */}
      <p role="status">
        <strong>{next.title}</strong> alle{" "}
        {timeLabel(next.starts_at, profile.timezone)}
      </p>
      <span>tra {durationLabel(minutes)}</span>
      <ScreenLink
        className="link"
        href={address("/settimana", {
          day: next.event_day,
          sheet: "event:" + next.id,
        })}
      >
        Apri<span className="visually-hidden"> {next.title}</span>
      </ScreenLink>
      <button
        type="button"
        className="link"
        onClick={() => {
          seen.add(next.id + next.starts_at);
          setTick((count) => count + 1);
        }}
      >
        Nascondi
      </button>
      {others.length > 0 && (
        <ScreenLink className="link" href={address("/agenda")}>
          {others.length === 1 ? "Un altro" : `Altri ${others.length}`} in
          agenda
        </ScreenLink>
      )}
    </section>
  );
}
