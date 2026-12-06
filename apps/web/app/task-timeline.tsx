"use client";

import { useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { displayDay, statusLabels, type Project, type Task } from "./model";

const dayMilliseconds = 86400000;
const period = 28;
const minimum = Date.parse("0001-01-01");
const maximum = Date.parse("9999-12-04");
const shortDay = new Intl.DateTimeFormat("it-IT", {
  day: "numeric",
  month: "short",
  timeZone: "UTC",
});

function dayString(time: number) {
  return new Date(time).toISOString().slice(0, 10);
}

export function TaskTimeline({
  tasks,
  projects,
  today,
  busy,
  open,
}: {
  tasks: Task[];
  projects: Map<string, Project>;
  today: string;
  busy: boolean;
  open: (task: Task) => void;
}) {
  const [start, setStart] = useState(() =>
    Math.min(Date.parse(today), maximum),
  );
  const end = start + (period - 1) * dayMilliseconds;
  const rows = tasks
    .map((task) => ({
      task,
      first: Date.parse(task.starts_on ?? task.due),
      last: Date.parse(task.due),
    }))
    .filter(({ first, last }) => first <= end && last >= start)
    .sort(
      (a, b) =>
        a.first - b.first ||
        a.last - b.last ||
        a.task.title.localeCompare(b.task.title, "it"),
    );
  const percent = (days: number) => (days * 100) / period + "%";
  return (
    <section aria-label="Timeline attività" className="task-timeline">
      <div className="task-timeline-toolbar toolbar">
        <label>
          Inizio periodo
          <input
            type="date"
            min="0001-01-01"
            max="9999-12-04"
            value={dayString(start)}
            onChange={(event) => {
              const time = Date.parse(event.target.value);
              if (Number.isFinite(time) && time >= minimum && time <= maximum)
                setStart(time);
            }}
          />
        </label>
        <button
          type="button"
          className="icon-btn"
          aria-label="Periodo precedente"
          disabled={start <= minimum}
          onClick={() =>
            setStart(Math.max(minimum, start - period * dayMilliseconds))
          }
        >
          <ChevronLeft size={18} />
        </button>
        <button
          type="button"
          className="icon-btn"
          aria-label="Periodo successivo"
          disabled={start >= maximum}
          onClick={() =>
            setStart(Math.min(maximum, start + period * dayMilliseconds))
          }
        >
          <ChevronRight size={18} />
        </button>
        <button
          type="button"
          className="secondary"
          onClick={() => setStart(Math.min(Date.parse(today), maximum))}
        >
          Oggi
        </button>
        <span aria-live="polite">
          {displayDay(dayString(start))} – {displayDay(dayString(end))}
        </span>
      </div>
      {!rows.length ? (
        <p className="empty">Nessuna attività nel periodo selezionato.</p>
      ) : (
        <div
          className="task-timeline-scroll"
          tabIndex={0}
          role="region"
          aria-label="Diagramma di Gantt delle attività filtrate"
        >
          <div className="task-timeline-grid">
            <div className="task-timeline-axis" aria-hidden="true">
              <span>Attività</span>
              <div>
                {[0, 7, 14, 21].map((day) => (
                  <span key={day}>
                    {shortDay.format(start + day * dayMilliseconds)}
                  </span>
                ))}
              </div>
            </div>
            <ul className="list">
              {rows.map(({ task, first, last }) => {
                const left = (Math.max(first, start) - start) / dayMilliseconds;
                const width =
                  (Math.min(last, end) - Math.max(first, start)) /
                    dayMilliseconds +
                  1;
                return (
                  <li className="task-timeline-row" key={task.id}>
                    <div className="task-timeline-label">
                      <button
                        type="button"
                        className="text-btn"
                        disabled={busy}
                        onClick={() => open(task)}
                      >
                        {task.title}
                      </button>
                      <small>
                        {projects.get(task.project_id)?.name} ·{" "}
                        {statusLabels[task.status]}
                        {task.milestone && " · Traguardo"}
                      </small>
                      <small>
                        {task.starts_on && task.starts_on !== task.due
                          ? displayDay(task.starts_on) + " – "
                          : ""}
                        {displayDay(task.due)}
                        {task.estimated_minutes &&
                          " · Stima " + task.estimated_minutes + " min"}
                      </small>
                    </div>
                    <div className="task-timeline-track" aria-hidden="true">
                      <span
                        className={
                          "task-timeline-bar" +
                          (task.milestone ? " milestone" : "")
                        }
                        style={
                          task.milestone
                            ? {
                                left: percent(
                                  (Math.min(last, end) - start) /
                                    dayMilliseconds,
                                ),
                              }
                            : { left: percent(left), width: percent(width) }
                        }
                      />
                    </div>
                  </li>
                );
              })}
            </ul>
          </div>
        </div>
      )}
    </section>
  );
}
