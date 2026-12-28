import type { Project } from "../../model";
import { language, t } from "../../text";
import { ProjectSolid } from "../art";
import { projectScreen, ScreenLink } from "../screen-link";
import { dayMonthLabel } from "../week";
import { useWorkspace } from "../workspace";
import { daysBetween, shareOf } from "./portfolio";

const month = (day: string, change: number) => {
  const date = new Date(day.slice(0, 7) + "-01T00:00:00Z");
  date.setUTCMonth(date.getUTCMonth() + change);
  return date.toISOString().slice(0, 10);
};
const furthest = 12;

/** Every running project on the same months, from its start to its end. */
export function Timeline({ projects }: { projects: Project[] }) {
  const { id, today } = useWorkspace();
  const dated = projects
    .filter(({ starts_on, ends_on }) => starts_on || ends_on)
    .sort((first, second) =>
      (first.ends_on ?? "9999").localeCompare(second.ends_on ?? "9999"),
    );
  const undated = projects.filter((project) => !dated.includes(project));
  const days = dated.flatMap(({ starts_on, ends_on }) =>
    [starts_on, ends_on].filter((day) => day !== null),
  );
  const [earliest, latest] = [today, ...days]
    .sort()
    .filter((_, index, all) => index === 0 || index === all.length - 1);
  const first = [month(earliest, 0), month(today, -3)].sort()[1];
  const end = [month(latest ?? today, 1), month(today, furthest)].sort()[0];
  const months = Array.from({ length: furthest + 4 }, (_, index) =>
    month(first, index),
  ).filter((start) => start < [end, month(today, 3)].sort()[1]);
  const last = month(months.at(-1)!, 1);
  const span = daysBetween(first, last);
  const place = (day: string) =>
    (Math.min(span, Math.max(0, daysBetween(first, day))) / span) * 100;
  const name = new Intl.DateTimeFormat(language(), {
    month: months.length > 4 ? "short" : "long",
    timeZone: "UTC",
  });
  return (
    <div className="years">
      {dated.length > 0 && (
        <div className="years-dated">
          <div className="years-months" aria-hidden="true">
            {months.map((start) => (
              <span key={start} style={{ left: place(start) + "%" }}>
                {name.format(new Date(start))}
              </span>
            ))}
          </div>
          <ul>
            {dated.map((project) => {
              const from = project.starts_on ?? today;
              const to = project.ends_on ?? last;
              const share = Math.round(shareOf(project) * 100);
              return (
                <li key={project.id} data-color={project.color}>
                  <ScreenLink
                    className="years-row"
                    href={projectScreen(id, project.id)}
                  >
                    <span className="years-name">
                      <ProjectSolid project={project} />
                      <span>
                        <strong>{project.name}</strong>
                        <span>
                          {project.starts_on && project.ends_on
                            ? `${dayMonthLabel(from)} – ${dayMonthLabel(to)}`
                            : project.ends_on
                              ? t("until {day}", { day: dayMonthLabel(to) })
                              : t("from {day} on", {
                                  day: dayMonthLabel(from),
                                })}
                        </span>
                      </span>
                    </span>
                    <span className="years-track">
                      <span
                        className="years-bar"
                        data-open={!project.ends_on || undefined}
                        style={{
                          left: place(from) + "%",
                          width: Math.max(2, place(to) - place(from)) + "%",
                        }}
                      >
                        <span style={{ width: share + "%" }} />
                        <em>{t("{share}%", { share })}</em>
                      </span>
                    </span>
                  </ScreenLink>
                </li>
              );
            })}
          </ul>
          <div className="years-now" aria-hidden="true">
            <span style={{ left: place(today) + "%" }}>
              <em>{t("Today")}</em>
            </span>
          </div>
        </div>
      )}
      {undated.length > 0 && (
        <section className="years-undated">
          <h2>{t("Without dates")}</h2>
          <p className="quiet">
            {t("Give them a start or an end with “Edit”, inside the project.")}
          </p>
          <ul>
            {undated.map((project) => (
              <li key={project.id} data-color={project.color}>
                <ScreenLink href={projectScreen(id, project.id)}>
                  <ProjectSolid project={project} />
                  {project.name}
                </ScreenLink>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
