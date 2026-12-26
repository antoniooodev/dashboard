import { useState } from "react";
import { calendarDateLabel } from "../../model";
import { AreaObject } from "../art";
import { FileMark } from "../form-parts";
import { fileSheet } from "../documenti/files";
import { formatAmount, groupLabels, type ExpenseState } from "../spese/model";
import { expenseScreen, ScreenLink } from "../screen-link";
import { useWorkspace } from "../workspace";

interface Item {
  id: string;
  title: string;
  day?: string;
  downloadPath?: string;
}
type Total = { currency: string; amount: string; status?: string };
export interface ProjectOverview {
  progress: { completed: number; total: number };
  resources: Record<"tasks" | "notes" | "events" | "files", Item[]>;
  expenseTotals: Total[];
  claimTotals: Total[];
}

/** The API returns at most this many items for each kind. */
const pageLimit = 20;
const shown = 4;
function Group({ name, items }: { name: string; items: Item[] }) {
  const { open } = useWorkspace();
  const [all, setAll] = useState(false);
  if (!items.length) return null;
  const kind = name === "Note" ? "note:" : "event:";
  const mark = (item: Item) =>
    name === "File" ? (
      <FileMark name={item.title} />
    ) : item.day ? (
      <span className="day-mark" aria-hidden="true">
        {Number(item.day.slice(8))}
      </span>
    ) : (
      <AreaObject name="documents" />
    );
  return (
    <section>
      <header className="list-head">
        <h2>
          {name}{" "}
          <span>{items.length === pageLimit ? "20 o più" : items.length}</span>
        </h2>
      </header>
      <ul>
        {items.slice(0, all ? undefined : shown).map((item) => {
          const sheet = item.downloadPath
            ? fileSheet(item.downloadPath)
            : kind + item.id;
          return (
            <li key={item.id}>
              {!sheet ? (
                <a href={item.downloadPath} download={item.title}>
                  {mark(item)}
                  <strong>{item.title}</strong>
                  <span>Scarica</span>
                </a>
              ) : (
                <button
                  type="button"
                  data-opens={sheet}
                  onClick={() => open(sheet)}
                >
                  {mark(item)}
                  <strong>{item.title}</strong>
                  {item.day && (
                    <span>
                      {calendarDateLabel({
                        event_day: item.day,
                        last_day: item.day,
                      })}
                    </span>
                  )}
                </button>
              )}
            </li>
          );
        })}
      </ul>
      {items.length > shown && !all && (
        <button type="button" className="button" onClick={() => setAll(true)}>
          Mostra gli altri {items.length - shown}
        </button>
      )}
    </section>
  );
}

/** What the folder holds now, beside the story of how it got there. */
export function Contents({
  project,
  contents: { data, error, retry },
}: {
  project: string;
  contents: { data?: ProjectOverview; error?: number; retry: () => void };
}) {
  const { id, today } = useWorkspace();
  if (!data)
    return (
      <aside className="project-contents" aria-label="Nel faldone">
        {error === undefined ? (
          <p role="status">Carico…</p>
        ) : (
          <p className="problem" role="alert">
            Non riesco a caricare il contenuto.{" "}
            <button type="button" className="link" onClick={retry}>
              Riprova
            </button>
          </p>
        )}
      </aside>
    );
  const { notes, events, files } = data.resources;
  // What comes next matters more than what is over.
  const next = events.filter(({ day }) => day! >= today);
  const past = events.filter(({ day }) => day! < today).toReversed();
  const totals = [...data.expenseTotals, ...data.claimTotals];
  const empty = !notes.length && !events.length && !files.length;
  return (
    <aside className="project-contents" aria-label="Nel faldone">
      {empty && !totals.length && (
        <p className="quiet">
          Qui compaiono note, appuntamenti, file e spese del progetto.
        </p>
      )}
      <Group name="Note" items={notes} />
      <Group name="Appuntamenti" items={[...next, ...past]} />
      <Group name="File" items={files} />
      {totals.length > 0 && (
        <section>
          <header className="list-head">
            <h2>Le tue spese</h2>
          </header>
          <ul>
            {totals.map(({ currency, amount, status }) => (
              <li key={currency + status}>
                <ScreenLink
                  href={expenseScreen(id, {
                    month: "all",
                    project,
                    state: status ?? "draft",
                  })}
                >
                  <strong>
                    {groupLabels[(status ?? "draft") as ExpenseState]}
                  </strong>
                  <span>{formatAmount(amount, currency)}</span>
                </ScreenLink>
              </li>
            ))}
          </ul>
        </section>
      )}
    </aside>
  );
}
