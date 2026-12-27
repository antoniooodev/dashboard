import { request } from "../../model";
import { t } from "../../text";
import { changeDetails } from "../note/model";
import { useKept } from "../workspace";
import type { Positions } from "./desk-layout";
import { readFile, type Folder } from "./files";

export interface DeskFolder extends Folder {
  owner: string;
}
export interface DeskFile {
  id: string;
  filename: string;
  folder_id: string;
  size_bytes: number;
  file_revision: number;
  at: string;
}
export interface DeskNote {
  id: string;
  title: string;
  at: string;
  favorite: boolean;
  own: boolean;
  project_id: string | null;
  scope: "private" | "project" | "workspace" | "people" | null;
  excerpt: string;
  folder_id: string | null;
}
export interface Desk {
  folders: DeskFolder[];
  files: DeskFile[];
  notes: DeskNote[];
  positions: Record<string, Positions>;
  /** Only the latest documents are here. The search finds the others. */
  partial: boolean;
  canViewUsage: boolean;
  canManageQuota: boolean;
}
export type DeskItem = { id: string; name: string; at: string } & (
  | { kind: "folder"; folder: DeskFolder; count: number }
  | { kind: "file"; file: DeskFile; writable: boolean }
  | { kind: "note"; note: DeskNote }
);

/** The address of the desk itself among the saved positions. */
export const deskPlace = "00000000-0000-0000-0000-000000000000";

export const useDesk = (workspace: string, revision: number) =>
  useKept<Desk>(`workspaces/${workspace}/desk`, revision);

/** What lies in a folder, or on the desk itself when there is none. */
export function itemsIn(desk: Desk, place: string | null): DeskItem[] {
  const folders = new Map(desk.folders.map((folder) => [folder.id, folder]));
  const root = desk.folders.find((folder) => folder.desk)?.id;
  // Something inside a folder that this person cannot open lies on the desk.
  const around = (id: string | null) =>
    id && id !== root && folders.has(id) ? id : null;
  const count = (id: string) =>
    desk.folders.filter((folder) => folder.parent_id === id).length +
    desk.files.filter((file) => file.folder_id === id).length +
    desk.notes.filter((note) => note.folder_id === id).length;
  return [
    ...desk.folders
      .filter((folder) => !folder.desk && around(folder.parent_id) === place)
      .map((folder) => ({
        kind: "folder" as const,
        id: folder.id,
        name: folder.name,
        at: "",
        folder,
        count: count(folder.id),
      })),
    ...desk.notes
      .filter((note) => around(note.folder_id) === place)
      .map((note) => ({
        kind: "note" as const,
        id: note.id,
        name: note.title,
        at: note.at,
        note,
      })),
    ...desk.files
      .filter((file) => around(file.folder_id) === place)
      .map((file) => ({
        kind: "file" as const,
        id: file.id,
        name: file.filename,
        at: file.at,
        file,
        writable: folders.get(file.folder_id)?.writable ?? false,
      })),
  ];
}

/** The folders from the desk down to one of them. */
export function pathTo(folders: DeskFolder[], id: string | null): DeskFolder[] {
  const path: DeskFolder[] = [];
  for (let at = id; at && path.length < 32;) {
    const folder = folders.find((entry) => entry.id === at);
    if (!folder || folder.desk) break;
    path.unshift(folder);
    at = folder.parent_id;
  }
  return path;
}

export const sheetOf = (item: DeskItem) =>
  item.kind === "note"
    ? "note:" + item.id
    : item.kind === "file"
      ? `file:${item.file.folder_id}/${item.id}`
      : "folder:" + item.id;

/** Whether this person may move, rename or delete it. */
export const mayChange = (item: DeskItem) =>
  item.kind === "folder"
    ? item.folder.owned
    : item.kind === "file"
      ? item.writable
      : item.note.own;

export const extensionOf = (name: string) =>
  /\.[a-z0-9]{1,5}$/i.exec(name)?.[0] ?? "";

const base = (workspace: string) => `workspaces/${workspace}`;
const fileOf = (workspace: string, { file }: DeskItem & { kind: "file" }) =>
  `${base(workspace)}/storage/folders/${file.folder_id}/files/${file.id}`;

/** The folder of the desk itself. The first file on the desk creates it. */
export async function deskFolder(workspace: string): Promise<string> {
  const find = async () =>
    (await request<Desk>(base(workspace) + "/desk")).folders.find(
      (folder) => folder.desk,
    )?.id;
  const known = await find();
  if (known) return known;
  const id = crypto.randomUUID();
  try {
    await request(`${base(workspace)}/storage/folders/${id}`, {
      method: "PUT",
      body: JSON.stringify({
        name: "Desk",
        scope: "personal",
        access_mode: "read",
        revision: 0,
        desk: true,
      }),
    });
    return id;
  } catch (reason) {
    // Another tab made it at the same moment.
    const made = await find();
    if (made) return made;
    throw reason;
  }
}

export async function createFolder(
  workspace: string,
  id: string,
  name: string,
  around: DeskFolder | null,
) {
  await request(`${base(workspace)}/storage/folders/${id}`, {
    method: "PUT",
    body: JSON.stringify({
      name,
      scope: around?.scope ?? "personal",
      access_mode: around?.access_mode ?? "read",
      project_id: around?.project_id ?? null,
      classification: around?.classification ?? "internal",
      parent_id: around?.id ?? null,
      revision: 0,
    }),
  });
}

