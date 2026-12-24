import { ApiError } from "../model";

/** Saves an API response as a file. A failure keeps its status for the reader. */
export async function download(path: string, name: string) {
  const response = await fetch("/api/v1/" + path, { cache: "no-store" });
  if (!response.ok) throw new ApiError(response.status);
  const url = URL.createObjectURL(await response.blob());
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
