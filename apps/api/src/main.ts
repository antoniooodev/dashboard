import "reflect-metadata";
import { Module } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { json } from "express";
import type { Request, Response, NextFunction } from "express";
import { IdentityController, local, origin } from "./identity.js";
import { DashboardController } from "./dashboard.js";
import { CollaborationController } from "./collaboration.js";
import { NoteSharingController } from "./note-sharing.js";
import { WorkspaceTeamsController } from "./workspace-teams.js";
import {
  StorageFoldersController,
  StorageUsageController,
} from "./storage-folders.js";
import { FolderFilesController, AttachmentController } from "./attachments.js";
import { NotesController } from "./notes.js";
import { CalendarController } from "./calendar.js";
import { TaskLinksController } from "./task-links.js";
import { NotificationsController } from "./notifications.js";
import { pool } from "./database.js";

@Module({
  controllers: [
    IdentityController,
    DashboardController,
    TaskLinksController,
    NotificationsController,
    CollaborationController,
    CalendarController,
    NotesController,
    AttachmentController,
    FolderFilesController,
    StorageFoldersController,
    StorageUsageController,
    WorkspaceTeamsController,
    NoteSharingController,
  ],
})
class DashboardModule {}
if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required.");
if (
  !local &&
  (!origin.startsWith("https://") ||
    !process.env.OIDC_CLIENT_ID ||
    !process.env.OIDC_ISSUER)
) {
  throw new Error(
    "Configure HTTPS PUBLIC_ORIGIN and OIDC before starting the API.",
  );
}
const role = (
  await pool.query(
    "SELECT rolsuper,rolbypassrls,current_user AS role FROM pg_roles WHERE rolname=current_user",
  )
).rows[0];
if (role.role !== "dashboard_runtime" || role.rolsuper || role.rolbypassrls)
  throw new Error("Use the restricted dashboard_runtime database role.");
const app = await NestFactory.create(DashboardModule, {
  logger: ["error", "warn"],
});
app.setGlobalPrefix("api/v1");
app.use((req: Request, res: Response, next: NextFunction) => {
  res.setHeader("Cache-Control", "private, no-store");
  if (
    !["GET", "HEAD", "OPTIONS"].includes(req.method) &&
    req.headers.origin !== origin
  ) {
    res.status(403).json({ message: "Origin denied" });
    return;
  }
  next();
});
// Structured pages can include multibyte text and JSON node metadata.
const parseAttachmentBody = json({ limit: "3mb" });
app.use(
  [
    "/api/v1/workspaces/:workspace/notes/:page/attachments/:id",
    "/api/v1/workspaces/:workspace/storage/folders/:page/files/:id",
  ],
  (req: Request, res: Response, next: NextFunction) =>
    parseAttachmentBody(req, res, next),
);
const parseNoteBody = json({ limit: "512kb" });
app.use(
  "/api/v1/workspaces/:workspace/notes",
  (req: Request, res: Response, next: NextFunction) =>
    parseNoteBody(req, res, next),
);
await app.listen(Number(process.env.API_PORT || 4311), "127.0.0.1");