/** Changes a folder and keeps what the change does not name. */
const changeFolder = (
  workspace: string,
  { id, name, scope, access_mode, project_id, classification, ...rest }: Folder,
  change: { name?: string; parent_id?: string | null },
) =>
  request<{ revision: number }>(`${base(workspace)}/storage/folders/${id}`, {
    method: "PUT",
    body: JSON.stringify({
      name,
      scope,
      access_mode,
      project_id,
      classification,
      revision: rest.revision,
      ...change,
    }),
  });

export async function renameItem(
  workspace: string,
  item: DeskItem,
  name: string,
) {
  if (item.kind === "folder")
    await changeFolder(workspace, item.folder, { name });
  else if (item.kind === "note")
    await changeDetails(`${base(workspace)}/notes/${item.id}`, { title: name });
  else
    await request(fileOf(workspace, item) + "/place", {
      method: "PATCH",
      body: JSON.stringify({ filename: name + extensionOf(item.name) }),
    });
}

/** Moves an item and returns it as it is in its new place. */
export async function moveItem(
  workspace: string,
  item: DeskItem,
  target: string | null,
): Promise<DeskItem> {
  if (item.kind === "folder") {
    const { revision } = await changeFolder(workspace, item.folder, {
      parent_id: target,
    });
    return {
      ...item,
      folder: { ...item.folder, revision, parent_id: target },
    };
  }
  if (item.kind === "note") {
    await request(`${base(workspace)}/desk/notes/${item.id}`, {
      method: "PUT",
      body: JSON.stringify({ folder_id: target }),
    });
    return { ...item, note: { ...item.note, folder_id: target } };
  }
  const folder_id = target ?? (await deskFolder(workspace));
  await request(fileOf(workspace, item) + "/place", {
    method: "PATCH",
    body: JSON.stringify({ folder_id }),
  });
  return { ...item, file: { ...item.file, folder_id } };
}

/** Notes go to the archive, which is their trash. */
export const removeItem = (workspace: string, item: DeskItem) =>
  item.kind === "note"
    ? changeDetails(`${base(workspace)}/notes/${item.id}`, { archived: true })
    : request(
        item.kind === "folder"
          ? `${base(workspace)}/storage/folders/${item.id}`
          : fileOf(workspace, item),
        { method: "DELETE" },
      );
export const restoreItem = (workspace: string, item: DeskItem) =>
  item.kind === "note"
    ? changeDetails(`${base(workspace)}/notes/${item.id}`, { archived: false })
    : request(
        (item.kind === "folder"
          ? `${base(workspace)}/storage/folders/${item.id}`
          : fileOf(workspace, item)) + "/restore",
        { method: "POST" },
      );

export const savePositions = (
  workspace: string,
  place: string | null,
  positions: Positions,
) =>
  request(`${base(workspace)}/desk/positions/${place ?? deskPlace}`, {
    method: "PUT",
    body: JSON.stringify({ positions }),
  });

export async function uploadFile(
  workspace: string,
  folder: string | null,
  id: string,
  file: File,
) {
  const target = folder ?? (await deskFolder(workspace));
  await request(`${base(workspace)}/storage/folders/${target}/files/${id}`, {
    method: "PUT",
    body: JSON.stringify({ filename: file.name, data: await readFile(file) }),
  });
  return target;
}

/** Makes a PDF of a note, beside it, and returns the sheet that edits it. */
export async function makeNotePdf(
  workspace: string,
  { id, title }: { id: string; title: string },
  folder: string | null,
) {
  const [{ notePdf }, { markdown }] = await Promise.all([
    import("../pdf/note-pdf"),
    request<{ markdown: string }>(
      `${base(workspace)}/notes/${id}/export?format=markdown`,
    ),
  ]);
  const { bytes, lost } = await notePdf(title, withoutTitle(markdown, title));
  // The names of files leave out what systems keep for themselves.
  const name = title
    .replace(/[\\/:*?"<>|\p{Cc}]+/gu, " ")
    .trim()
    .slice(0, 110);
  const file = crypto.randomUUID();
  const target = await uploadFile(
    workspace,
    folder,
    file,
    new File([bytes as BlobPart], (name || t("Untitled")) + ".pdf"),
  );
  return { sheet: `file:${target}/${file}/edit`, lost };
}

/** A first heading that repeats the title of the note would show it twice. */
export const withoutTitle = (markdown: string, title: string) =>
  markdown.replace(/^\uFEFF?\s*#\s+(.+?)\s*(?:\n|$)/, (heading, text) =>
    text.trim() === title && markdown.trim() !== heading.trim() ? "" : heading,
  );

/** Makes a note from Markdown and puts it in a folder. */
export async function importNote(
  workspace: string,
  folder: string | null,
  title: string,
  markdown: string,
  headers?: Record<string, string>,
) {
  const { id } = await request<{ id: string }>(
    base(workspace) + "/notes/import",
    {
      method: "POST",
      headers,
      body: JSON.stringify({ title, markdown: withoutTitle(markdown, title) }),
    },
  );
  if (folder) await placeNote(workspace, id, folder);
  return id;
}
export const placeNote = (workspace: string, id: string, folder: string) =>
  request(`${base(workspace)}/desk/notes/${id}`, {
    method: "PUT",
    body: JSON.stringify({ folder_id: folder }),
  });

export const itemCount = (count: number) =>
  count === 1 ? t("1 item") : t("{count} items", { count });
