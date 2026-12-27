import { t } from "../../text";
import { Icon } from "../icons";
import { fullDayLabel, timeLabel } from "../week";
import { useWorkspace } from "../workspace";
import { itemState, type Span } from "./period";

/**
 * One line for an entry over one or more days. What takes whole days is a
 * filled bar. Hours and due dates of one day are plain text beside a mark.
 */
export function Bar({
  span: { item, from, to, lane, before, after },
  sheets,
}: {
  span: Span;
  sheets: string[];
}) {
  const { zone, open } = useWorkspace();
  const plain =
    item.kind === "task" || (item.timed !== null && item.from === item.through);
  const days =
    item.from === item.through
      ? fullDayLabel(item.from)
      : fullDayLabel(item.from) + " – " + fullDayLabel(item.through);
  return (
    <button
      type="button"
      className="bar-entry"
      data-plain={plain || undefined}
      data-color={item.color}
      data-kind={item.kind}
      data-done={item.done || undefined}
      data-late={item.late || undefined}
      data-before={before || undefined}
      data-after={after || undefined}
      data-opens={item.sheet}
      aria-expanded={sheets.includes(item.sheet)}
      title={item.title}
      style={{ gridColumn: `${from + 1} / ${to + 2}`, gridRow: lane + 1 }}
      onClick={() => open(item.sheet)}
    >
      {plain && (
        <i aria-hidden="true">{item.done && <Icon name="check" size={12} />}</i>
      )}
      <strong>{item.title}</strong>{" "}
      {item.timed && plain && (
        <span>{timeLabel(item.timed.starts_at, zone)}</span>
      )}
      <span className="visually-hidden">
        {[itemState(item), item.place, days].filter(Boolean).join(", ")}
      </span>
    </button>
  );
}

/** Opens what a full day has no room for. */
export const MoreEntries = ({
  day,
  count,
  column,
  row,
  show,
}: {
  day: string;
  count: number;
  column: number;
  row: number;
  show: () => void;
}) => (
  <button
    type="button"
    className="bar-more"
    aria-label={t("{count} more entries, {day}", {
      count,
      day: fullDayLabel(day),
    })}
    style={{ gridColumn: column + 1, gridRow: row }}
    onClick={show}
  >
    {t("{count} more", { count })}
  </button>
);
