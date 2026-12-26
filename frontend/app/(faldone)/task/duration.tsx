import { t } from "../../text";
/** Minutes as people say them: "2 h 30 min". */
export function durationLabel(minutes: number) {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return [hours && hours + " h", (rest || !hours) && rest + " min"]
    .filter(Boolean)
    .join(" ");
}

/** Hours and minutes side by side. Null means that nothing was typed. */
export function DurationField({
  legend,
  value,
  change,
  required = false,
}: {
  legend: string;
  value: number | null;
  change: (minutes: number | null) => void;
  required?: boolean;
}) {
  const hours = value === null ? "" : Math.floor(value / 60) || "";
  const minutes = value === null ? "" : value % 60 || "";
  const set = (nextHours: number, nextMinutes: number) =>
    change(nextHours * 60 + nextMinutes || null);
  return (
    <fieldset className="plain">
      <legend>{legend}</legend>
      <div className="when-fields" data-whole>
        <label className="field">
          {t("Hours")}
          <input
            className="input"
            type="number"
            min={0}
            max={9999}
            step={1}
            required={required && !minutes}
            value={hours}
            onChange={({ target }) =>
              set(Math.trunc(Number(target.value)), Number(minutes))
            }
          />
        </label>
        <label className="field">
          {t("Minutes::time")}
          <input
            className="input"
            type="number"
            min={0}
            max={59}
            step={1}
            value={minutes}
            onChange={({ target }) =>
              set(Number(hours), Math.min(59, Math.trunc(Number(target.value))))
            }
          />
        </label>
      </div>
    </fieldset>
  );
}
