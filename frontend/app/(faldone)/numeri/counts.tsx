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
  return <>Aggiornati il {moment(overview.metrics.snapshotAt)}</>;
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
        name: "Aperte",
        value: countLabel(tasks.open),
        meaning: "Attività tue da finire",
        object: "tasks",
        href: link("attivita"),
      },
      {
        name: "In ritardo",
        value: countLabel(late),
        meaning: "Aperte, con la scadenza passata",
        strong: late > 0,
        href: link("attivita"),
      },
      {
        name: "In scadenza",
        value: countLabel(tasks.dueSoon),
        meaning: `Aperte, dal ${dayMonthLabel(tasks.dueFrom)} al ${dayMonthLabel(tasks.dueThrough)}`,
        href: link("attivita"),
      },
      {
        name: "Completate",
        value: countLabel(tasks.completed),
        meaning: "Attività tue finite, da sempre",
        href: link("attivita", { view: "states" }),
      },
    );
  if (projects !== null)
    own.push({
      name: "Progetti",
      value: countLabel(projects),
      meaning: "Quelli che puoi vedere",
      href: link("progetti"),
    });

  const shared: Count[] = [];
  const people = (state?: string) =>
    link("amministrazione", { section: "people", ...(state && { state }) });
  if (members)
    shared.push(
      {
        name: "Persone attive",
        value: countLabel(members.active),
        meaning: `Su ${countLabel(members.registered)} registrate`,
        href: people("active"),
      },
      {
        name: "Persone sospese",
        value: countLabel(members.suspended),
        meaning: "Non possono entrare",
        href: people("suspended"),
      },
    );
  if (typeof pendingInvitations === "number")
    shared.push({
      name: "Inviti in attesa",
      value: countLabel(pendingInvitations),
      meaning: "Ancora validi, da accettare",
      href: link("amministrazione", {
        section: "invitations",
        state: "pending",
      }),
    });
  if (storage) {
    const used = BigInt(storage.usedBytes);
    const quota = BigInt(storage.quotaBytes);
    shared.push({
      name: "Spazio occupato",
      value: sizeLabel(storage.usedBytes),
      meaning: `Su ${sizeLabel(storage.quotaBytes)} assegnati`,
      href: link("documenti", { place: "space" }),
      warning:
        used >= quota
          ? "Lo spazio è finito"
          : used * 5n >= quota * 4n
            ? "Occupato più dell’80%"
            : undefined,
    });
  }
  return (
    <>
      <CountList name="Per te" counts={own} />
      <CountList name="Nel workspace" counts={shared} />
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
