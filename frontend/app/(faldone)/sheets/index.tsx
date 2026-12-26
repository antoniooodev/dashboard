"use client";

import type { ProjectLook } from "../art";
import { AttachmentSheet } from "./attachment-sheet";
import { ClaimSheet } from "./claim-sheet";
import { EventEditSheet } from "./event-form";
import { EventSheet } from "./event-sheet";
import { ExpenseSheet } from "./expense-sheet";
import { FileSheet } from "./file-sheet";
import { NoteSheet } from "./note-sheet";
import { PersonSheet } from "./person-sheet";
import { TaskEditSheet } from "./task-form";
import { TaskSheet } from "./task-sheet";

/** Sheets that every Faldone screen can open. Notes take the look of their parent's project. */
export function ResourceSheet({
  kind,
  id,
  project,
}: {
  kind: string;
  id: string;
  project?: ProjectLook;
}) {
  if (kind === "task") {
    const [task, panel] = id.split("/");
    return <TaskSheet id={task} panel={panel} />;
  }
  if (kind === "task-edit") return <TaskEditSheet id={id} />;
  if (kind === "attachment")
    return <AttachmentSheet id={id} project={project} />;
  if (kind === "event") return <EventSheet id={id} />;
  if (kind === "event-edit") return <EventEditSheet id={id} />;
  if (kind === "note") return <NoteSheet id={id} project={project} />;
  if (kind === "claim") return <ClaimSheet id={id} />;
  if (kind === "expense") return <ExpenseSheet id={id} />;
  if (kind === "person") return <PersonSheet id={id} />;
  if (kind === "file") {
    const [folder, file] = id.split("/");
    return <FileSheet folder={folder} id={file ?? ""} />;
  }
  return null;
}
