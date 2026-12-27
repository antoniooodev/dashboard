import { addDays } from "../week";
import { ApiError, request } from "../../model";
import { treeTag, type BoardTask, type Change, type Names } from "./forest";

/** Sends the work done on the board to the services that own the tasks. */
export async function sendChanges(
  changes: Change[],
  {
    base,
    today,
    tasks,
    names,
    relation,
    made,
    deleted,
    versions,
  }: {
    base: string;
    today: string;
    tasks: Map<string, BoardTask>;
    names: Names;
    /** The relationship between a task and what it is under, or waits for. */
    relation: (
      kind: "parent" | "dependency",
      task: string,
      target?: string,
    ) => string | null;
    made: Set<string>;
    deleted: Set<string>;
    /** The last version that this board wrote, which may not be read yet. */
    versions: Map<string, number>;
  },
): Promise<number | null> {
  const version = (task: string) =>
    Math.max(versions.get(task) ?? 1, tasks.get(task)?.version ?? 1);
  const dates = new Map<string, string>();
  const send = <T>(
    method: string,
    path: string,
    body?: unknown,
    key?: string,
  ) =>
    request<T>(`${base}/tasks${path}`, {
      method,
      ...(body !== undefined && { body: JSON.stringify(body) }),
      ...(key && { headers: { "Idempotency-Key": key } }),
    });

  async function apply(change: Change) {
    const id = names.task(change.node);
    const task = tasks.get(id);
    if (change.kind === "create") {
      const above = change.parent && names.task(change.parent);
      const parent = above ? tasks.get(above) : undefined;
      const near = parent?.due ?? (above ? dates.get(above) : undefined);
      const { items, title, due: wanted, starts_on, ...fields } = change.fields;
      const due = wanted ?? (near && near >= today ? near : addDays(today, 7));
      const { id: created } = await send<{ id: string }>(
        "POST",
        "",
        {
          ...fields,
          title,
          due,
          starts_on: starts_on && starts_on <= due ? starts_on : null,
          checklist: steps(items),
          ...(above && { parent_id: above }),
          // Parts of a shared task are shared, like the task.
          ...(parent?.shared && { share_with_project: true }),
        },
        crypto.randomUUID(),
      );
      names.add(change.node, created);
      made.add(change.node);
      dates.set(created, due);
      if (change.done) await setState(created, true, parent?.shared ? 2 : 1);
      return;
    }
    if (change.kind === "wait") {
      const other = names.task(change.other);
      if (change.waits)
        return send(
          "POST",
          `/${id}/relationships/dependencies`,
          { task_id: other },
          crypto.randomUUID(),
        );
      const link = relation("dependency", id, other);
      if (link)
        await send("DELETE", `/${id}/relationships/dependencies/${link}`);
      return;
    }
    if (!task) return;
    if (change.kind === "edit") {
      const { items, tags, ...fields } = change.fields;
      const saved = await send<{ version: number }>("PUT", `/${id}/details`, {
        title: task.title,
        project_id: task.project_id,
        due: task.due,
        priority: task.priority,
        ...fields,
        ...(items && { checklist: steps(items, task.steps) }),
        ...(tags && {
          tags: tags.map(
            (tag) => task.tags.find((full) => treeTag(full) === tag) ?? tag,
          ),
        }),
        version: version(id),
      });
      versions.set(id, saved.version);
      // Later changes of the same round build on this one.
      tasks.set(id, {
        ...task,
        title: fields.title ?? task.title,
        project_id: fields.project_id ?? task.project_id,
        due: fields.due ?? task.due,
        priority: fields.priority ?? task.priority,
      });
    } else if (change.kind === "parent")
      await send("PUT", `/${id}/relationships/parent`, {
        parent_id: change.parent && names.task(change.parent),
        expected_relationship_id: relation("parent", id),
      });
    else if (change.kind === "cancel") {
      await setState(id, null);
      deleted.add(change.node);
    } else {
      await setState(id, change.done);
      deleted.delete(change.node);
    }
  }
  async function setState(id: string, done: boolean | null, from?: number) {
    const saved = await send<{ version: number }>("PATCH", `/${id}`, {
      ...(done === null ? { status: "cancelled" } : { done }),
      version: from ?? version(id),
    });
    versions.set(id, saved.version);
  }

  // One change that is refused does not stop the others.
  let refused: number | null = null;
  for (const change of changes)
    try {
      await apply(change);
    } catch (reason) {
      refused = reason instanceof ApiError ? reason.status : 0;
      if (!refused || refused === 401) break;
    }
  return refused;
}

/** Steps that keep their words keep their identity. */
function steps(
  items: { t: string; d: boolean }[],
  known: BoardTask["steps"] = [],
) {
  const left = [...known];
  return items.slice(0, 24).map(({ t, d }) => {
    const text = t.slice(0, 180);
    const index = left.findIndex((step) => step.text === text);
    const [step] = index < 0 ? [] : left.splice(index, 1);
    return { id: step?.id ?? crypto.randomUUID(), text, checked: d };
  });
}
