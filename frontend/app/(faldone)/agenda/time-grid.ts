// Arithmetic for the hour grid. It imports nothing, so tests can load it.

export const dayMinutes = 24 * 60;

export interface Segment {
  /** Minutes from midnight in the reader's time zone. */
  start: number;
  end: number;
}
export interface Placed {
  column: number;
  columns: number;
}

/** Civil day and minute of an instant in a time zone. */
export function wallTime(instant: string, zone: string) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone: zone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(new Date(instant))
      .map(({ type, value }) => [type, value]),
  );
  return {
    day: `${parts.year}-${parts.month}-${parts.day}`,
    minute: Number(parts.hour) * 60 + Number(parts.minute),
  };
}

/** The part of a timed event that falls on a day, or null. */
export function segmentOn(
  day: string,
  startsAt: string,
  endsAt: string,
  zone: string,
): Segment | null {
  const from = wallTime(startsAt, zone);
  const to = wallTime(endsAt, zone);
  if (day < from.day || day > to.day) return null;
  const start = day === from.day ? from.minute : 0;
  let end = day === to.day ? to.minute : dayMinutes;
  // An event that ends at midnight does not reach the following day.
  if (day === to.day && day !== from.day && end === 0) return null;
  // When clocks go back, an event can end at an earlier wall time.
  if (end <= start) end = Math.min(dayMinutes, start + 15);
  return { start, end };
}

/** Puts overlapping segments side by side. The order of the input is kept. */
export function placeSegments(segments: Segment[]): Placed[] {
  const order = segments
    .map((_, index) => index)
    .sort(
      (a, b) =>
        segments[a].start - segments[b].start ||
        segments[b].end - segments[a].end ||
        a - b,
    );
  const placed: Placed[] = segments.map(() => ({ column: 0, columns: 1 }));
  let group: number[] = [];
  let ends: number[] = [];
  const close = () => {
    for (const index of group) placed[index].columns = ends.length;
    group = [];
    ends = [];
  };
  for (const index of order) {
    const { start, end } = segments[index];
    if (group.length && start >= Math.max(...ends)) close();
    const free = ends.findIndex((until) => until <= start);
    const column = free < 0 ? ends.length : free;
    ends[column] = end;
    placed[index].column = column;
    group.push(index);
  }
  close();
  return placed;
}

/** Gives each range of days the first lane where it covers no other. */
export function placeLanes(ranges: { from: number; to: number }[]) {
  const ends: number[] = [];
  return ranges.map(({ from, to }) => {
    const free = ends.findIndex((until) => until < from);
    const lane = free < 0 ? ends.length : free;
    ends[lane] = to;
    return lane;
  });
}

/** Rounds a pointer position down to a half hour that leaves room for one hour. */
export function pickedTime(fraction: number) {
  const minute = Math.min(
    dayMinutes - 60,
    Math.max(0, Math.floor((fraction * dayMinutes) / 30) * 30),
  );
  return clock(minute);
}

export function clock(minute: number) {
  const pad = (value: number) => String(value).padStart(2, "0");
  return pad(Math.floor(minute / 60)) + ":" + pad(minute % 60);
}
