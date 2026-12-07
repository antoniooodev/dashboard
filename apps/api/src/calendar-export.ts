import { Temporal } from "@js-temporal/polyfill";

type ExportEvent = {
  id: string;
  title: string;
  description: string;
  event_version: number;
  changed_at: Date | null;
  event_day: string;
  last_day: string;
  starts_at: Date | null;
  ends_at: Date | null;
};

function calendarText(value: string) {
  const clean = [...value]
    .filter((character) => {
      const code = character.codePointAt(0)!;
      return (
        (code > 31 && code !== 127) || code === 9 || code === 10 || code === 13
      );
    })
    .join("");
  return clean
    .replace(/\\/g, "\\\\")
    .replace(/\r\n|\r|\n/g, "\\n")
    .replace(/[;,]/g, "\\$&");
}

function utc(value: Date) {
  return value.toISOString().replace(/[-:]|\.\d{3}/g, "");
}

function fold(line: string) {
  const parts: string[] = [];
  let chunk = "";
  let length = 0;
  for (const point of line) {
    const bytes = Buffer.byteLength(point);
    if (length + bytes > 75) {
      parts.push(chunk);
      chunk = " ";
      length = 1;
    }
    chunk += point;
    length += bytes;
  }
  parts.push(chunk);
  return parts.join("\r\n");
}

export function exportCalendar(events: ExportEvent[]) {
  const exportedAt = new Date();
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Forma//Workspace Calendar//EN",
    "CALSCALE:GREGORIAN",
  ];
  for (const event of events) {
    lines.push(
      "BEGIN:VEVENT",
      "UID:" + event.id + "@calendar.forma.invalid",
      "DTSTAMP:" + utc(event.changed_at ?? exportedAt),
      "SEQUENCE:" + event.event_version,
      "SUMMARY:" + calendarText(event.title),
    );
    if (event.description)
      lines.push("DESCRIPTION:" + calendarText(event.description));
    if (event.starts_at && event.ends_at) {
      lines.push(
        "DTSTART:" + utc(event.starts_at),
        "DTEND:" + utc(event.ends_at),
      );
    } else {
      const exclusive = Temporal.PlainDate.from(event.last_day).add({
        days: 1,
      });
      lines.push(
        "DTSTART;VALUE=DATE:" + event.event_day.replaceAll("-", ""),
        exclusive.year <= 9999
          ? "DTEND;VALUE=DATE:" + exclusive.toString().replaceAll("-", "")
          : "DURATION:P" +
              Temporal.PlainDate.from(event.event_day).until(exclusive).days +
              "D",
      );
    }
    lines.push("END:VEVENT");
  }
  return [...lines, "END:VCALENDAR", ""].map(fold).join("\r\n");
}
