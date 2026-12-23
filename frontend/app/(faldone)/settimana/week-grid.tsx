import { projectScreen, ScreenLink } from "../screen-link";
import { useWorkspace } from "../workspace";
import {
  fullDayLabel,
  shortDayLabel,
  weekdayLabel,
  type WeekEntry,
  type WeekRow,
} from "../week";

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
  const current = days.includes(today);
  const weekend = days.slice(5);

  const entry = (item: WeekEntry, place: string) => (
    <button
      key={item.sheet}
      type="button"
      className="entry"
      data-kind={item.kind}
      data-late={item.late || undefined}
      data-done={item.done || undefined}
      data-opens={item.sheet}
      aria-expanded={sheets.includes(item.sheet)}
      aria-label={[
        (item.time ? item.time + " " : "") + item.title,
        item.late ? "in ritardo" : item.done && "fatta",
        place,
      ]
        .filter(Boolean)
        .join(", ")}
      onClick={() => open(item.sheet)}
    >
      {item.time && <strong>{item.time} </strong>}
      {item.title}
    </button>
  );
  const cell = (row: WeekRow, day: string, named = false) => {
    const name = row.project?.name ?? "Senza progetto";
    const sheet = `new:${row.id}/${day}`;
    const canAdd = row.project
      ? overview.modules.tasks ||
        (overview.modules.calendar && row.project.can_manage)
      : overview.modules.calendar;
    const entries = row.days.get(day) ?? [];
    return (
      <div
        key={day}
        className="week-cell"
        data-today={day === today || undefined}
        data-selected={day === selected || undefined}
      >
        {named && (
          <span className="cell-day" aria-hidden="true">
            {weekdayLabel(day)}
          </span>
        )}
        {entries.map((item) => entry(item, fullDayLabel(day)))}
        {canAdd && (
          <button
            type="button"
            className="add"
            data-opens={sheet}
            aria-label={`Aggiungi in ${name}, ${fullDayLabel(day)}`}
            onClick={() => open(sheet)}
          >
            +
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
          "--late-column": current ? "minmax(0, 0.8fr)" : "",
        } as React.CSSProperties
      }
    >
      <div className="week-days" aria-hidden="true">
        <span />
        {current && <span>In ritardo</span>}
        {days.slice(0, 5).map((day) => (
          <span key={day} data-today={day === today || undefined}>
            {shortDayLabel(day)}
            {day === today && ", oggi"}
          </span>
        ))}
        <span data-today={weekend.includes(today) || undefined}>
          {weekend.map(weekdayLabel).join(", ")}
        </span>
      </div>
      {rows.map((row) => {
        const progress = row.project?.visible_progress ?? row.project;
        const head = (
          <>
            <h2>{row.project?.name ?? "Senza progetto"}</h2>
            <span className="desktop-only">
              {!row.project
                ? "Solo in agenda"
                : progress?.total
                  ? `${progress.completed} attività su ${progress.total} fatte`
                  : "Nessuna attività"}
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
            {current && (
              <div
                className="week-cell"
                data-late-column=""
                data-selected={
                  (selected === today && row.late.length > 0) || undefined
                }
              >
                {row.late.map((item) => entry(item, "da prima di lunedì"))}
              </div>
            )}
            {days.slice(0, 5).map((day) => cell(row, day))}
            <div className="week-weekend">
              {weekend.map((day) => cell(row, day, true))}
            </div>
          </section>
        );
      })}
    </div>
  );
}
