import { priorities, type Project } from "./model";

/**
 * Reads the shorthand of the quick task bar, entirely on the client:
 * "#progetto" picks a project by name prefix, "!alta" a priority, and a
 * date word ("oggi", "domani", "venerdì", "fra 3 giorni", "18/12") the due
 * date. Whatever is left is the title. Unknown tokens stay in the title.
 */
export interface QuickTask {
  title: string;
  projectId?: string;
  priority?: (typeof priorities)[number];
  due?: string;
}

const weekdays = [
  ["domenica"],
  ["lunedì", "lunedi"],
  ["martedì", "martedi"],
  ["mercoledì", "mercoledi"],
  ["giovedì", "giovedi"],
  ["venerdì", "venerdi"],
  ["sabato"],
];

function shift(today: string, days: number) {
  const date = new Date(today + "T12:00:00Z");
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function plainName(value: string) {
  return value
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/\s+/g, "");
}

export function parseQuickTask(
  text: string,
  projects: Project[],
  today: string,
): QuickTask {
  const result: QuickTask = { title: "" };
  let rest = " " + text + " ";
  const take = (
    pattern: RegExp,
    apply: (match: RegExpExecArray) => boolean,
  ) => {
    const match = pattern.exec(rest);
    if (match && apply(match)) rest = rest.replace(match[0], " ");
  };
  take(/\s#(\S+)/u, (match) => {
    const wanted = plainName(match[1]);
    const project = projects.find((p) => plainName(p.name).startsWith(wanted));
    if (project) result.projectId = project.id;
    return Boolean(project);
  });
  take(/\s!(\S+)/u, (match) => {
    const wanted = match[1].toLowerCase();
    const priority = priorities.find((p) => p.toLowerCase().startsWith(wanted));
    if (priority) result.priority = priority;
    return Boolean(priority);
  });
  take(/\sfra\s+(\d{1,3})\s+giorn[oi]\s/iu, (match) => {
    result.due = shift(today, Number(match[1]));
    return true;
  });
  if (!result.due)
    take(/\s(oggi|domani|dopodomani)\s/iu, (match) => {
      const word = match[1].toLowerCase();
      result.due = shift(
        today,
        word === "oggi" ? 0 : word === "domani" ? 1 : 2,
      );
      return true;
    });
  if (!result.due)
    take(/\s(\d{1,2})\/(\d{1,2})(?:\/(\d{4}))?\s/u, (match) => {
      const [year] = today.split("-").map(Number);
      let candidate =
        (match[3] ?? String(year)) +
        "-" +
        match[2].padStart(2, "0") +
        "-" +
        match[1].padStart(2, "0");
      if (Number.isNaN(Date.parse(candidate + "T00:00:00Z"))) return false;
      if (!match[3] && candidate < today)
        candidate = String(year + 1) + candidate.slice(4);
      result.due = candidate;
      return true;
    });
  if (!result.due) {
    for (const word of rest.trim().split(/\s+/)) {
      const index = weekdays.findIndex((names) =>
        names.includes(word.toLowerCase()),
      );
      if (index < 0) continue;
      const current = new Date(today + "T12:00:00Z").getUTCDay();
      result.due = shift(today, (index - current + 7) % 7 || 7);
      rest = rest.replace(new RegExp("\\s" + word + "(?=\\s)"), " ");
      break;
    }
  }
  result.title = rest.replace(/\s+/g, " ").trim();
  return result;
}
