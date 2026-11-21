import "reflect-metadata";
import { Module } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { json, urlencoded } from "express";
import { providerLogoutPath } from "./oidc-logout.js";
import type { Request, Response, NextFunction } from "express";
import { IdentityController, local, origin } from "./identity.js";
import { DashboardController } from "./dashboard.js";
import { ProjectsController } from "./projects.js";
import { CollaborationController } from "./collaboration.js";
import { NoteSharingController } from "./note-sharing.js";
import { WorkspaceTeamsController } from "./workspace-teams.js";
import { MemberDirectoryController } from "./member-directory.js";
import { MembershipAuditController } from "./membership-audit.js";
import { WorkspaceSettingsAuditController } from "./workspace-settings-audit.js";
import { WorkspaceInvitationsController } from "./workspace-invitations.js";
import { WorkspaceModuleAdministrationController } from "./workspace-module-administration.js";
import { WorkspaceTimezoneAdministrationController } from "./workspace-timezone-administration.js";
import {
  StorageFoldersController,
  StorageUsageController,
} from "./storage-folders.js";
import { StorageQuotaController } from "./storage-quota.js";
import {
  FolderFilesController,
  AttachmentController,
  TaskFilesController,
} from "./attachments.js";
import { TaskCommentsController } from "./task-comments.js";
import { NotesController } from "./notes.js";
import { ExpensesController } from "./expenses.js";
import { CalendarController } from "./calendar.js";
import { CalendarPublisherAdministrationController } from "./calendar-publisher-administration.js";
import { TaskLinksController } from "./task-links.js";
import { NotificationsController } from "./notifications.js";
import { SearchController } from "./search.js";
import { pool } from "./database.js";

@Module({
  controllers: [
    IdentityController,
    DashboardController,
    ProjectsController,
    TaskLinksController,
    TaskCommentsController,
    TaskFilesController,
    NotificationsController,
    SearchController,
    CollaborationController,
    CalendarController,
    CalendarPublisherAdministrationController,
    NotesController,
    ExpensesController,
    AttachmentController,
    FolderFilesController,
    StorageFoldersController,
    StorageUsageController,
    StorageQuotaController,
    MemberDirectoryController,
    MembershipAuditController,
    WorkspaceSettingsAuditController,
    WorkspaceInvitationsController,
    WorkspaceModuleAdministrationController,
    WorkspaceTimezoneAdministrationController,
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
  const providerLogout =
    req.method === "POST" &&
    req.path === providerLogoutPath &&
    req.headers.origin === undefined;
  if (
    !["GET", "HEAD", "OPTIONS"].includes(req.method) &&
    req.headers.origin !== origin &&
    !providerLogout
  ) {
    res.status(403).json({ message: "Origin denied" });
    return;
  }
  next();
});
app.use(
  providerLogoutPath,
  urlencoded({ extended: false, limit: "12kb", parameterLimit: 16 }),
);
// Structured pages can include multibyte text and JSON node metadata.
const parseAttachmentBody = json({ limit: "3mb" });
app.use(
  [
    "/api/v1/workspaces/:workspace/notes/:page/attachments/:id",
    "/api/v1/workspaces/:workspace/tasks/:page/attachments/:id",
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
