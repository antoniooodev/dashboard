import { useEffect, useState } from "react";
import { CalendarDays, ChevronRight } from "lucide-react";
import { ApiError, request, scheduleLabel, type CalendarEvent } from "./model";

type Reminder = Pick<
  CalendarEvent,
  "id" | "title" | "event_day" | "starts_at" | "ends_at" | "time_zone"
>;

export function EventReminders({
  workspace,
  zone,
  minutes,
  refresh,
  expire,
  open,
}: {
  workspace: string;
  zone: string;
  minutes: number;
  refresh: number;
  expire: () => void;
  open: (id: string, day: string) => void;
}) {
  const [events, setEvents] = useState<Reminder[]>([]);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    let loading = false;
    async function load() {
      clearTimeout(timer);
      if (document.hidden || loading) return;
      loading = true;
      try {
        const rows = await request<Reminder[]>(
          "workspaces/" + workspace + "/calendar/reminders",
          { signal: controller.signal },
        );
        if (controller.signal.aborted) return;
        setEvents(rows);
        setFailed(false);
      } catch (error) {
        if (controller.signal.aborted) return;
        setEvents([]);
        if (error instanceof ApiError && error.status === 401) {
          expire();
          return;
        }
        setFailed(true);
      } finally {
        loading = false;
      }
      timer = setTimeout(load, 30_000);
    }
    void load();
    document.addEventListener("visibilitychange", load);
    return () => {
      controller.abort();
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", load);
    };
  }, [workspace, refresh, expire, minutes]);
  if (failed)
    return (
      <p role="status">Promemoria eventi temporaneamente non disponibili.</p>
    );
  if (!events.length) return null;
  return (
    <section className="card assignment-notices" aria-label="Promemoria eventi">
      <header className="card-header">
        <h2>
          {minutes === 1
            ? "Eventi nel prossimo minuto"
            : `Eventi nei prossimi ${minutes} minuti`}
        </h2>
      </header>
      <div className="list">
        {events.map((event) => (
          <button
            key={event.id}
            className="agenda-row"
            onClick={() => open(event.id, event.event_day)}
          >
            <CalendarDays size={18} />
            <span className="row-body">
              <strong>{event.title}</strong>
              <small>{scheduleLabel(event, zone)}</small>
            </span>
            <ChevronRight size={15} />
          </button>
        ))}
      </div>
    </section>
  );
}
