import { localEventDay } from "../../model";
import { msg, t } from "../../text";
import type { RoomGrant } from "../../meeting-media";
import type { PersonSummary } from "../person";

export interface CallPerson extends PersonSummary {
  state: "ringing" | "joined" | "left" | "declined" | "missed";
  /** Participant of the media service, while connected. */
  media?: string;
}
export interface CallItem {
  id: string;
  thread_id: string;
  title: string;
  group: boolean;
  project_id: string | null;
  video: boolean;
  started_at: string;
  answered_at: string | null;
  ended_at: string | null;
  own: boolean;
  caller: PersonSummary;
  /** What the reader did with it. Missing when nobody called the reader. */
  state: CallPerson["state"] | null;
  people: CallPerson[];
}
export interface CallList {
  /** False where the installation has no media service. */
  enabled: boolean;
  items: CallItem[];
}
export type CallGrant = RoomGrant & { id: string };
/** The call that this tab takes part in. */
export interface ActiveCall {
  workspace: string;
  thread: string;
  title: string;
  video: boolean;
  /** The reader called, so the others still have to answer. */
  own: boolean;
  grant: CallGrant;
}

/** More people than this belong in a meeting. */
export const callLimit = 20;
export const callErrors = {
  404: msg("The call is over."),
  409: msg("The call has changed meanwhile. Try again."),
  422: msg(
    "There are too many people here for a call. Plan a meeting instead.",
  ),
  423: msg("Calls between you are suspended."),
  503: msg(
    "The call server is off or isn’t answering. Try again shortly or tell the people who run Forma.",
  ),
};

/** Minutes and seconds between the answer and the end. */
export function callLength({ answered_at, ended_at }: CallItem) {
  if (!answered_at || !ended_at) return "";
  const seconds = Math.max(
    0,
    Math.round((Date.parse(ended_at) - Date.parse(answered_at)) / 1000),
  );
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

/** How a past call went, seen by the reader. */
export function callOutcome(call: CallItem) {
  const { own, answered_at, state, people, caller, group } = call;
  if (answered_at && (own || state === "joined" || state === "left"))
    return call.video ? t("Video call") : t("Call");
  if (own)
    return !group &&
      people.some(({ id, state }) => id !== caller.id && state === "declined")
      ? t("Call declined")
      : t("Nobody answered");
  if (state === "declined") return t("You declined the call");
  return state === "missed" ? t("Missed call") : t("Call without you");
}

export const callDay = ({ started_at }: CallItem, zone: string) =>
  localEventDay(started_at, zone);
