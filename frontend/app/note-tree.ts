import { compareText } from "./text";
interface Page {
  id: string;
  parent_id: string | null;
  title: string;
  archived: boolean;
  owned: boolean;
}

/** Pages that can hold this one: never the page itself or what it contains. */
export function moveDestinations<T extends Page>(items: T[], page: string) {
  const children = new Map<string, string[]>();
  const owned = items.filter((item) => item.owned);
  for (const { id, parent_id } of owned) {
    if (parent_id === null) continue;
    const siblings = children.get(parent_id);
    if (siblings) siblings.push(id);
    else children.set(parent_id, [id]);
  }
  const subtree = new Set([page]);
  for (const id of subtree) {
    for (const child of children.get(id) ?? []) subtree.add(child);
  }
  return owned
    .filter((item) => !item.archived && !subtree.has(item.id))
    .sort((a, b) => compareText(a.title, b.title) || a.id.localeCompare(b.id));
}
