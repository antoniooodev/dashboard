import { useEffect, useRef, useState } from "react";
import { localEventDay, request, type Overview, type Profile } from "../model";
import { t } from "../text";
import type { Area, ProjectLook, Tone } from "./art";
import { timeLabel } from "./week";
import { useKept } from "./workspace";

interface DaySignals {
  tasks: {
    waiting: number;
    started: number;
    done: number;
    new: number;
  } | null;
  meeting: { id: string; title: string; starts_at: string } | null;
  /** Appointments of today that are not over, and the next one with a time. */
  events: {
    today: number;
    next: { title: string; starts_at: string } | null;
  } | null;
  /** Files on their way: to accept, and sent without an answer. */
  transfers: { received: number; sent: number } | null;
  expenses: { decide: number; waiting: number } | null;
  /** Tasks due this week. */
  week: { planned: number; done: number } | null;
  /** Articles that ran out, below their minimum and about to arrive. */
  stock: { out: number; low: number; coming: number } | null;
}
/** An appointment this close needs the reader soon. */
const near = 60 * 60_000;
export interface Signal {
  tone?: Tone;
  /** A few characters beside the name of the area. */
  note?: string;
  /** Its solid takes the place of the object of the area. */
  project?: ProjectLook;
  /** What the color means, for whoever does not see it. */
  says: string;
}

/** Reads again every half minute and on return, while somebody looks. */
export function useWhileSeen(read: () => void) {
  const latest = useRef(read);
  useEffect(() => {
    latest.current = read;
  });
  useEffect(() => {
    const update = () => {
      if (!document.hidden) latest.current();
    };
    const timer = setInterval(update, 30_000);
    document.addEventListener("visibilitychange", update);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", update);
    };
  }, []);
}

/**
 * What the areas say about the day of the reader. Red waits for the reader,
 * orange is going on or near, green is settled. Every color has its words.
 */
export function useDaySignals({
  profile,
  workspace,
  overview,
  current,
}: {
  profile: Profile;
  workspace: string;
  overview: Overview;
  current: string;
}): Partial<Record<Area, Signal>> {
  const [tick, setTick] = useState(0);
  const read = () => setTick((count) => count + 1);
  // A change on the screen reads the overview again, and this with it.
  useEffect(read, [overview]);
  useWhileSeen(read);
  const path = `workspaces/${workspace}/signals`;
  const { data } = useKept<DaySignals>(path, tick);
  const fresh = data?.tasks?.new ?? 0;
  const looking = current === "tasks";
  useEffect(() => {
    if (!looking || !fresh || document.hidden) return;
    request(path + "/tasks", { method: "PUT" }).then(
      () => setTick((count) => count + 1),
      () => undefined,
    );
  }, [looking, fresh, path]);

  const today = localEventDay(new Date().toISOString(), profile.timezone);
  const signals: Partial<Record<Area, Signal>> = {};
  if (data?.tasks) {
    const { waiting, started, done } = data.tasks;
    const note =
      fresh && !looking ? t("new {count}", { count: fresh }) : undefined;
    if (waiting)
      signals.tasks = {
        tone: "red",
        note,
        says: t("To do: {count}", { count: waiting }),
      };
    else if (started)
      signals.tasks = {
        tone: "orange",
        note,
        says: t("In progress: {count}", { count: started }),
      };
    else if (done) signals.tasks = { tone: "green", says: t("All done") };
  }
  if (data?.meeting) {
    const time = timeLabel(data.meeting.starts_at, profile.timezone);
    signals.meetings = {
      tone: "green",
      note: time,
      says: t("{event} today at {time}", { event: data.meeting.title, time }),
    };
  }
  if (data?.events?.today) {
    const { today: count, next } = data.events;
    const time = next && timeLabel(next.starts_at, profile.timezone);
    signals.calendar = {
      tone:
        next && Date.parse(next.starts_at) - Date.now() < near
          ? "orange"
          : "green",
      note: time ?? undefined,
      says:
        next && time
          ? t("{event} today at {time}", { event: next.title, time })
          : t("Today: {count}", { count }),
    };
  }
  if (data?.transfers?.received)
    signals.documents = {
      tone: "red",
      note: String(data.transfers.received),
      says: t("Files to accept: {count}", { count: data.transfers.received }),
    };
  else if (data?.transfers?.sent)
    signals.documents = {
      tone: "orange",
      says: t("Sent, waiting for an answer: {count}", {
        count: data.transfers.sent,
      }),
    };
  if (data?.expenses?.decide)
    signals.expenses = {
      tone: "red",
      note: String(data.expenses.decide),
      says: t("Expenses to decide: {count}", { count: data.expenses.decide }),
    };
  else if (data?.expenses?.waiting)
    signals.expenses = {
      tone: "orange",
      says: t("Your expenses waiting for an answer: {count}", {
        count: data.expenses.waiting,
      }),
    };
  if (data?.stock) {
    const { out, low, coming } = data.stock;
    if (out)
      signals.warehouse = {
        tone: "red",
        note: String(out),
        says: t("Out of stock: {count}", { count: out }),
      };
    else if (low)
      signals.warehouse = {
        tone: "orange",
        note: String(low),
        says: t("Running low: {count}", { count: low }),
      };
    else if (coming)
      signals.warehouse = {
        tone: "green",
        says: t("On the way: {count}", { count: coming }),
      };
  }
  if (data?.week?.planned) {
    const share = Math.round((data.week.done / data.week.planned) * 100);
    signals.numbers = {
      note: t("{share}%", { share }),
      says: t("{share}% of this week’s tasks done", { share }),
    };
  }
  const project = nextProject(overview.projects, today);
  if (project) {
    const days = daysBetween(today, project.ends_on!);
    signals.projects = {
      project,
      note: days < 0 ? t("late") : t("{days}d", { days }),
      says:
        days < 0
          ? t("{name} is past its end", { name: project.name })
          : days === 0
            ? t("{name} ends today", { name: project.name })
            : days === 1
              ? t("{name} ends tomorrow", { name: project.name })
              : t("{name} ends in {days} days", { name: project.name, days }),
    };
  }
  return signals;
}

const daysBetween = (from: string, to: string) =>
  Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);

/** The running project that ends first, within the coming month. */
export function nextProject(projects: Overview["projects"], today: string) {
  return projects
    .filter(
      ({ status, ends_on }) =>
        (status === "active" || status === "planned") &&
        ends_on &&
        daysBetween(today, ends_on) <= 30,
    )
    .sort((first, second) => (first.ends_on! < second.ends_on! ? -1 : 1))[0];
}
