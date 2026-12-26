import { request } from "../../model";
import { type Message, msg, t } from "../../text";
import { Face } from "../person";
import { FreshSignIn, Problem, Sheet, SheetStatus } from "../sheet";
import { dayMonthLabel } from "../week";
import { localEventDay } from "../../model";
import { useAction, useWorkspace } from "../workspace";
import { useStock, useWarehousePath, type Level } from "./model";

const levels: Record<Level, Message> = {
  read: msg("Views::role"),
  move: msg("Moves the goods"),
  manage: msg("Manages everything"),
};
interface Person {
  id: string;
  name: string;
  level: Level;
  revision: number;
  changed_by: string | null;
  changed_at: string | null;
  own: boolean;
}

/** Who may do what. A change counts from the next request. */
export function RolesSheet() {
  const { id: workspace, refresh, zone } = useWorkspace();
  const path = useWarehousePath() + "/roles";
  const { data, error, retry } = useStock<{ people: Person[] }>("/roles");
  const { run, busy, problem, fresh, clear } = useAction(refresh);
  const change = ({ id, revision }: Person, level: Level) =>
    run(() =>
      request(`${path}/${id}`, {
        method: "PUT",
        body: JSON.stringify({ level, revision }),
      }),
    );
  return (
    <Sheet title={t("Who can do what")} kind={t("Warehouse")} object="key">
      {!data ? (
        <SheetStatus error={error} retry={retry} />
      ) : (
        <div>
          <ul className="settings-list">
            {data.people.map((person) => (
              <li key={person.id}>
                <Face person={{ name: person.name }} workspace={workspace} />
                <div>
                  <strong>
                    {person.name}
                    {person.own && ", " + t("you")}
                  </strong>
                  {person.changed_at && (
                    <span>
                      {person.changed_by ? person.changed_by + ", " : ""}
                      {dayMonthLabel(localEventDay(person.changed_at, zone))}
                    </span>
                  )}
                </div>
                <select
                  className="filter"
                  aria-label={t("Permission of {name}", { name: person.name })}
                  value={person.level}
                  disabled={busy}
                  onChange={({ target }) =>
                    void change(person, target.value as Level)
                  }
                >
                  {(Object.keys(levels) as Level[]).map((level) => (
                    <option key={level} value={level}>
                      {t(levels[level])}
                    </option>
                  ))}
                </select>
              </li>
            ))}
          </ul>
          <Problem>{problem}</Problem>
          {fresh && <FreshSignIn confirmed={clear} />}
          <dl className="facts role-notes">
            <dt>{t("Views::role")}</dt>
            <dd>
              {t("Searches and sees quantities and locations. Not the costs.")}
            </dd>
            <dt>{t("Moves::role")}</dt>
            <dd>
              {t(
                "Records goods in, goods out, loans and counts. Sees the costs and the names of colleagues.",
              )}
            </dd>
            <dt>{t("Manages")}</dt>
            <dd>
              {t(
                "Also changes items and locations, creates orders, corrects and decides on counts.",
              )}
            </dd>
          </dl>
        </div>
      )}
    </Sheet>
  );
}
