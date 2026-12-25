import { useState } from "react";
import { statusLabels } from "../../model";
import { Icon } from "../icons";
import { addDays, dayMonthLabel, fullDayLabel, mondayOf } from "../week";
import { useWorkspace } from "../workspace";
import type { ProjectTask } from "./project-view";

const weeks = 8;
const span = weeks * 7;
const dayCount = (from: string, to: string) =>
  Math.round((Date.parse(to) - Date.parse(from)) / 86400000);

export const late = ({ status, due }: ProjectTask, today: string) =>
  status !== "done" && status !== "cancelled" && due < today;

/** Tasks on eight weeks, from their start, when they have one, to their due day. */
export function Schedule({ tasks }: { tasks: ProjectTask[] }) {
  const { today, open } = useWorkspace();
  const current = addDays(mondayOf(today), -14);
  const [first, setFirst] = useState(current);
  const last = addDays(first, span - 1);
  const active = tasks.filter(({ status }) => status !== "cancelled");
  const rows = active
    .filter(({ starts_on, due }) => (starts_on ?? due) <= last && due >= first)
    .toSorted((a, b) =>
      (a.starts_on ?? a.due).localeCompare(b.starts_on ?? b.due),
    );
  const outside = active.length - rows.length;
  const move = (days: number) => setFirst(addDays(first, days));

  return (
    <div className="plan">
      <div className="plan-tools">
        <p>
          <strong>
            {dayMonthLabel(first)} – {dayMonthLabel(last)}
          </strong>
          {outside > 0 && (
            <span className="quiet">
              {" "}
              {outside === 1
                ? "Un’attività è fuori da questo periodo."
                : `${outside} attività sono fuori da questo periodo.`}
            </span>
          )}
        </p>
        <div className="actions">
          <button
            type="button"
            className="square"
            aria-label="Quattro settimane prima"
            onClick={() => move(-28)}
          >
            <Icon name="back" size={16} />
          </button>
          <button
            type="button"
            className="square"
            aria-label="Quattro settimane dopo"
            onClick={() => move(28)}
          >
            <Icon name="forward" size={16} />
          </button>
          {first !== current && (
            <button
              type="button"
              className="button"
              onClick={() => setFirst(current)}
            >
              Oggi
            </button>
          )}
        </div>
      </div>
      <div className="plan-weeks" aria-hidden="true">
        {Array.from({ length: weeks }, (_, index) => {
          const monday = addDays(first, index * 7);
          return (
            <span
              key={monday}
              data-today={monday === mondayOf(today) || undefined}
            >
              {dayMonthLabel(monday)}
            </span>
          );
        })}
      </div>
      {!rows.length && (
        <p className="quiet">Nessuna attività in queste settimane.</p>
      )}
      <ul>
        {rows.map((task) => {
          const from =
            task.starts_on && task.starts_on < task.due
              ? task.starts_on
              : task.due;
          const start = Math.max(0, dayCount(first, from));
          const end = Math.min(span, dayCount(first, task.due) + 1);
          const isLate = late(task, today);
          const state = isLate ? "In ritardo" : statusLabels[task.status];
          return (
            <li key={task.id} data-color={task.color}>
              <button
                type="button"
                className="plan-row"
                data-look={
                  isLate ? "late" : task.status === "done" ? "done" : undefined
                }
                data-opens={"task:" + task.id}
                onClick={() => open("task:" + task.id)}
              >
                <strong>{task.title}</strong>
                <span className="plan-when">
                  {state}, {from !== task.due && `dal ${fullDayLabel(from)} `}
                  {from !== task.due ? "al " : ""}
                  {fullDayLabel(task.due)}
                  {task.place && `, ${task.place}`}
                </span>
                <span className="plan-track" aria-hidden="true">
                  <span
                    data-milestone={task.milestone || undefined}
                    style={{
                      left: (start / span) * 100 + "%",
                      width: ((end - start) / span) * 100 + "%",
                    }}
                  />
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
