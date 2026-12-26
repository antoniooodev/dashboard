import { useState } from "react";
import {
  request,
  statusLabels,
  type TaskDetails,
  type TaskStatus,
} from "../../model";
import { type Message, msg, t } from "../../text";
import { AreaObject } from "../art";
import { IconButton } from "../form-parts";
import { usePages } from "../pages";
import { Problem } from "../sheet";
import { useTypedQuery } from "../typed-query";
import { dayInSentence, isDay } from "../week";
import { useAction, useReceipt, useWorkspace } from "../workspace";

interface TaskLink {
  id: string;
  resource_id: string;
  kind: "note" | "event" | "file";
  title: string;
  /** A file belongs to a folder of the library or to a note. */
  folder_id: string | null;
  page_id: string | null;
  meeting_id?: string;
}
interface RelatedTask {
  id: string;
  task_id: string;
  title: string;
  due: string;
  status: TaskStatus;
}
interface Relations {
  parent: RelatedTask | null;
  entries: (RelatedTask & { kind: "child" | "prerequisite" | "dependent" })[];
  next: string | null;
}
type Relation = "parent" | Relations["entries"][number]["kind"];
interface Candidates {
  entries: { id: string; title: string }[];
  next: string | null;
}

const relationLabels: Record<Relation, Message> = {
  parent: msg("Part of this one"),
  child: msg("Subtask"),
  prerequisite: msg("To finish first"),
  dependent: msg("Waits for this one"),
};
const targets = {
  note: msg("Note"),
  event: msg("Event"),
  meeting: msg("Meeting"),
  file: msg("Files"),
  prerequisite: msg("Task to finish first"),
  parent: msg("Main task"),
  child: msg("New subtask"),
} as const;
type Target = keyof typeof targets;

const linkSheet = (link: TaskLink) =>
  link.kind !== "file"
    ? link.kind + ":" + link.resource_id
    : link.folder_id
      ? `file:${link.folder_id}/${link.resource_id}`
      : `attachment:note/${link.page_id}/${link.resource_id}`;

