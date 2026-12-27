import { useMemo, useState } from "react";
import { type CalendarEvent, statusLabels, type Overview } from "../../model";
import { dateFormat, locale, msg, t } from "../../text";
import { ProjectSolid } from "../art";
import type { WarehouseOverview } from "../magazzino/model";
import { countLabel, sizeLabel } from "../piattaforma/parts";
import type { Board } from "../settimana/forest";
import { boardEvents } from "../settimana/window";
import { formatAmount } from "../spese/model";
import {
  addDays,
  dayNumber,
  fullDayLabel,
  instant,
  sentence,
  weekdayLabel,
} from "../week";
import { useKept, useWorkspace } from "../workspace";
import { hoursLabel } from "./activity";
import {
  busyMinutes,
  byState,
  type Card,
  dueLoad,
  projectProgress,
} from "./figures";
import { Columns, Gauge, Meter, Parts } from "./marks";

export const cardNames = {
  states: msg("Work to do"),
  load: msg("What is due"),
  progress: msg("Projects"),
  rhythm: msg("How the work is going"),
  spending: msg("Your spending"),
  time: msg("Time in the calendar"),
  space: msg("Space used"),
  stock: msg("Warehouse"),
  people: msg("People"),
};

/** Cards that this workspace and the role of the reader can fill. */
export function availableCards({
  modules,
  metrics,
}: Pick<Overview, "modules" | "metrics">): Card[] {
  const open: Record<Card, unknown> = {
    states: modules.tasks,
    load: modules.tasks,
    progress: modules.tasks && modules.projects,
    rhythm: modules.tasks && modules.projects,
    spending: modules.finance,
    time: modules.calendar,
    space: metrics.storage,
    stock: modules.warehouse,
    people: metrics.members,
  };
  return (Object.keys(open) as Card[]).filter((card) => open[card]);
}

/** The tasks that a card counts: all the visible ones, or only the own ones. */
function useCounted(everyone: boolean) {
  const { id, overview, revision } = useWorkspace();
  const board = useKept<Board>(
    everyone ? `workspaces/${id}/board` : null,
    revision,
  );
  return everyone ? board.data?.tasks : overview.tasks;
}
const Waiting = () => (
  <p role="status" className="loading">
    {t("Loading…")}
  </p>
);

export function StatesCard({ everyone }: { everyone: boolean }) {
  const { today } = useWorkspace();
  const tasks = useCounted(everyone);
  if (!tasks) return <Waiting />;
  const states = byState(tasks);
  const open = states.reduce((sum, { count }) => sum + count, 0);
  const done = tasks.filter(({ status }) => status === "done").length;
  const { late } = dueLoad(tasks, today);
  return (
    <>
      <p className="hero-figure">
        <strong>{countLabel(open)}</strong>
        <span>
          {t("{done} completed so far", { done: countLabel(done) })}
          {late > 0 && (
            <b className="late-mark">
              {t("{count} overdue", { count: countLabel(late) })}
            </b>
          )}
        </span>
      </p>
      <Parts
        name={t("Open tasks by state")}
        items={states.map(({ status, count }) => ({
          key: status,
          label: t(statusLabels[status]),
          value: count,
        }))}
      />
    </>
  );
}

export function LoadCard({ everyone }: { everyone: boolean }) {
  const { today } = useWorkspace();
  const tasks = useCounted(everyone);
  if (!tasks) return <Waiting />;
  const { days, late } = dueLoad(tasks, today);
  const total = days.reduce((sum, { count }) => sum + count, 0);
  const says = (day: string, count: number) =>
    `${sentence(fullDayLabel(day))}: ` +
    (count === 1 ? t("1 task due") : t("{count} tasks due", { count }));
  return (
    <Columns
      name={t("Tasks due in the next two weeks. Use the arrows to read them.")}
      rest={
        (total === 1
          ? t("1 in the next two weeks")
          : t("{count} in the next two weeks", { count: total })) +
        (late ? ", " + t("{count} overdue", { count: late }) : "")
      }
      items={days.map(({ day, count }) => ({
        key: day,
        label: weekdayLabel(day).slice(0, 1).toUpperCase() + dayNumber(day),
        says: says(day, count),
        value: count,
        strong: day === today,
      }))}
    />
  );
}

