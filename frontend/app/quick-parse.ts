import { priorities, priorityLabel, type Project } from "./model";
import { dateFormat, language, t } from "./text";

/**
 * Reads the shorthand of the quick task bar, entirely on the client:
 * "#project" picks a project by name prefix, "!high" a priority, and a date
 * word ("today", "tomorrow", "friday", "in 3 days", "18/12") the due date.
 * Whatever is left is the title. Unknown tokens stay in the title. Words are
 * those of the reader's language, without regard to case and accents.
 */
export interface QuickTask {
  title: string;
  projectId?: string;
  priority?: (typeof priorities)[number];
  due?: string;
}

function shift(today: string, days: number) {
  const date = new Date(today + "T12:00:00Z");
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

const plain = (value: string) =>
  value
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/’/g, "'");
const plainName = (value: string) => plain(value).replace(/\s+/g, "");

/** Sunday comes first, as in `getUTCDay`. */
const weekdays = () =>
  Array.from({ length: 7 }, (_, index) =>
    plain(
      dateFormat({ weekday: "long", timeZone: "UTC" }).format(
        new Date(Date.UTC(2023, 0, 1 + index)),
      ),
    ),
  );

/** Finds the due date that some words name, and how many words they are. */
function readDay(words: string[], today: string) {
  const text = words.join(" ");
  const starts = (phrase: string) => {
    const wanted = plain(phrase);
    return text === wanted || text.startsWith(wanted + " ")
      ? wanted.split(" ").length
      : 0;
  };
  for (const [phrase, days] of [
    [t("the day after tomorrow"), 2],
    [t("tomorrow"), 1],
    [t("today"), 0],
  ] as const) {
    const taken = starts(phrase);
    if (taken) return { taken, due: shift(today, days) };
  }
  const count = words.find((word) => /^\d{1,3}$/.test(word));
  if (count)
    for (const phrase of [
      t("in {count} days", { count }),
      t("in {count} day", { count }),
    ]) {
      const taken = starts(phrase);
      if (taken) return { taken, due: shift(today, Number(count)) };
    }
  const index = weekdays().indexOf(words[0]);
  if (index >= 0) {
    const current = new Date(today + "T12:00:00Z").getUTCDay();
    return { taken: 1, due: shift(today, (index - current + 7) % 7 || 7) };
  }
  const date =
    /^(\d{1,2})\/(\d{1,2})(?:\/(\d{4}))?$/.exec(words[0]) ??
    // A final dot tells a German date from a number such as 1.2.
    (language() === "de"
      ? /^(\d{1,2})\.(\d{1,2})\.(\d{4})?$/.exec(words[0])
      : null);
  if (!date) return null;
  const [year] = today.split("-").map(Number);
  const rest = `-${date[2].padStart(2, "0")}-${date[1].padStart(2, "0")}`;
  const due = (date[3] ?? year) + rest;
  if (Number.isNaN(Date.parse(due + "T00:00:00Z"))) return null;
  return { taken: 1, due: !date[3] && due < today ? year + 1 + rest : due };
}

export function parseQuickTask(
  text: string,
  projects: Project[],
  today: string,
): QuickTask {
  const result: QuickTask = { title: "" };
  const words = text.trim().split(/\s+/);
  const title: string[] = [];
  for (let index = 0; index < words.length; index++) {
    const word = words[index];
    const wanted = plainName(word.slice(1));
    if (word[0] === "#" && wanted && !result.projectId) {
      const project = projects.find((entry) =>
        plainName(entry.name).startsWith(wanted),
      );
      if (project) {
        result.projectId = project.id;
        continue;
      }
    }
    if (word[0] === "!" && wanted && !result.priority) {
      const priority = priorities.find((entry) =>
        plainName(priorityLabel(entry)).startsWith(wanted),
      );
      if (priority) {
        result.priority = priority;
        continue;
      }
    }
    if (!result.due) {
      const day = readDay(words.slice(index).map(plain), today);
      if (day) {
        result.due = day.due;
        index += day.taken - 1;
        continue;
      }
    }
    title.push(word);
  }
  result.title = title.join(" ");
  return result;
}