/** Tasks, notes, appointments and files tied to one task. */
export function TaskConnections({
  task,
  path,
  editable,
}: {
  task: TaskDetails;
  path: string;
  editable: boolean;
}) {
  const { today, open, refresh } = useWorkspace();
  const [adding, setAdding] = useState(false);
  const relations = usePages<Relations, Relations["entries"][number]>(
    path + "/relationships",
    (page) => page.entries,
    "after",
  );
  const links = usePages<
    { entries: TaskLink[]; next: string | null },
    TaskLink
  >(path + "/links", (page) => page.entries, "after");
  const { run, busy, problem } = useAction(refresh);
  const parent = relations.data?.parent;
  const tasks = [
    ...(parent ? [{ ...parent, kind: "parent" as const }] : []),
    ...relations.items,
  ];
  const failed = [relations, links].filter(
    ({ data, error }) => !data && error !== undefined,
  );
  const loading = !failed.length && (!relations.data || !links.data);
  const remove = (relation: (typeof tasks)[number]) =>
    run(() =>
      relation.kind === "parent"
        ? request(path + "/relationships/parent", {
            method: "PUT",
            body: JSON.stringify({
              parent_id: null,
              expected_relationship_id: relation.id,
            }),
          })
        : request(`${path}/relationships/dependencies/${relation.id}`, {
            method: "DELETE",
          }),
    );
  return (
    <>
      {editable && (
        <div className="actions">
          <button
            type="button"
            className="button"
            aria-expanded={adding}
            onClick={() => setAdding(!adding)}
          >
            {t("Connect")}
          </button>
        </div>
      )}
      {editable && adding && (
        <Connector task={task} path={path} parent={parent ?? null} />
      )}
      <Problem>{problem}</Problem>
      {loading && (
        <p role="status" className="loading">
          {t("Loading…")}
        </p>
      )}
      {failed.length > 0 && (
        <p className="problem" role="alert">
          {t("Couldn’t load all the links.")}{" "}
          <button
            type="button"
            className="link"
            onClick={() => failed.forEach(({ retry }) => retry())}
          >
            {t("Try again")}
          </button>
        </p>
      )}
      {!loading && !failed.length && !tasks.length && !links.items.length && (
        <p className="quiet">{t("No linked tasks, notes, events or files.")}</p>
      )}
      {tasks.length > 0 && (
        <ul className="settings-list" aria-label={t("Linked tasks")}>
          {tasks.map((related) => {
            const sheet = "task:" + related.task_id;
            return (
              <li key={related.id}>
                <AreaObject name="tasks" />
                <button
                  type="button"
                  className="settings-open"
                  data-opens={sheet}
                  onClick={() => open(sheet)}
                >
                  <strong>{related.title}</strong>
                  <span>
                    {related.kind === "parent"
                      ? t("Main task")
                      : t(relationLabels[related.kind])}
                    . {t(statusLabels[related.status])},{" "}
                    {t("by {day}", { day: dayInSentence(related.due, today) })}
                  </span>
                </button>
                {editable &&
                  (related.kind === "parent" ||
                    related.kind === "prerequisite") && (
                    <Detach
                      title={related.title}
                      busy={busy}
                      detach={() => void remove(related)}
                    />
                  )}
              </li>
            );
          })}
        </ul>
      )}
      {relations.pager}
      {links.items.length > 0 && (
        <ul className="settings-list" aria-label={t("Linked content")}>
          {links.items.map((link) => {
            const sheet = linkSheet(link);
            return (
              <li key={link.id}>
                <AreaObject
                  name={
                    link.meeting_id
                      ? "meetings"
                      : link.kind === "event"
                        ? "calendar"
                        : "documents"
                  }
                />
                <button
                  type="button"
                  className="settings-open"
                  data-opens={sheet}
                  onClick={() => open(sheet)}
                >
                  <strong>{link.title}</strong>
                  <span>
                    {t(targets[link.meeting_id ? "meeting" : link.kind])}
                  </span>
                </button>
                {editable && (
                  <Detach
                    title={link.title}
                    busy={busy}
                    detach={() =>
                      void run(() =>
                        request(`${path}/links/${link.id}`, {
                          method: "DELETE",
                        }),
                      )
                    }
                  />
                )}
              </li>
            );
          })}
        </ul>
      )}
      {links.pager}
    </>
  );
}

function Detach({
  title,
  busy,
  detach,
}: {
  title: string;
  busy: boolean;
  detach: () => void;
}) {
  return (
    <IconButton
      icon="close"
      label={t("Unlink {title}", { title })}
      disabled={busy}
      onClick={detach}
    />
  );
}

function Connector({
  task,
  path,
  parent,
}: {
  task: TaskDetails;
  path: string;
  parent: RelatedTask | null;
}) {
  const { overview } = useWorkspace();
  const { notes, calendar, meetings, storage } = overview.modules;
  const kinds: Target[] = [
    ...(notes ? (["note"] as const) : []),
    ...(calendar ? (["event"] as const) : []),
    ...(meetings ? (["meeting"] as const) : []),
    ...(storage ? (["file"] as const) : []),
    "prerequisite",
    "parent",
    "child",
  ];
  const [kind, setKind] = useState(kinds[0]);
  return (
    <div className="part" role="group" aria-label={t("Link to the task")}>
      <label className="field">
        {t("What::filter")}
        <select
          className="input"
          value={kind}
          onChange={({ target }) => setKind(target.value as Target)}
        >
          {kinds.map((value) => (
            <option key={value} value={value}>
              {t(targets[value])}
            </option>
          ))}
        </select>
      </label>
      {kind === "child" ? (
        <NewStep task={task} />
      ) : (
        <Finder key={kind} kind={kind} path={path} parent={parent} />
      )}
    </div>
  );
}