const projectsShown = 6;
export function ProgressCard({ everyone }: { everyone: boolean }) {
  const { projects, today, open } = useWorkspace();
  const tasks = useCounted(everyone);
  if (!tasks) return <Waiting />;
  const rows = projectProgress(tasks, today).filter(({ project }) =>
    projects.has(project),
  );
  if (!rows.length) return <p>{t("No project has tasks yet.")}</p>;
  return (
    <ul className="progress-rows">
      {rows
        .slice(0, projectsShown)
        .map(({ project: id, total, done, late }) => {
          const project = projects.get(id)!;
          return (
            <li key={id} data-color={project.color}>
              <button
                type="button"
                data-opens={"project:" + id}
                onClick={() => open("project:" + id)}
              >
                <ProjectSolid project={project} />
                <span>
                  <strong>{project.name}</strong>
                  <Meter share={done / total} />
                </span>
                <b>
                  {Math.round((done / total) * 100)}%
                  <small>
                    {t("{done} of {total}", { done, total })}
                    {late > 0 && ", " + t("{count} overdue", { count: late })}
                  </small>
                </b>
              </button>
            </li>
          );
        })}
    </ul>
  );
}

interface Spending {
  month: string;
  months: { month: string; currency: string; amount: string; count: number }[];
  categories: { category: string; currency: string; amount: string }[];
}
const monthName = (month: string, size: "short" | "long") =>
  dateFormat({ month: size, timeZone: "UTC" }).format(
    new Date(month + "-01T00:00:00Z"),
  );
const lastMonths = (month: string, count: number) =>
  Array.from({ length: count }, (_, index) => {
    const date = new Date(month + "-01T00:00:00Z");
    date.setUTCMonth(date.getUTCMonth() - (count - 1 - index));
    return date.toISOString().slice(0, 7);
  });

export function SpendingCard() {
  const { id, revision } = useWorkspace();
  const { data } = useKept<Spending>(
    `workspaces/${id}/finance/expenses/summary`,
    revision,
  );
  const [chosen, setChosen] = useState("");
  if (!data) return <Waiting />;
  const currencies = [...new Set(data.months.map(({ currency }) => currency))];
  if (!currencies.length)
    return <p>{t("No expenses in the last six months.")}</p>;
  // The currency used more often comes first.
  const often = (currency: string) =>
    data.months
      .filter((entry) => entry.currency === currency)
      .reduce((sum, { count }) => sum + count, 0);
  const currency = currencies.includes(chosen)
    ? chosen
    : currencies.toSorted((a, b) => often(b) - often(a))[0];
  const amount = (month: string) =>
    data.months.find(
      (entry) => entry.month === month && entry.currency === currency,
    )?.amount ?? "0";
  const months = lastMonths(data.month, 6);
  const categories = data.categories.filter(
    (entry) => entry.currency === currency,
  );
  const most = Number(categories[0]?.amount ?? 1);
  const shown = categories.slice(0, 4);
  const compact = (value: number) =>
    new Intl.NumberFormat(locale(), {
      notation: "compact",
      maximumFractionDigits: 1,
    }).format(value);
  return (
    <>
      <p className="hero-figure">
        <strong>{formatAmount(amount(data.month), currency)}</strong>
        <span>
          {t("in {month}", { month: monthName(data.month, "long") })}
          {currencies.length > 1 && (
            <select
              className="filter"
              aria-label={t("Currency")}
              value={currency}
              onChange={({ target }) => setChosen(target.value)}
            >
              {currencies.map((name) => (
                <option key={name}>{name}</option>
              ))}
            </select>
          )}
        </span>
      </p>
      <Columns
        name={t("Spending of the last six months. Use the arrows to read it.")}
        rest={t("{amount} the month before", {
          amount: formatAmount(amount(months[4]), currency),
        })}
        scale={compact}
        items={months.map((month) => ({
          key: month,
          label: monthName(month, "short"),
          says: `${sentence(monthName(month, "long"))}: ${formatAmount(amount(month), currency)}`,
          value: Number(amount(month)),
          strong: month === data.month,
        }))}
      />
      <ul className="share-rows">
        {shown.map((entry) => (
          <li key={entry.category}>
            <span>{entry.category}</span>
            <b>{formatAmount(entry.amount, currency)}</b>
            <Meter share={Number(entry.amount) / most} />
          </li>
        ))}
      </ul>
    </>
  );
}

