"use client";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Check, ChevronDown, ChevronUp, LoaderCircle, X } from "lucide-react";

/**
 * The activity island (Strati layer 2): one floating place for long-running
 * work such as uploads. Modules keep their own inline status messages; the
 * island adds progress that survives navigation between modules.
 */
export type ActivityState = "running" | "done" | "error";
export interface Activity {
  id: string;
  title: string;
  detail: string;
  state: ActivityState;
  /** Optional retry for a failed activity. */
  retry?: () => void;
}
interface IslandApi {
  start: (title: string, detail: string) => string;
  update: (id: string, patch: Partial<Omit<Activity, "id">>) => void;
}

const IslandContext = createContext<IslandApi | null>(null);
const settleMs = 6000;

export function useIsland() {
  return useContext(IslandContext);
}

export function IslandProvider({ children }: { children: ReactNode }) {
  const [activities, setActivities] = useState<Activity[]>([]);
  const [expanded, setExpanded] = useState(false);
  const timers = useRef(new Map<string, number>());
  const settle = useCallback((id: string) => {
    window.clearTimeout(timers.current.get(id));
    timers.current.set(
      id,
      window.setTimeout(() => {
        timers.current.delete(id);
        setActivities((rows) => rows.filter((row) => row.id !== id));
      }, settleMs),
    );
  }, []);
  const api = useMemo<IslandApi>(
    () => ({
      start(title, detail) {
        const id = crypto.randomUUID();
        setActivities((rows) => [
          ...rows,
          { id, title, detail, state: "running" },
        ]);
        return id;
      },
      update(id, patch) {
        setActivities((rows) =>
          rows.map((row) => (row.id === id ? { ...row, ...patch } : row)),
        );
        if (patch.state === "done") settle(id);
        else window.clearTimeout(timers.current.get(id));
      },
    }),
    [settle],
  );
  useEffect(() => {
    const pending = timers.current;
    return () => pending.forEach((timer) => window.clearTimeout(timer));
  }, []);
  useEffect(() => {
    if (!activities.length) setExpanded(false);
  }, [activities.length]);
  const running = activities.filter((a) => a.state === "running").length;
  const failed = activities.filter((a) => a.state === "error").length;
  const latest = activities.at(-1);
  const summary = running
    ? running === 1
      ? latest?.state === "running"
        ? latest.title
        : "1 attività in corso"
      : running + " attività in corso"
    : failed
      ? failed === 1
        ? "1 attività non riuscita"
        : failed + " attività non riuscite"
      : (latest?.title ?? "");
  return (
    <IslandContext.Provider value={api}>
      {children}
      {activities.length > 0 && (
        <section className="island" aria-label="Attività in corso">
          {expanded && (
            <ul className="island-list">
              {activities.map((activity) => (
                <li key={activity.id} data-state={activity.state}>
                  <span className="island-mark" aria-hidden="true">
                    {activity.state === "running" ? (
                      <LoaderCircle size={16} className="spin" />
                    ) : activity.state === "done" ? (
                      <Check size={16} />
                    ) : (
                      <X size={16} />
                    )}
                  </span>
                  <span className="island-text">
                    <strong>{activity.title}</strong>
                    <small>{activity.detail}</small>
                  </span>
                  {activity.state === "error" && activity.retry && (
                    <button
                      type="button"
                      className="secondary"
                      onClick={() => {
                        api.update(activity.id, {
                          state: "running",
                          detail: "Nuovo tentativo…",
                        });
                        activity.retry?.();
                      }}
                    >
                      Riprova
                    </button>
                  )}
                  {activity.state !== "running" && (
                    <button
                      type="button"
                      className="icon-btn"
                      aria-label={"Nascondi " + activity.title}
                      onClick={() =>
                        setActivities((rows) =>
                          rows.filter((row) => row.id !== activity.id),
                        )
                      }
                    >
                      <X size={14} />
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
          <button
            type="button"
            className="island-pill"
            aria-expanded={expanded}
            onClick={() => setExpanded(!expanded)}
          >
            <span
              className="island-dot"
              data-state={running ? "running" : failed ? "error" : "done"}
              aria-hidden="true"
            />
            <span className="island-summary">{summary}</span>
            {activities.length > 1 && (
              <span className="island-count">{activities.length}</span>
            )}
            {expanded ? (
              <ChevronDown size={15} aria-hidden="true" />
            ) : (
              <ChevronUp size={15} aria-hidden="true" />
            )}
          </button>
        </section>
      )}
    </IslandContext.Provider>
  );
}
