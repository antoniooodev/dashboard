import { t } from "../../text";
import { ProjectSolid, Solid } from "../art";
import { Icon } from "../icons";
import { projectScreen, ScreenLink } from "../screen-link";
import { useWorkspace } from "../workspace";
import {
  dayNumber,
  fullDayLabel,
  shortDayLabel,
  sinceLabel,
  weekdayLabel,
  type WeekEntry,
  type WeekRow,
} from "../week";

/** Past days keep only marks, today is the widest, and the weekend shares one column. */
function weekColumns(days: string[], today: string) {
  const current = days.includes(today);
  const weekend = days.slice(5);
  const joined = !weekend.includes(today);
  const columns = (joined ? days.slice(0, 5) : days).map((day) => ({
    days: [day],
    past: current && day < today,
    today: day === today,
  }));
  if (joined) columns.push({ days: weekend, past: false, today: false });
  return columns;
}

export function WeekGrid({
  rows,
  days,
  selected,
  sheets,
}: {
  rows: WeekRow[];
  days: string[];
  /** Day shown on phones, where the grid lists one day at a time. */
  selected: string;
  sheets: string[];
}) {
  const { id, overview, today, open } = useWorkspace();
  const columns = weekColumns(days, today);

  const entry = (item: WeekEntry, day: string, mark: boolean) => {
    const since = item.late && item.due && sinceLabel(item.due, today);
    const detail = since
      ? t("overdue since {since}", { since })
      : item.time && item.time + (item.until ? "–" + item.until : "");
    return (
      <button
        key={item.sheet}
        type="button"
        className={"entry" + (mark ? " mark" : "")}
        data-kind={item.kind}
        data-late={item.late || undefined}
        data-done={item.done || undefined}
        data-opens={item.sheet}
        aria-expanded={sheets.includes(item.sheet)}
        aria-label={[
          item.title,
          detail || (item.done && t("done")),
          !since && fullDayLabel(day),
        ]
          .filter(Boolean)
          .join(", ")}
        title={mark ? item.title : undefined}
        onClick={() => open(item.sheet)}
      >
        {(mark || item.done) && (
          <Icon name={item.kind === "event" ? "clock" : "check"} size={15} />
        )}
        <span>
          {item.title}
          {detail && <small> {detail}</small>}
        </span>
      </button>
    );
  };
  const cell = (row: WeekRow, day: string, past: boolean) => {
    const name = row.project?.name ?? t("No project");
    const sheet = `new:${row.id}/${day}`;
    const canAdd = row.project
      ? overview.modules.tasks ||
        (overview.modules.calendar && row.project.can_manage)
      : overview.modules.calendar;
    const entries = [
      ...(day === today ? row.late : []),
      ...(row.days.get(day) ?? []),
    ];
    return (
      <div
        key={day}
        className="week-cell"
        data-past={past || undefined}
        data-today={day === today || undefined}
        data-selected={day === selected || undefined}
      >
        <span className="cell-day" aria-hidden="true">
          {weekdayLabel(day)}
        </span>
        {entries.map((item) => entry(item, day, past))}
        {canAdd && (
          <button
            type="button"
            className="add"
            data-opens={sheet}
            aria-label={t("Add to {name}, {day}", {
              name,
              day: fullDayLabel(day),
            })}
            onClick={() => open(sheet)}
          >
            <Icon name="plus" size={16} />
          </button>
        )}
      </div>
    );
  };

  return (
    <div
      className="week-grid"
      style={
        {
          "--narrow": columns.filter(({ past }) => past).length,
          "--wide": columns.filter(({ past }) => !past).length,
          "--columns":
            "var(--names) " +
            columns
              .map((column) =>
                column.past
                  ? "var(--past)"
                  : `minmax(var(--day), ${column.today ? 1.25 : 1}fr)`,
              )
              .join(" "),
        } as React.CSSProperties
      }
    >
      <div className="week-days" aria-hidden="true">
        <span />
        {columns.map((column) => (
          <span
            key={column.days[0]}
            data-past={column.past || undefined}
            data-today={column.today || undefined}
          >
            {column.past ? (
              <>
                {weekdayLabel(column.days[0])}
                <br />
                {dayNumber(column.days[0])}
              </>
            ) : column.today ? (
              <b>{t("Today, {day}", { day: shortDayLabel(column.days[0]) })}</b>
            ) : (
              column.days.map(shortDayLabel).join(", ")
            )}
          </span>
        ))}
      </div>
      {rows.map((row) => {
        const progress = row.project?.visible_progress ?? row.project;
        const head = (
          <>
            {row.project ? (
              <ProjectSolid project={row.project} />
            ) : (
              <Solid shape="hourglass" />
            )}
            <span>
              <h2>{row.project?.name ?? t("No project")}</h2>
              <span className="quiet">
                {!row.project
                  ? t("Only in the calendar")
                  : progress?.total
                    ? t("{completed} of {total} done", {
                        completed: progress.completed,
                        total: progress.total,
                      })
                    : t("No tasks")}
              </span>
            </span>
          </>
        );
        return (
          <section
            key={row.id}
            className="week-row"
            data-color={row.project?.color ?? "none"}
          >
            {row.project ? (
              <ScreenLink
                className="week-project"
                href={projectScreen(id, row.id)}
              >
                {head}
              </ScreenLink>
            ) : (
              <div className="week-project">{head}</div>
            )}
            {columns.map((column) =>
              column.days.length > 1 ? (
                <div key="weekend" className="week-weekend">
                  {column.days.map((day) => cell(row, day, false))}
                </div>
              ) : (
                cell(row, column.days[0], column.past)
              ),
            )}
          </section>
        );
      })}
    </div>
  );
}
