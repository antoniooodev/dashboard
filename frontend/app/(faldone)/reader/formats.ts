/** What the reader does with a file, decided by its name. */
export type Format =
  "pdf" | "word" | "sheet" | "slides" | "image" | "text" | "table";

const formats: [RegExp, Format][] = [
  [/\.pdf$/i, "pdf"],
  [/\.docx$/i, "word"],
  [/\.xlsx$/i, "sheet"],
  [/\.pptx$/i, "slides"],
  [/\.(png|jpe?g)$/i, "image"],
  [/\.(txt|md)$/i, "text"],
  [/\.csv$/i, "table"],
];

export const formatOf = (filename: string): Format | null =>
  formats.find(([pattern]) => pattern.test(filename))?.[1] ?? null;

/** Presentations and pictures are for looking at. The others can change. */
export const isEditable = (format: Format | null) =>
  format !== null && format !== "slides" && format !== "image";

/** Text can be read out of these, when it is only drawn on them. */
export const isScannable = (format: Format | null) =>
  format === "pdf" || format === "image";
