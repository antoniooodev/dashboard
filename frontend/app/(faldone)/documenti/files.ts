export interface Folder {
  id: string;
  name: string;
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
  project = "Un progetto",
) {
  const readers =
    scope === "personal"
      ? "Solo tu"
      : scope === "project"
        ? project
        : "Tutto il workspace";
  return [
    readers,
    scope !== "personal" &&
      (access_mode === "edit"
        ? "gli altri caricano file"
        : "gli altri leggono"),
    classification === "confidential" && "riservata",
    classification === "restricted" && "ristretta",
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

export const acceptedFiles = ".txt,.md,.png,.pdf";
/** Notes and tasks do not accept Markdown files. */
export const acceptedAttachments = ".txt,.png,.pdf";
export const uploadMessages = {
  400: "File rifiutato: il contenuto non corrisponde al tipo, oppure l’antivirus l’ha bloccato.",
  413: "Lo spazio del workspace è finito.",
  503: "Il controllo antivirus non risponde. Riprova tra poco.",
};
const sizeLimit = 2 * 1024 * 1024;

/** Says why the service would refuse a file, or returns nothing. */
export function fileProblem(file: File, attachment = false) {
  if (!/\.(txt|md|png|pdf)$/i.test(file.name))
    return "Si possono caricare solo file TXT, MD, PNG e PDF.";
  if (attachment && /\.md$/i.test(file.name))
    return "Qui si possono caricare solo file TXT, PNG e PDF.";
  if (!file.size) return "Il file è vuoto.";
  if (file.size > sizeLimit) return "Il file supera 2 MB.";
  if (file.name.length > 120) return "Il nome supera 120 caratteri.";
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

const amount = new Intl.NumberFormat("it-IT", { maximumFractionDigits: 1 });
export function sizeLabel(bytes: number) {
  if (bytes < 1000) return bytes === 1 ? "1 byte" : bytes + " byte";
  return bytes < 1e6
    ? Math.round(bytes / 1000) + " kB"
    : amount.format(bytes / 1e6) + " MB";
}
