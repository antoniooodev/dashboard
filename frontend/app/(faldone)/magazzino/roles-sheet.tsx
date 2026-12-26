import { request } from "../../model";
import { Face } from "../person";
import { FreshSignIn, Problem, Sheet, SheetStatus } from "../sheet";
import { dayMonthLabel } from "../week";
import { localEventDay } from "../../model";
import { useAction, useWorkspace } from "../workspace";
import { useStock, useWarehousePath, type Level } from "./model";

const levels: Record<Level, string> = {
  read: "Guarda",
  move: "Muove la merce",
  manage: "Gestisce tutto",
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
    <Sheet title="Chi può fare che cosa" kind="Magazzino" object="key">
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
                    {person.own && ", tu"}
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
                  aria-label={"Permesso di " + person.name}
                  value={person.level}
                  disabled={busy}
                  onChange={({ target }) =>
                    void change(person, target.value as Level)
                  }
                >
                  {(Object.keys(levels) as Level[]).map((level) => (
                    <option key={level} value={level}>
                      {levels[level]}
                    </option>
                  ))}
                </select>
              </li>
            ))}
          </ul>
          <Problem>{problem}</Problem>
          {fresh && <FreshSignIn confirmed={clear} />}
          <dl className="facts role-notes">
            <dt>Guarda</dt>
            <dd>Cerca e vede quantità e posti. I costi no.</dd>
            <dt>Muove</dt>
            <dd>
              Registra entrate, uscite, prestiti e conte. Vede i costi e i nomi
              dei colleghi.
            </dd>
            <dt>Gestisce</dt>
            <dd>
              In più cambia articoli e posti, crea gli ordini, corregge e decide
              sulle conte.
            </dd>
          </dl>
        </div>
      )}
    </Sheet>
  );
}
