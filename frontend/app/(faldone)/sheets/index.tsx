"use client";

import dynamic from "next/dynamic";
import type { ProjectLook } from "../art";
import { AttachmentSheet } from "./attachment-sheet";
import { ClaimSheet } from "./claim-sheet";
import { EventEditSheet } from "./event-form";
import { EventSheet } from "./event-sheet";
import { ExpenseSheet } from "./expense-sheet";
import { FileSheet } from "./file-sheet";
import { NoteSheet } from "./note-sheet";
import { PersonSheet } from "./person-sheet";
import { ReceiptSheet } from "./receipt-sheet";
import { SendSheet } from "./send-sheet";
import { TaskEditSheet } from "./task-form";
import { TaskSheet } from "./task-sheet";
import { TransferSheet, TransfersSheet } from "./transfer-sheet";

/** The warehouse has many sheets, and most screens never open one. */
const WarehouseSheet = dynamic(() => import("../magazzino/sheets"));

/** Sheets that every Faldone screen can open. Notes take the look of their parent's project. */
export function ResourceSheet({
  kind,
  id,
  project,
  created = () => {},
}: {
  kind: string;
  id: string;
  project?: ProjectLook;
  /** Replaces a finished form of the warehouse with what it made. */
  created?: (sheet: string) => void;
}) {
  if (/^(article|stock)(-|$)/.test(kind))
    return <WarehouseSheet kind={kind} id={id} created={created} />;
  if (kind === "task") {
    const [task, panel] = id.split("/");
    return <TaskSheet id={task} panel={panel} />;
  }
  if (kind === "task-edit") return <TaskEditSheet id={id} />;
  if (kind === "attachment")
    return <AttachmentSheet key={id} id={id} project={project} />;
  if (kind === "receipt") return <ReceiptSheet key={id} id={id} />;
  if (kind === "event") return <EventSheet id={id} />;
  if (kind === "event-edit") return <EventEditSheet id={id} />;
  if (kind === "note") return <NoteSheet id={id} project={project} />;
  if (kind === "claim") return <ClaimSheet id={id} />;
  if (kind === "expense") return <ExpenseSheet id={id} />;
  if (kind === "person") return <PersonSheet id={id} />;
  if (kind === "send") return <SendSheet key={id} id={id} />;
  if (kind === "transfer") return <TransferSheet id={id} />;
  if (kind === "transfers") return <TransfersSheet />;
  if (kind === "file") {
    const [folder, file] = id.split("/");
    return <FileSheet key={id} folder={folder} id={file ?? ""} />;
  }
  return null;
}
