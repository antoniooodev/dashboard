import { useChatSignals } from "../messaggi/signals";
import { request } from "../../model";
import { t } from "../../text";
import type { PersonSummary } from "../person";
import { useKept } from "../workspace";
import { deskFolder, type DeskItem } from "./desk";

/** Files on their way between two people of a workspace. */
export interface Transfer {
  id: string;
  /** Sent by the reader. */
  own: boolean;
  /** Who is on the other side. */
  person: PersonSummary;
  message: string;
  items: { name: string; size: number }[];
  status: "sent" | "accepted" | "declined" | "withdrawn";
  sent_at: string;
  answered_at: string | null;
  /** Where the files are, once the reader accepted them. */
  folder_id?: string;
}

const base = (workspace: string) => `workspaces/${workspace}/storage`;

/** An answer of the other person shows up while the reader looks. */
export function useTransfers(workspace: string | null, revision: number) {
  const signals = useChatSignals(workspace);
  return useKept<{ items: Transfer[] }>(
    workspace && base(workspace) + "/transfers",
    revision + signals.revision,
  );
}

export const itemNames = ({
  items: [first, ...others],
}: Pick<Transfer, "items">) =>
  others.length === 0
    ? first.name
    : others.length === 1
      ? t("{name} and one more file", { name: first.name })
      : t("{name} and {count} more files", {
          name: first.name,
          count: others.length,
        });

/** Files of the sender become files of the reader, in a folder of their own. */
export const acceptTransfer = (workspace: string, id: string, sender: string) =>
  request<{ folder_id: string }>(`${base(workspace)}/transfers/${id}/accept`, {
    method: "POST",
    body: JSON.stringify({
      name: t("From {name}", { name: sender }).slice(0, 100),
    }),
  });
/** Declines what came in, or takes back what went out. */
export const stopTransfer = (workspace: string, id: string) =>
  request(`${base(workspace)}/transfers/${id}/stop`, { method: "POST" });

export interface Selection {
  files: string[];
  folders: string[];
  notes: string[];
}
const initials = { file: "f", folder: "d", note: "n" } as const;

/** The window that sends these things. Its address names them. */
export const sendSheet = (items: Pick<DeskItem, "id" | "kind">[]) =>
  "send:" + items.map(({ kind, id }) => initials[kind] + id).join(".");
export function sentItems(id: string): Selection {
  const parts = id.split(".");
  const of = (initial: string) =>
    parts.filter((part) => part[0] === initial).map((part) => part.slice(1));
  return { files: of("f"), folders: of("d"), notes: of("n") };
}

/** Archives have the name of what they hold, or a plain one. */
export const archiveNameOf = (names: string[]) =>
  (names.length === 1
    ? names[0].replace(/\.[a-z0-9]{1,5}$/i, "")
    : t("Archive::file")
  )
    .replace(/[^\p{L}\p{N} _().,&'+-]+/gu, " ")
    .trim()
    .slice(0, 100) || "Archive";

/** Packs what was chosen into an archive beside it. */
export async function compress(
  workspace: string,
  items: DeskItem[],
  place: string | null,
) {
  const id = crypto.randomUUID();
  const of = (kind: DeskItem["kind"]) =>
    items.filter((item) => item.kind === kind).map((item) => item.id);
  const filename = archiveNameOf(items.map(({ name }) => name)) + ".zip";
  await request(base(workspace) + "/archives", {
    method: "POST",
    body: JSON.stringify({
      id,
      folder_id: place ?? (await deskFolder(workspace)),
      filename,
      files: of("file"),
      folders: of("folder"),
      notes: of("note"),
    }),
  });
  return { id, filename };
}

/** Unpacks an archive into a new folder beside it. */
export const unpack = (workspace: string, folder: string, id: string) =>
  request<{ folder_id: string; count: number; left: string[] }>(
    `${base(workspace)}/folders/${folder}/files/${id}/unpack`,
    { method: "POST" },
  );
/** Says what an archive held that this workspace does not keep. */
export const leftOut = (left: string[]) =>
  left.length === 0
    ? ""
    : left.length === 1
      ? t("Left out, because this kind isn’t accepted: {name}.", {
          name: left[0],
        })
      : t("{count} files were left out, because their kind isn’t accepted.", {
          count: left.length,
        });
