import "reflect-metadata";
import { Module, RequestMethod } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { json, urlencoded } from "express";
import { providerLogoutPath } from "./oidc-logout.js";
import type { Request, Response, NextFunction } from "express";
import { IdentityController, local, origin } from "./identity.js";
import { PeopleController } from "./people.js";
import {
  desktopStandalone,
  desktopRequestAllowed,
} from "./desktop-standalone.js";
import { DashboardController } from "./dashboard.js";
import { ProjectsController } from "./projects.js";
import { ProjectPlanningController } from "./project-planning.js";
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
  ChatFileDownloadController,
  ExpenseReceiptsController,
  FolderFilesController,
  SharedFileDownloadController,
  AttachmentController,
  TaskFilesController,
} from "./attachments.js";
import { ArchivesController } from "./archives.js";
import { TransfersController } from "./transfers.js";
import { CallsController } from "./calls.js";
import { TaskCommentsController } from "./task-comments.js";
import { NoteCommentsController } from "./note-comments.js";
import { NotesController } from "./notes.js";
import { ExpensesController } from "./expenses.js";
import { WarehouseController } from "./warehouse-articles.js";
import { WarehouseCountsController } from "./warehouse-counts.js";
import { WarehouseMovementsController } from "./warehouse-movements.js";
import { WarehouseOrdersController } from "./warehouse-orders.js";
import { CalendarController } from "./calendar.js";
import {
  CalendarFeedsController,
  CalendarSubscriptionController,
} from "./calendar-feeds.js";
import { CalendarProviderSyncController } from "./calendar-provider-sync.js";
import { CalendarResourcesController } from "./calendar-resources.js";
import { CalendarPublisherAdministrationController } from "./calendar-publisher-administration.js";
import { TaskLinksController } from "./task-links.js";
import { TaskBoardController } from "./task-board.js";
import { TaskRelationshipsController } from "./task-relationships.js";
import { TaskWorkLogsController } from "./task-work-logs.js";
import { AttentionController } from "./attention.js";
import { DocumentsController } from "./documents.js";
import { DraftTemplatesController } from "./draft-templates.js";
import { TaskWorkflowController } from "./task-workflows.js";
import { NotificationDeliverySettingsController } from "./notification-delivery-settings.js";
import { NotificationsController } from "./notifications.js";
import { SearchController } from "./search.js";
import { DeskController } from "./desk.js";
import { SignalsController } from "./signals.js";
import { OperationalHealthController } from "./operational-health.js";
import {
  VaultIdentityContextController,
  vaultIdentityPath,
} from "./vault-identity-context.js";
import { PlatformWorkspacesController } from "./platform-workspaces.js";
import {
  ServiceWorkspaceStatusController,
  WorkspaceServiceCredentialsController,
} from "./workspace-service-credentials.js";
import { PlatformOwnershipController } from "./platform-ownership.js";
import { PlatformDelegationsController } from "./platform-delegations.js";
import { PlatformOverviewController } from "./platform-overview.js";
import { PlatformGovernanceDirectoryController } from "./platform-governance-directory.js";
import {
  AwaitingOperationsController,
  WorkspaceOperationsController,
} from "./workspace-operations.js";
import { TenantPresentationController } from "./tenant-presentation.js";
import { ProjectGuestsController } from "./project-guests.js";
import { WorkspaceScopedRolesController } from "./workspace-scoped-roles.js";
import { PlatformWorkspaceRolesController } from "./platform-workspace-roles.js";
import { PlatformWorkspaceDefaultsController } from "./platform-workspace-defaults.js";
import {
  PlatformCredentialResetsController,
  WorkspaceCredentialResetsController,
} from "./platform-credential-resets.js";
import {
  PlatformOffboardingDelegationsController,
  WorkspaceOffboardingController,
} from "./workspace-offboarding.js";
import { MeetingCollaborationController } from "./meeting-collaboration.js";
import {
  MeetingGuestAdministrationController,
  MeetingGuestSessionController,
} from "./meeting-guests.js";
import { PermanentMeetingRoomsController } from "./permanent-meeting-rooms.js";
import { MeetingRecordingsController } from "./meeting-recordings.js";
import { MeetingsController } from "./meetings.js";
import { attachMeetingSignal, validateMeetingSignal } from "./meeting-media.js";
import { pool } from "./database.js";
import { requireSession } from "./session-gate.js";