/** Lists what can be tied to the task. Choosing an entry ties it at once. */
function Finder({
  kind,
  path,
  parent,
}: {
  kind: Exclude<Target, "child">;
  path: string;
  parent: RelatedTask | null;
}) {
  const { refresh } = useWorkspace();
  const between = kind === "parent" || kind === "prerequisite";
  const [query, setQuery] = useState("");
  const [text, setText] = useTypedQuery(query, setQuery);
  const { data, items, pager, error } = usePages<
    Candidates,
    Candidates["entries"][number]
  >(
    `${path}/${between ? "relationships" : "links"}/candidates?` +
      new URLSearchParams({ q: query, ...(!between && { kind }) }),
    (page) => page.entries,
    "after",
  );
  const [done, setDone] = useState("");
  const { run, busy, problem } = useAction(refresh);
  const receipt = useReceipt();
  const post = (route: string, fields: object) => {
    const body = JSON.stringify(fields);
    return request(path + route, {
      method: "POST",
      headers: receipt(route + body),
      body,
    });
  };
  async function choose({ id, title }: Candidates["entries"][number]) {
    setDone("");
    const tied = await run(
      () =>
        kind === "parent"
          ? request(path + "/relationships/parent", {
              method: "PUT",
              body: JSON.stringify({
                parent_id: id,
                expected_relationship_id: parent?.id ?? null,
              }),
            })
          : kind === "prerequisite"
            ? post("/relationships/dependencies", { task_id: id })
            : post("/links", { kind, resource_id: id }),
      {
        409: msg(
          "The two tasks would wait for each other, or the link has already changed.",
        ),
      },
    );
    if (!tied) return;
    // The same entry can be tied again after it was removed.
    receipt("");
    setDone(t("Linked: {title}.", { title }).replace(/\.\.$/, "."));
  }
  const choices = items.filter(({ id }) => id !== parent?.task_id);
  return (
    <>
      <label className="field">
        {t("Search by title")}
        <input
          className="input"
          type="search"
          maxLength={160}
          value={text}
          onChange={({ target }) => setText(target.value)}
        />
      </label>
      <div role="status">{done && <p>{done}</p>}</div>
      <Problem>{problem}</Problem>
      {choices.length > 0 ? (
        <ul className="choice-list" aria-label={t(targets[kind])}>
          {choices.map((entry) => (
            <li key={entry.id}>
              <button
                type="button"
                disabled={busy}
                onClick={() => void choose(entry)}
              >
                {entry.title}
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="quiet">
          {data
            ? query
              ? t("Nothing matches the search.")
              : t("There is nothing you can link.")
            : error === undefined
              ? t("Searching…")
              : t("Search isn’t available now.")}
        </p>
      )}
      {pager}
    </>
  );
}

/** A smaller task inside this one, with the same project and priority. */
function NewStep({ task }: { task: TaskDetails }) {
  const { id: workspace, refresh } = useWorkspace();
  const [title, setTitle] = useState("");
  const [due, setDue] = useState(task.due);
  const [done, setDone] = useState("");
  const { run, busy, problem } = useAction(refresh);
  const receipt = useReceipt();
  async function create() {
    setDone("");
    const body = JSON.stringify({
      title: title.trim(),
      due,
      priority: task.priority,
      project_id: task.project_id,
      share_with_project: task.shared,
      parent_id: task.id,
    });
    const created = await run(() =>
      request(`workspaces/${workspace}/tasks`, {
        method: "POST",
        headers: receipt(body),
        body,
      }),
    );
    if (!created) return;
    receipt("");
    setDone(t("Subtask added."));
    setTitle("");
  }
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void create();
      }}
    >
      <label className="field">
        {t("Title of the subtask")}
        <input
          className="input"
          required
          maxLength={160}
          value={title}
          onChange={({ target }) => setTitle(target.value)}
        />
      </label>
      <label className="field">
        {t("By::due")}
        <input
          className="input"
          type="date"
          required
          value={due}
          onChange={({ target }) => setDue(target.value)}
        />
      </label>
      <div role="status">{done && <p>{done}</p>}</div>
      <Problem>{problem}</Problem>
      <div className="actions">
        <button
          className="button"
          disabled={busy || !title.trim() || !isDay(due)}
        >
          {t("Add subtask")}
        </button>
      </div>
    </form>
  );
}
