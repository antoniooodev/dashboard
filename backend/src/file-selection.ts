import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  NotFoundException,
} from "@nestjs/common";
import type { PoolClient } from "pg";
import { libraryObject, readFileObject } from "./attachments.js";
import { uuid } from "./creation.js";
import { type WorkspaceModule } from "./database.js";
import { noteFile } from "./notes.js";

const fileLimit = 200;
const totalLimit = 60 * 1048576;
const classes = ["internal", "confidential", "restricted"] as const;
export type Classification = (typeof classes)[number];

export interface Selection {
  files: string[];
  folders: string[];
  notes: string[];
}
export interface SelectedFile {
  /** Its name, after the folders that were chosen around it. */
  path: string;
  bytes: Buffer;
}

function identifiers(value: unknown) {
  if (value === undefined) return [];
  if (
    !Array.isArray(value) ||
    value.length > fileLimit ||
    value.some((id) => typeof id !== "string" || !uuid.test(id))
  )
    throw new BadRequestException();
  return [...new Set(value.map((id: string) => id.toLowerCase()))];
}

/** Reads what a person chose in Documents from the body of a request. */
export function selection(body: unknown): Selection {
  const { files, folders, notes } = (body ?? {}) as Record<string, unknown>;
  const chosen = {
    files: identifiers(files),
    folders: identifiers(folders),
    notes: identifiers(notes),
  };
  if (!chosen.files.length && !chosen.folders.length && !chosen.notes.length)
    throw new BadRequestException("Nothing was chosen");
  return chosen;
}

/** Gives each path once: "a.txt", then "a 2.txt". */
export function uniquePaths() {
  const taken = new Set<string>();
  return (path: string) => {
    const [, stem, extension] = /^(.*?)(\.[^./]*)?$/s.exec(path)!;
    let free = path;
    for (let count = 2; taken.has(free.toLowerCase()); count++)
      free = `${stem} ${count}${extension ?? ""}`;
    taken.add(free.toLowerCase());
    return free;
  };
}

const safeName = (name: string) =>
  name.replace(/[^\p{L}\p{N}_().,&'+-]+/gu, " ").trim() || "_";

/**
 * Loads the chosen files, notes and folders with all they hold. Row policies
 * leave out what this person cannot open. The strictest class of the folders
 * applies to the whole.
 */
export async function readSelection(
  db: PoolClient,
  w: string,
  { files, folders, notes }: Selection,
  modules: Record<WorkspaceModule, boolean>,
) {
  const { rows: tree } = await db.query<{ id: string; path: string }>(
    `WITH RECURSIVE tree(id,names) AS (
       SELECT f.id,ARRAY[f.name] FROM storage_folders f WHERE f.workspace_id=$1 AND f.id=ANY($2) AND NOT f.desk
       UNION ALL SELECT f.id,t.names||f.name FROM storage_folders f JOIN tree t ON f.parent_id=t.id
         WHERE f.workspace_id=$1 AND cardinality(t.names)<32
     ) SELECT DISTINCT ON (id) id,array_to_string(names,'/') AS path FROM tree ORDER BY id,cardinality(names)`,
    [w, folders],
  );
  const paths = new Map(
    tree.map(({ id, path }) => [
      id,
      path.split("/").map(safeName).join("/") + "/",
    ]),
  );
  if (folders.some((id) => !paths.has(id))) throw new NotFoundException();
  const { rows: stored } = await db.query<{
    id: string;
    filename: string;
    digest: string;
    size_bytes: number;
    object_id: string;
    folder_id: string;
    stored_under: string | null;
    classification: Classification;
  }>(
    `SELECT a.id,a.filename,a.digest,a.size_bytes,a.object_id,a.folder_id,a.stored_under,f.classification
     FROM note_attachments a JOIN storage_folders f ON (f.workspace_id,f.id)=(a.workspace_id,a.folder_id)
     WHERE a.workspace_id=$1 AND a.ready AND a.trashed_at IS NULL AND (a.id=ANY($2) OR a.folder_id=ANY($3))
     ORDER BY lower(a.filename),a.id LIMIT $4`,
    [w, files, [...paths.keys()], fileLimit + 1],
  );
  if (files.some((id) => !stored.some((file) => file.id === id)))
    throw new NotFoundException();
  if (notes.length && !modules.notes) throw new ForbiddenException();
  const { rows: pages } = modules.notes
    ? await db.query<{
        id: string;
        title: string;
        content: string;
        blocks: Parameters<typeof noteFile>[0]["blocks"];
        folder_id: string | null;
        classification: Classification | null;
      }>(
        `SELECT n.id,n.title,n.content,n.blocks,l.folder_id,f.classification FROM visible_note_pages n
         LEFT JOIN note_folders l ON (l.workspace_id,l.page_id)=(n.workspace_id,n.id)
         LEFT JOIN storage_folders f ON (f.workspace_id,f.id)=(l.workspace_id,l.folder_id)
         WHERE n.workspace_id=$1 AND NOT n.archived AND (n.id=ANY($2) OR l.folder_id=ANY($3))
         ORDER BY lower(n.title),n.id LIMIT $4`,
        [w, notes, [...paths.keys()], fileLimit + 1],
      )
    : { rows: [] };
  if (notes.some((id) => !pages.some((page) => page.id === id)))
    throw new NotFoundException();
  const size = stored.reduce((sum, file) => sum + file.size_bytes, 0);
  if (stored.length + pages.length > fileLimit || size > totalLimit)
    throw new HttpException("Too many files at once", 413);
  const free = uniquePaths();
  const place = (folder: string | null, chosen: boolean, name: string) =>
    free((!chosen && folder ? (paths.get(folder) ?? "") : "") + name);
  const found: SelectedFile[] = [];
  for (const file of stored)
    found.push({
      path: place(file.folder_id, files.includes(file.id), file.filename),
      bytes: (
        await readFileObject(
          libraryObject(w, file.stored_under ?? file.folder_id, file.object_id),
          file,
        )
      ).bytes,
    });
  for (const page of pages)
    found.push({
      path: place(
        page.folder_id,
        notes.includes(page.id),
        safeName(page.title).slice(0, 110) + ".md",
      ),
      bytes: Buffer.from(noteFile(page), "utf8"),
    });
  if (!found.length) throw new BadRequestException("The folders are empty");
  const classification =
    classes[
      Math.max(
        0,
        ...[...stored, ...pages].map(({ classification }) =>
          classes.indexOf(classification ?? "internal"),
        ),
      )
    ];
  return { files: found, classification };
}
