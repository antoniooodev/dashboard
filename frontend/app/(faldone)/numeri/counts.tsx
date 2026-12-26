import { t } from "../../text";
import { AreaObject, type Area } from "../art";
import { ScreenLink } from "../screen-link";
import { countLabel, sizeLabel, useMoment } from "../piattaforma/parts";
import { dayMonthLabel, isLate } from "../week";
import { useWorkspace } from "../workspace";

interface Count {
  name: string;
  value: string;
  /** What the number counts. */
  meaning: string;
  href: string;
  warning?: string;
  /** The first count is larger, with the object of its area. */
  object?: Area;
  /** On ink, because it asks for attention. */
  strong?: boolean;
}

/** When the numbers were read. */
export function Updated() {
  const { overview } = useWorkspace();
  const moment = useMoment();
  return (
    <>
      {t("Updated {moment}", { moment: moment(overview.metrics.snapshotAt) })}
    </>
  );
}

/** The state of the workspace now. The server sends only what a role allows. */
export function Counts() {
  const { id, overview, today } = useWorkspace();
  const { projects, tasks, storage, members, pendingInvitations } =
    overview.metrics;
  const link = (path: string, parameters: Record<string, string> = {}) =>
    `/${path}?${new URLSearchParams({ w: id, ...parameters })}`;
  const late = overview.tasks.filter((task) => isLate(task, today)).length;

  const own: Count[] = [];
  if (tasks)
    own.push(
      {
        name: t("Open::tasks"),
        value: countLabel(tasks.open),
        meaning: t("Your tasks to finish"),
        object: "tasks",
        href: link("attivita"),
      },
      {
        name: t("Overdue"),
        value: countLabel(late),
        meaning: t("Open, past their due date"),
        strong: late > 0,
        href: link("attivita"),
      },
      {
        name: t("Due"),
        value: countLabel(tasks.dueSoon),
        meaning: t("Open, from {from} to {to}", {
          from: dayMonthLabel(tasks.dueFrom),
          to: dayMonthLabel(tasks.dueThrough),
        }),
        href: link("attivita"),
      },
      {
        name: t("Completed::tasks"),
        value: countLabel(tasks.completed),
        meaning: t("Your finished tasks, all time"),
        href: link("attivita", { view: "states" }),
      },
    );
  if (projects !== null)
    own.push({
      name: t("Projects"),
      value: countLabel(projects),
      meaning: t("The ones you can see"),
      href: link("progetti"),
    });

  const shared: Count[] = [];
  const people = (state?: string) =>
    link("amministrazione", { section: "people", ...(state && { state }) });
  if (members)
    shared.push(
      {
        name: t("Active people"),
        value: countLabel(members.active),
        meaning: t("Of {total} registered", {
          total: countLabel(members.registered),
        }),
        href: people("active"),
      },
      {
        name: t("Suspended people"),
        value: countLabel(members.suspended),
        meaning: t("They can’t enter"),
        href: people("suspended"),
      },
    );
  if (typeof pendingInvitations === "number")
    shared.push({
      name: t("Pending invitations"),
      value: countLabel(pendingInvitations),
      meaning: t("Still valid, to be accepted"),
      href: link("amministrazione", {
        section: "invitations",
        state: "pending",
      }),
    });
  if (storage) {
    const used = BigInt(storage.usedBytes);
    const quota = BigInt(storage.quotaBytes);
    shared.push({
      name: t("Space used"),
      value: sizeLabel(storage.usedBytes),
      meaning: t("Of {size} assigned", { size: sizeLabel(storage.quotaBytes) }),
      href: link("documenti", { place: "space" }),
      warning:
        used >= quota
          ? t("There is no space left")
          : used * 5n >= quota * 4n
            ? t("More than 80% used")
            : undefined,
    });
  }
  return (
    <>
      <CountList name={t("For you")} counts={own} />
      <CountList name={t("In the workspace")} counts={shared} />
    </>
  );
}

function CountList({ name, counts }: { name: string; counts: Count[] }) {
  if (!counts.length) return null;
  return (
    <section aria-label={name}>
      <h2>{name}</h2>
      <ul className="counts">
        {counts.map(
          ({ name, value, meaning, href, warning, object, strong }) => (
            <li
              key={name}
              data-large={object && ""}
              data-strong={strong || warning ? "" : undefined}
            >
              <ScreenLink href={href}>
                <strong>{value}</strong>
                <span>{name}</span>
                <small>{warning ? `${meaning}. ${warning}.` : meaning}</small>
                {object && <AreaObject name={object} />}
              </ScreenLink>
            </li>
          ),
        )}
      </ul>
    </section>
  );
}
