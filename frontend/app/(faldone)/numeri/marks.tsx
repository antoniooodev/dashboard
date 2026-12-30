import { useState } from "react";
import { scaleTop } from "./activity";

interface Column {
  key: string;
  /** Under the column. */
  label: string;
  /** What the reading line says about the column. */
  says: string;
  value: number;
  /** The one column that the chart is about. */
  strong?: boolean;
}

/** One column for each period. The line above reads the one pointed at. */
export function Columns({
  items,
  name,
  rest,
  top = scaleTop(Math.max(1, ...items.map(({ value }) => value))),
  scale = String,
}: {
  items: Column[];
  name: string;
  /** The line while nothing is pointed at. */
  rest: string;
  top?: number;
  scale?: (value: number) => string;
}) {
  const [chosen, setChosen] = useState<number>();
  const current = chosen === undefined ? undefined : items[chosen];
  return (
    <figure className="columns" data-many={items.length > 7 || undefined}>
      <figcaption role="status">{current?.says ?? rest}</figcaption>
      <div
        role="group"
        aria-label={name}
        tabIndex={0}
        onKeyDown={(event) => {
          const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
          if (!step) return;
          event.preventDefault();
          const next = chosen === undefined ? 0 : chosen + step;
          setChosen(Math.min(Math.max(next, 0), items.length - 1));
        }}
        onPointerLeave={() => setChosen(undefined)}
        onBlur={() => setChosen(undefined)}
      >
        <span className="columns-top" aria-hidden="true">
          {scale(top)}
        </span>
        <ol aria-hidden="true">
          {items.map(({ key, label, value, strong }, index) => (
            <li
              key={key}
              data-strong={strong || undefined}
              data-chosen={index === chosen || undefined}
              onPointerMove={() => setChosen(index)}
              onPointerDown={() => setChosen(index)}
            >
              <div>
                <i style={{ height: (value / top) * 100 + "%" }} />
              </div>
              <span>{label}</span>
            </li>
          ))}
        </ol>
      </div>
    </figure>
  );
}

/** One whole in parts, side by side, with the names below in the same order. */
export function Parts({
  items,
  name,
}: {
  items: { key: string; label: string; value: number }[];
  name: string;
}) {
  const total = items.reduce((sum, { value }) => sum + value, 0);
  return (
    <figure className="parts-bar" aria-label={name}>
      {total > 0 && (
        <div aria-hidden="true">
          {items.map(
            ({ key, value }, index) =>
              value > 0 && (
                <span key={key} data-step={index} style={{ flexGrow: value }} />
              ),
          )}
        </div>
      )}
      <ul>
        {items.map(({ key, label, value }, index) => (
          <li key={key} data-step={index}>
            <span>{label}</span> <b>{value}</b>
          </li>
        ))}
      </ul>
    </figure>
  );
}

const ticks = 41;
/** A half circle of marks, filled up to the share. */
export function Gauge({
  share,
  children,
}: {
  /** From 0 to 1. */
  share: number;
  children: React.ReactNode;
}) {
  const filled = share > 0 ? Math.max(1, Math.round(share * ticks)) : 0;
  return (
    <div className="gauge">
      <svg viewBox="0 0 200 104" aria-hidden="true">
        {Array.from({ length: ticks }, (_, index) => (
          <line
            key={index}
            x1="8"
            x2="30"
            y1="100"
            y2="100"
            data-filled={index < filled || undefined}
            transform={`rotate(${(index * 180) / (ticks - 1)} 100 100)`}
          />
        ))}
      </svg>
      <div>{children}</div>
    </div>
  );
}

/** A thin bar that fills, in the color around it. */
export const Meter = ({ share }: { share: number }) => (
  <span className="meter" aria-hidden="true">
    <i style={{ width: Math.min(1, share) * 100 + "%" }} />
  </span>
);
