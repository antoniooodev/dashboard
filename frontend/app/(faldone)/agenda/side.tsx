import { useState } from "react";
import { t } from "../../text";
import { AreaObject, ProjectSolid } from "../art";
import { IconButton } from "../form-parts";
import { Face } from "../person";
import { addDays, dayNumber, fullDayLabel, weekdayLabel } from "../week";
import { useWorkspace } from "../workspace";
import { useFeeds } from "./feeds";
import { period } from "./period";

/** A small month that leads to any day and shows where the agenda is. */
function MiniMonth({
  day,
  days,
  go,
}: {
  day: string;
  days: string[];
  go: (day: string) => void;
}) {
  const { today } = useWorkspace();
  const [shown, setShown] = useState({ of: day, at: day });
  // Moving through the agenda moves the small month along.
  const at = shown.of === day ? shown.at : day;
  const month = period("month", at);
  const move = (next: string) => setShown({ of: day, at: next });
  return (
    <section className="mini-month" aria-label={t("Month")}>
      <header>
        <h2>{month.title}</h2>
        <IconButton
          icon="back"
          label={t("Month before")}
          onClick={() => move(month.previous)}
        />
        <IconButton
          icon="forward"
          label={t("Month after")}
          onClick={() => move(month.next)}
        />
      </header>
      <div className="mini-days">
        {month.days.slice(0, 7).map((entry) => (
          <span key={entry} aria-hidden="true">
            {weekdayLabel(entry).slice(0, 1).toUpperCase()}
          </span>
        ))}
        {month.days.map((entry) => (
          <button
            key={entry}
            type="button"
            aria-label={fullDayLabel(entry)}
            aria-current={entry === today ? "date" : undefined}
            data-outside={entry.slice(0, 7) !== at.slice(0, 7) || undefined}
            data-shown={(days.length <= 7 && days.includes(entry)) || undefined}
            data-first={
              entry === days[0] ||
              !days.includes(addDays(entry, -1)) ||
              undefined
            }
            data-last={!days.includes(addDays(entry, 1)) || undefined}
            onClick={() => go(entry)}
          >
            {dayNumber(entry)}
          </button>
        ))}
      </div>
    </section>
  );
}

/** Calendars that can be hidden: one for each project, then the others. */
function Calendars({
  hidden,
  change,
}: {
  hidden: ReadonlySet<string>;
  change: (hidden: string[]) => void;
}) {
  const { id, overview, profile, revision, open } = useWorkspace();
  const { data } = useFeeds(id, revision, overview.modules.calendar);
  const calendars = [
    ...overview.projects.map((project) => ({
      id: project.id,
      name: project.name,
      mark: <ProjectSolid project={project} />,
    })),
    {
      id: "personal",
      name: t("Only yours"),
      mark: <Face person={profile} workspace={id} />,
    },
    {
      id: "workspace",
      name: t("The whole workspace"),
      mark: <ProjectSolid project={{ color: "none", shape: "stack" }} />,
    },
    ...(data?.feeds ?? []).map((feed) => ({
      id: feed.id,
      name: feed.name,
      mark: <AreaObject name="calendar" />,
      failed: feed.failure !== null,
    })),
  ];
  return (
    <section className="calendars" aria-label={t("Calendars shown")}>
      <header>
        <h2>{t("Calendars")}</h2>
        {hidden.size > 0 && (
          <button type="button" className="link" onClick={() => change([])}>
            {t("Show all")}
          </button>
        )}
      </header>
      <ul>
        {calendars.map((calendar) => (
          <li key={calendar.id}>
            <label>
              {calendar.mark}
              <span>
                {calendar.name}
                {"failed" in calendar && calendar.failed === true && (
                  <span className="quiet"> {t("Not updated")}</span>
                )}
              </span>
              <input
                type="checkbox"
                role="switch"
                checked={!hidden.has(calendar.id)}
                onChange={({ target }) =>
                  change(
                    target.checked
                      ? [...hidden].filter((entry) => entry !== calendar.id)
                      : [...hidden, calendar.id],
                  )
                }
              />
            </label>
          </li>
        ))}
      </ul>
      {overview.modules.calendar && data?.feeds.length === 0 && (
        <button
          type="button"
          className="link"
          onClick={() => open("calendars:")}
        >
          {t("Connect Google, Apple or Outlook")}
        </button>
      )}
    </section>
  );
}

export const AgendaSide = ({
  day,
  days,
  go,
  hidden,
  change,
}: React.ComponentProps<typeof MiniMonth> &
  React.ComponentProps<typeof Calendars>) => (
  <>
    <MiniMonth {...{ day, days, go }} />
    <Calendars {...{ hidden, change }} />
  </>
);
