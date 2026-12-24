"use client";

import { ClaimSheet } from "./claim-sheet";
import { EventEditSheet } from "./event-form";
import { EventSheet } from "./event-sheet";
import { ExpenseSheet } from "./expense-sheet";
import { FileSheet } from "./file-sheet";
import { NoteSheet } from "./note-sheet";
import { TaskSheet } from "./task-sheet";

/** Sheets that every Faldone screen can open. Notes take their parent's color. */
export function ResourceSheet({
  kind,
  id,
  color,
}: {
  kind: string;
  id: string;
  color: string;
}) {
  if (kind === "task") return <TaskSheet id={id} />;
  if (kind === "event") return <EventSheet id={id} />;
  if (kind === "event-edit") return <EventEditSheet id={id} />;
  if (kind === "note") return <NoteSheet id={id} color={color} />;
  if (kind === "claim") return <ClaimSheet id={id} />;
  if (kind === "expense") return <ExpenseSheet id={id} />;
  if (kind === "file") {
    const [folder, file] = id.split("/");
    return <FileSheet folder={folder} id={file ?? ""} />;
  }
  return null;
}
