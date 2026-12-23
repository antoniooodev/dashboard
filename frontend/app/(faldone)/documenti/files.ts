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
}
export interface StoredFile {
  id: string;
  filename: string;
  size_bytes: number;
  file_revision: number;
  ready: boolean;
  trashed_at: string | null;
}

/** The sheet of a library file. Files of notes and tasks have none. */
export function fileSheet(downloadPath = "") {
  const match = /\/storage\/folders\/([^/]+)\/files\/([^/]+)$/.exec(
    downloadPath,
  );
  return match ? `file:${match[1]}/${match[2]}` : "";
}

export const acceptedFiles = ".txt,.md,.png,.pdf";
const sizeLimit = 2 * 1024 * 1024;

/** Says why the service would refuse a file, or returns nothing. */
export function fileProblem(file: File) {
  if (!/\.(txt|md|png|pdf)$/i.test(file.name))
    return "Si possono caricare solo file TXT, MD, PNG e PDF.";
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
