import { msg, numberFormat, t } from "../../text";
export interface Folder {
  id: string;
  name: string;
  parent_id: string | null;
  /** The folder of the files that lie on the desk itself. */
  desk: boolean;
  scope: "personal" | "project" | "workspace";
  project_id: string | null;
  access_mode: "read" | "edit";
  revision: number;
  classification: "internal" | "confidential" | "restricted";
  owned: boolean;
  writable: boolean;
}
export interface Directory {
  folders: Folder[];
  projects: { id: string; name: string }[];
  /** The reader looks after the space that files take. */
  canViewUsage: boolean;
  canManageQuota: boolean;
}
export interface StoredFile {
  id: string;
  filename: string;
  size_bytes: number;
  file_revision: number;
  /** Whether the search looks inside the file. */
  indexed?: boolean;
  ready: boolean;
  trashed_at: string | null;
}

/** Who sees a folder and what they do there, in words. */
export function folderFacts(
  { scope, access_mode, classification }: Folder,
  project = t("A project"),
) {
  const readers =
    scope === "personal"
      ? t("Only you")
      : scope === "project"
        ? project
        : t("The whole workspace");
  return [
    readers,
    scope !== "personal" &&
      (access_mode === "edit"
        ? t("others can upload files")
        : t("others can read")),
    classification === "confidential" && t("confidential"),
    classification === "restricted" && t("restricted"),
  ]
    .filter(Boolean)
    .join(", ");
}

/** The sheet of a library file, or of a file attached to a note or a task. */
export function fileSheet(downloadPath = "") {
  const library = /\/storage\/folders\/([^/]+)\/files\/([^/]+)$/.exec(
    downloadPath,
  );
  if (library) return `file:${library[1]}/${library[2]}`;
  const attached = /\/(note|task)s\/([^/]+)\/attachments\/([^/]+)$/.exec(
    downloadPath,
  );
  return attached ? `attachment:${attached.slice(1).join("/")}` : "";
}

const kinds = "txt|csv|png|jpe?g|pdf|docx|xlsx|pptx";
/** Notes, tasks and expenses do not accept Markdown files. */
const attachmentName = new RegExp(`\\.(${kinds})$`, "i");
const libraryName = new RegExp(`\\.(md|zip|${kinds})$`, "i");
export const acceptedAttachments =
  ".txt,.csv,.png,.jpg,.jpeg,.pdf,.docx,.xlsx,.pptx";
export const acceptedFiles = ".md,.zip," + acceptedAttachments;
export const isArchive = (filename: string) => /\.zip$/i.test(filename);
/** The search can look inside these. */
export const isSearchable = (filename: string) =>
  /\.(txt|md|csv|pdf|docx|xlsx|pptx)$/i.test(filename);
export const uploadMessages = {
  400: msg(
    "File refused: the content doesn’t match the type, or the antivirus blocked it.",
  ),
  413: msg("The workspace has no space left."),
  503: msg(
    "The antivirus check or the storage isn’t answering. Try again shortly.",
  ),
};
const megabyte = 1024 * 1024;

/** Says why the service would refuse a file, or returns nothing. */
export function fileProblem(file: File, attachment = false) {
  if (/\.(doc|xls|ppt|docm|xlsm|pptm)$/i.test(file.name))
    return t(
      "Old Office files and files with macros can’t be uploaded. Save the file as DOCX, XLSX or PPTX.",
    );
  if (!(attachment ? attachmentName : libraryName).test(file.name))
    return attachment
      ? t(
          "You can upload PDF, Word, Excel, PowerPoint, CSV, text, PNG and JPG files.",
        )
      : t(
          "You can upload PDF, Word, Excel, PowerPoint, CSV, text, PNG, JPG and ZIP files.",
        );
  if (!file.size) return t("The file is empty.");
  const size = attachment ? 2 : isArchive(file.name) ? 25 : 10;
  if (file.size > size * megabyte)
    return t("The file is larger than {size} MB.", { size });
  if (file.name.length > 120)
    return t("The name is longer than 120 characters.");
  return "";
}

/** Reads a file as the base64 text that the service expects. */
export function readFile(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1]);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

export function sizeLabel(bytes: number) {
  if (bytes < 1000)
    return bytes === 1 ? t("1 byte") : t("{bytes} bytes", { bytes });
  return bytes < 1e6
    ? t("{size} kB", { size: Math.round(bytes / 1000) })
    : t("{size} MB", {
        size: numberFormat({ maximumFractionDigits: 1 }).format(bytes / 1e6),
      });
}
