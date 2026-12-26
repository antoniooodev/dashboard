import { msg, t } from "../../text";
const frequencies = {
  daily: [msg("Every day"), msg("days")],
  weekly: [msg("Every week"), msg("weeks")],
  monthly: [msg("Every month"), msg("months")],
  yearly: [msg("Every year"), msg("years")],
} as const;
type Frequency = keyof typeof frequencies;
export interface Repeat {
  frequency: Frequency | "";
  interval: number;
  count: number;
}
export const noRepeat: Repeat = { frequency: "", interval: 1, count: 4 };
export const validRepeat = ({ frequency, interval, count }: Repeat) =>
  !frequency || (interval >= 1 && interval <= 30 && count >= 2 && count <= 100);
/** The rule that the service expects, or nothing. */
export const repeatRule = (repeat: Repeat) =>
  repeat.frequency ? repeat : undefined;

export function RepeatFields({
  value,
  change,
}: {
  value: Repeat;
  change: (value: Repeat) => void;
}) {
  const { frequency, interval, count } = value;
  return (
    <>
      <label className="field">
        {t("Repeats")}
        <select
          className="input"
          value={frequency}
          onChange={({ target }) =>
            change({ ...value, frequency: target.value as Frequency | "" })
          }
        >
          <option value="">{t("Never")}</option>
          {Object.entries(frequencies).map(([key, [label]]) => (
            <option key={key} value={key}>
              {t(label)}
            </option>
          ))}
        </select>
      </label>
      {frequency && (
        <div className="actions">
          <label className="field">
            {t("Every how many {unit}", { unit: t(frequencies[frequency][1]) })}
            <input
              className="input"
              type="number"
              min={1}
              max={30}
              required
              value={interval || ""}
              onChange={({ target }) =>
                change({ ...value, interval: Number(target.value) })
              }
            />
          </label>
          <label className="field">
            {t("How many times in all")}
            <input
              className="input"
              type="number"
              min={2}
              max={100}
              required
              value={count || ""}
              onChange={({ target }) =>
                change({ ...value, count: Number(target.value) })
              }
            />
          </label>
        </div>
      )}
    </>
  );
}