export function TimeCard() {
  const { id, today, zone, revision } = useWorkspace();
  const { data } = useKept<CalendarEvent[]>(boardEvents(id, today), revision);
  const days = useMemo(
    () => Array.from({ length: 7 }, (_, index) => addDays(today, index)),
    [today],
  );
  if (!data) return <Waiting />;
  const busy = busyMinutes(
    data.filter((event) => !event.cancelled && event.response !== "declined"),
    days,
    (day) => Date.parse(instant(day, "00:00", zone) ?? day),
  );
  const total = busy.reduce((sum, { minutes }) => sum + minutes, 0);
  const hours = (minutes: number) => hoursLabel(String(minutes), locale());
  return (
    <>
      <p className="hero-figure" data-small>
        <strong>{hours(total)}</strong>
        <span>{t("in the next seven days")}</span>
      </p>
      <Columns
        name={t("Hours taken each day. Use the arrows to read them.")}
        rest=""
        top={Math.max(8, ...busy.map(({ minutes }) => Math.ceil(minutes / 60)))}
        scale={(value) => `${value} h`}
        items={busy.map(({ day, minutes }) => ({
          key: day,
          label: weekdayLabel(day),
          says: `${sentence(fullDayLabel(day))}: ${hours(minutes)}`,
          value: minutes / 60,
          strong: day === today,
        }))}
      />
    </>
  );
}

export function SpaceCard() {
  const { overview } = useWorkspace();
  const { usedBytes, quotaBytes } = overview.metrics.storage!;
  const share = Number(quotaBytes) ? Number(usedBytes) / Number(quotaBytes) : 1;
  return (
    <>
      <Gauge share={Math.min(1, share)}>
        <strong>
          {new Intl.NumberFormat(locale(), {
            style: "percent",
            maximumFractionDigits: share < 0.1 ? 1 : 0,
          }).format(share)}
        </strong>
        <small>
          {t("{used} of {size}", {
            used: sizeLabel(usedBytes),
            size: sizeLabel(quotaBytes),
          })}
        </small>
      </Gauge>
      {share >= 0.8 && (
        <p className="late-mark">
          {share >= 1 ? t("There is no space left") : t("More than 80% used")}
        </p>
      )}
    </>
  );
}

export function StockCard() {
  const { id, revision } = useWorkspace();
  const { data } = useKept<WarehouseOverview>(
    `workspaces/${id}/warehouse`,
    revision,
  );
  if (!data) return <Waiting />;
  const wanted = data.reorder?.articles ?? 0;
  return (
    <>
      <p className="hero-figure" data-small>
        <strong>{countLabel(wanted)}</strong>
        <span>
          {t("to reorder, of {count} items", { count: data.articles })}
        </span>
      </p>
      <div className="place-share">
        <Meter share={data.places ? data.occupied / data.places : 0} />
        <small>
          {t("{used} of {count} places in use", {
            used: data.occupied,
            count: data.places,
          })}
        </small>
      </div>
    </>
  );
}

export function PeopleCard() {
  const { overview } = useWorkspace();
  const { members, pendingInvitations } = overview.metrics;
  return (
    <>
      <p className="hero-figure" data-small>
        <strong>{countLabel(members!.active)}</strong>
        <span>
          {t("active, of {total} registered", {
            total: countLabel(members!.registered),
          })}
        </span>
      </p>
      <dl className="small-facts">
        <div>
          <dt>{t("Suspended people")}</dt>
          <dd>{countLabel(members!.suspended)}</dd>
        </div>
        {typeof pendingInvitations === "number" && (
          <div>
            <dt>{t("Pending invitations")}</dt>
            <dd>{countLabel(pendingInvitations)}</dd>
          </div>
        )}
      </dl>
    </>
  );
}
