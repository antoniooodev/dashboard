import { useEffect, useState } from "react";
import { localEventDay } from "../../model";
import { msg } from "../../text";
import type { PersonSummary } from "../person";
import { nearDayLabel, sentence, timeLabel } from "../week";

export type Person = PersonSummary;
/** Someone the reader can see in the room. */
export interface RoomPerson extends PersonSummary {
  host: boolean;
  /** Participant of the media service, while connected. */
  media?: string;
}
export type Access = "invited" | "waiting" | "admitted" | "removed";
export type Answer = "accepted" | "tentative" | "declined";
export interface Meeting {
  id: string;
  title: string;
  agenda: string;
  starts_at: string;
  ends_at: string;
  time_zone: string;
  project_id: string | null;
  host: boolean;
  host_name: string;
  e2ee: boolean;
  revision: number;
  state: "scheduled" | "live" | "ended" | "cancelled";
  access: Access;
  response: Answer | "pending";
  rsvp_version: number;
  /** Only the organizer receives the roster. */
  participants: (Person & { access: Access })[] | null;
}
export interface PermanentRoom {
  id: string;
  title: string;
  host: boolean;
  meeting_id: string | null;
}

/** The service opens a room from 15 minutes before until the planned end. */
const early = 15 * 60_000;
export const opensAt = ({ starts_at }: Meeting) =>
  new Date(Date.parse(starts_at) - early).toISOString();

/** What the meeting means now. A planned end also closes a live room. */
export function meetingPhase(meeting: Meeting) {
  const over = Date.parse(meeting.ends_at) <= Date.now();
  if (meeting.state === "live") return over ? "ended" : "live";
  if (meeting.state === "scheduled") return over ? "missed" : "scheduled";
  return meeting.state;
}
export const phaseLabels = {
  live: msg("In progress"),
  scheduled: msg("Scheduled::meeting"),
  missed: msg("Not started"),
  ended: msg("Ended"),
  cancelled: msg("Cancelled::meeting"),
};

export function meetingTime(
  { starts_at, ends_at }: Pick<Meeting, "starts_at" | "ends_at">,
  zone: string,
  today: string,
) {
  const day = nearDayLabel(localEventDay(starts_at, zone), today);
  return `${sentence(day)}, ${timeLabel(starts_at, zone)}\u2060–\u2060${timeLabel(ends_at, zone)}`;
}

/** Counts up while the page is visible, so that open data is read again. */
export function usePulse(milliseconds: number, active = true) {
  const [count, setCount] = useState(0);
  useEffect(() => {
    if (!active) return;
    const beat = () => {
      if (!document.hidden) setCount((value) => value + 1);
    };
    const timer = setInterval(beat, milliseconds);
    document.addEventListener("visibilitychange", beat);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", beat);
    };
  }, [milliseconds, active]);
  return count;
}

export const mediaErrors = {
  400: msg("Check times, project and people invited."),
  409: msg(
    "The meeting has changed meanwhile. The data was loaded again: check it and try again.",
  ),
  503: msg(
    "The call server is off or isn’t answering, so the room can’t open. Try again shortly or tell the people who run Forma.",
  ),
};