@Module({
  controllers: [
    IdentityController,
    PeopleController,
    OperationalHealthController,
    VaultIdentityContextController,
    PlatformWorkspacesController,
    WorkspaceServiceCredentialsController,
    ServiceWorkspaceStatusController,
    PlatformOwnershipController,
    PlatformDelegationsController,
    PlatformOverviewController,
    PlatformGovernanceDirectoryController,
    PlatformWorkspaceRolesController,
    WorkspaceScopedRolesController,
    ProjectGuestsController,
    TenantPresentationController,
    AwaitingOperationsController,
    WorkspaceOperationsController,
    PlatformWorkspaceDefaultsController,
    PlatformCredentialResetsController,
    WorkspaceCredentialResetsController,
    WorkspaceOffboardingController,
    PlatformOffboardingDelegationsController,
    DashboardController,
    ProjectsController,
    ProjectPlanningController,
    TaskLinksController,
    TaskBoardController,
    TaskRelationshipsController,
    TaskWorkLogsController,
    AttentionController,
    DocumentsController,
    DraftTemplatesController,
    TaskWorkflowController,
    TaskCommentsController,
    NoteCommentsController,
    TaskFilesController,
    NotificationsController,
    NotificationDeliverySettingsController,
    SearchController,
    CollaborationController,
    CalendarController,
    CalendarProviderSyncController,
    CalendarFeedsController,
    SignalsController,
    CalendarSubscriptionController,
    CalendarResourcesController,
    MeetingsController,
    MeetingRecordingsController,
    PermanentMeetingRoomsController,
    MeetingCollaborationController,
    MeetingGuestAdministrationController,
    MeetingGuestSessionController,
    CalendarPublisherAdministrationController,
    NotesController,
    ExpensesController,
    WarehouseController,
    WarehouseMovementsController,
    WarehouseOrdersController,
    WarehouseCountsController,
    ExpenseReceiptsController,
    AttachmentController,
    FolderFilesController,
    ChatFileDownloadController,
    SharedFileDownloadController,
    StorageFoldersController,
    DeskController,
    ArchivesController,
    TransfersController,
    CallsController,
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
  !desktopStandalone &&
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
// The answers do not say which software sends them.
app.getHttpAdapter().getInstance().disable("x-powered-by");
app.setGlobalPrefix("api/v1", {
  exclude: [
    { path: "internal/health/live", method: RequestMethod.ALL },
    { path: "internal/health/ready", method: RequestMethod.ALL },
    { path: "internal/vault/v1/identity", method: RequestMethod.POST },
  ],
});
app.use((req: Request, res: Response, next: NextFunction) => {
  // API responses are data or downloads, never documents to render.
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'none'; frame-ancestors 'none'",
  );
  res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
  res.setHeader("X-Content-Type-Options", "nosniff");
  if (!desktopRequestAllowed(req)) {
    res.status(403).json({ message: "Desktop instance denied" });
    return;
  }
  const providerLogout =
    req.method === "POST" &&
    req.path === providerLogoutPath &&
    req.headers.origin === undefined;
  const vaultIdentity =
    req.method === "POST" &&
    req.path === vaultIdentityPath &&
    req.headers.origin === undefined;
  if (
    !["GET", "HEAD", "OPTIONS"].includes(req.method) &&
    req.headers.origin !== origin &&
    !providerLogout &&
    !vaultIdentity
  ) {
    res.status(403).json({ message: "Origin denied" });
    return;
  }
  next();
});
app.use(requireSession);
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
    "/api/v1/workspaces/:workspace/finance/expenses/:page/receipts/:id",
  ],
  (req: Request, res: Response, next: NextFunction) =>
    parseAttachmentBody(req, res, next),
);
// An archive of 25 MB grows by a third on the way.
const parseLibraryBody = json({ limit: "35mb" });
app.use(
  "/api/v1/workspaces/:workspace/storage/folders/:page/files/:id",
  (req: Request, res: Response, next: NextFunction) =>
    parseLibraryBody(req, res, next),
);
const parseNoteBody = json({ limit: "512kb" });
app.use(
  "/api/v1/workspaces/:workspace/notes",
  (req: Request, res: Response, next: NextFunction) =>
    parseNoteBody(req, res, next),
);
const parseBoardLayout = json({ limit: "750kb" });
app.use(
  "/api/v1/workspaces/:workspace/board/layout",
  (req: Request, res: Response, next: NextFunction) =>
    parseBoardLayout(req, res, next),
);
const parseCalendarImport = json({ limit: "400kb" });
app.use(
  "/api/v1/workspaces/:workspace/calendar/import.ics",
  (req: Request, res: Response, next: NextFunction) =>
    parseCalendarImport(req, res, next),
);
const parseWarehouseImport = json({ limit: "1mb" });
app.use(
  "/api/v1/workspaces/:workspace/warehouse/import",
  (req: Request, res: Response, next: NextFunction) =>
    parseWarehouseImport(req, res, next),
);
app.use(validateMeetingSignal);
attachMeetingSignal(app.getHttpServer());
await app.listen(Number(process.env.API_PORT || 4311), "127.0.0.1");
