import { useEffect, useRef, useState } from "react";
import { request, type Overview, type Profile } from "../model";
import { t } from "../text";
import type { Area, Tone } from "./art";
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
}
export interface Signal {
  tone?: Tone;
  /** A few characters beside the name of the area. */
  note?: string;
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
 * What the areas say about the day of the reader: the state of the tasks, how
 * many are new and the time of the next meeting of today.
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
  return signals;
}
