import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  HttpException,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  Req,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from "@nestjs/common";
import type { Request } from "express";
import type { PoolClient } from "pg";
import { civilDay } from "./task-fields.js";
import { field, uuid } from "./creation.js";
import { currentUser, digest, transaction } from "./database.js";
import { membershipAdminEnabled, session } from "./identity.js";
import { attachmentContentType } from "./attachment-format.js";
import { scanAttachment } from "./attachments.js";

const states = new Set(["draft", "active", "suspended", "archived"]);
const pageSize = 50;

interface LifecycleRecord {
  id: string;
  name: string;
  state: "draft" | "active" | "suspended" | "archived";
  revision: number;
}

const commands = {
  workspace: {
    list: "SELECT list_platform_workspaces($1,$2) AS page",
    create: "SELECT * FROM create_platform_workspace($1,$2,$3)",
    change: "SELECT * FROM change_platform_workspace($1,$2,$3,$4,$5)",
  },
  holding: {
    list: "SELECT list_platform_holdings($1,$2) AS page",
    create: "SELECT * FROM create_platform_holding($1,$2,$3)",
    change: "SELECT * FROM change_platform_holding($1,$2,$3,$4,$5)",
  },
};
type Resource = keyof typeof commands;

/** Adds the current names to records that only the platform Owner reads. */
export async function governanceNames(
  db: PoolClient,
  token: string,
  accounts: (string | null | undefined)[],
  scopes: (string | null | undefined)[] = [],
) {
  const { rows } = await db.query<{
    names: Record<"accounts" | "scopes", Record<string, string>>;
  }>("SELECT name_governance_records($1,$2,$3) AS names", [
    token,
    accounts.filter(Boolean),
    scopes.filter(Boolean),
  ]);
  const { names } = rows[0];
  return {
    account: (id: string | null | undefined) =>
      (id && names.accounts[id]) || null,
    scope: (id: string | null | undefined) => (id && names.scopes[id]) || null,
  };
}

interface WorkspaceDescription {
  id: string;
  holding: { name: string | null } | null;
  members: number | null;
  member_limit: number | null;
  modules: string[] | null;
}

interface AuditScope {
  kind: Resource;
  id: string;
  name: string;
}

interface AuditRow {
  kind: "lifecycle" | "association";
  revision: number;
  occurred_at: Date;
  event: Record<string, string | null>;
}

interface RecoveryEvent {
  outcome: "passed" | "failed";
  occurred_at: string;
  backup_point_at: string | null;
}

interface RecoveryRow {
  id: string;
  name: string;
  backup: RecoveryEvent | null;
  restore_preflight: (RecoveryEvent & { objects_checked: boolean }) | null;
  last_successful_backup_point_at: Date | null;
}

function auditCursor(parts: (string | number)[]) {
  return Buffer.from(parts.join(":")).toString("base64url");
}

function readAuditCursor(after: unknown) {
  if (
    typeof after !== "string" ||
    after.length > 125 ||
    !/^[A-Za-z0-9_-]+$/.test(after)
  )
    throw new BadRequestException("Invalid audit cursor");
  const bytes = Buffer.from(after, "base64url");
  if (bytes.toString("base64url") !== after)
    throw new BadRequestException("Invalid audit cursor");
  return bytes.toString("utf8").split(":");
}

function workspaceName(body: unknown) {
  const name = field(body, "name", 120);
  if (/[\p{Cc}\p{Surrogate}]/u.test(name))
    throw new BadRequestException("Invalid workspace name");
  return name;
}

function workspaceCloneInput(
  req: Request,
  body: { name?: unknown; snapshot?: unknown; sections?: unknown } | null,
) {
  const name = workspaceName(body);
  const key = req.get("idempotency-key");
  const { snapshot, sections } = body ?? {};
  if (
    !key ||
    !uuid.test(key) ||
    typeof snapshot !== "string" ||
    !/^[0-9a-f]{64}$/.test(snapshot) ||
    (sections !== undefined &&
      (!Array.isArray(sections) ||
        sections.length < 1 ||
        sections.length > 4 ||
        new Set(sections).size !== sections.length ||
        !sections.every((section) =>
          ["modules", "timezone", "structure", "storage"].includes(section),
        )))
  )
    throw new BadRequestException("Invalid workspace clone configuration");
  return { name, key, snapshot, sections: sections ?? null };
}

export function inWorkspaceGovernance<T>(
  req: Request,
  action: (db: PoolClient, sessionDigest: string) => Promise<T>,
) {
  const token = session(req);
  return transaction(async (db) => {
    await currentUser(db, token, false);
    if (!membershipAdminEnabled) throw new ForbiddenException();
    try {
      return await action(db, digest(token));
    } catch (error) {
      if (error instanceof Error && "code" in error) {
        if (error.code === "42501") throw new ForbiddenException();
        if (error.code === "PT400") throw new BadRequestException();
        if (error.code === "PT404") throw new NotFoundException();
        if (error.code === "PT409") throw new ConflictException();
        if (error.code === "PT422") throw new UnprocessableEntityException();
        if (error.code === "PT428")
          throw new HttpException(
            "Recent multifactor authentication required",
            428,
          );
      }
      throw error;
    }
  });
}

@Controller("platform")
export class PlatformWorkspacesController {
  @Get("recovery") listRecovery(
    @Req() req: Request,
    @Query("after", new ParseUUIDPipe({ optional: true })) after?: string,
  ) {
    return inWorkspaceGovernance(req, async (db, token) => {
      const { rows } = await db.query<RecoveryRow>(
        "SELECT * FROM list_platform_recovery($1,$2)",
        [token, after ?? null],
      );
      const items = rows.slice(0, pageSize);
      return {
        items,
        next: rows.length > pageSize ? (items.at(-1)?.id ?? null) : null,
      };
    });
  }

  @Get("audit") listAuditScopes(
    @Req() req: Request,
    @Query("after") after?: unknown,
  ) {
    const [scope, kind, id, extra] =
      after === undefined ? [] : readAuditCursor(after);
    if (
      after !== undefined &&
      (scope !== "scope" ||
        (kind !== "workspace" && kind !== "holding") ||
        !uuid.test(id) ||
        extra !== undefined)
    )
      throw new BadRequestException("Invalid audit cursor");
    return inWorkspaceGovernance(req, async (db, token) => {
      const { rows } = await db.query<AuditScope>(
        "SELECT * FROM list_platform_audit_scopes($1,$2,$3)",
        [token, kind ?? null, id ?? null],
      );
      const items = rows.slice(0, pageSize);
      const last = items.at(-1);
      return {
        items,
        next:
          rows.length > pageSize && last
            ? auditCursor(["scope", last.kind, last.id])
            : null,
      };
    });
  }

  @Get("workspaces/:workspace/audit") readWorkspaceAudit(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Query("after") after?: unknown,
  ) {
    return this.readAudit("workspace", workspace, req, after);
  }

  @Get("holdings/:holding/audit") readHoldingAudit(
    @Req() req: Request,
    @Param("holding", ParseUUIDPipe) holding: string,
    @Query("after") after?: unknown,
  ) {
    return this.readAudit("holding", holding, req, after);
  }

  @Get("holdings/:holding/resource-report") readHoldingResourceReport(
    @Req() req: Request,
    @Param("holding", ParseUUIDPipe) holding: string,
    @Query("from") from: unknown,
    @Query("through") through: unknown,
  ) {
    const first = civilDay(from);
    const last = civilDay(through);
    return inWorkspaceGovernance(req, async (db, token) => {
      const { rows } = await db.query(
        "SELECT read_holding_resource_report($1,$2,$3,$4) AS report",
        [holding, token, first, last],
      );
      return rows[0].report;
    });
  }

  private readAudit(
    resource: Resource,
    id: string,
    req: Request,
    after?: unknown,
  ) {
    const [scope, scopeId, kind, revision, extra] =
      after === undefined ? [] : readAuditCursor(after);
    if (
      after !== undefined &&
      (scope !== resource ||
        scopeId !== id.toLowerCase() ||
        (kind !== "lifecycle" &&
          !(resource === "workspace" && kind === "association")) ||
        !/^[1-9][0-9]{0,9}$/.test(revision) ||
        Number(revision) > 2147483647 ||
        extra !== undefined)
    )
      throw new BadRequestException("Invalid audit cursor");
    return inWorkspaceGovernance(req, async (db, token) => {
      const { rows } = await db.query<AuditRow>(
        "SELECT * FROM read_platform_audit($1,$2,$3,$4,$5)",
        [resource, id, token, kind ?? null, revision ?? null],
      );
      const page = rows.slice(0, pageSize);
      const last = page.at(-1);
      return {
        items: page.map(({ event, ...row }) => ({ ...row, ...event })),
        next:
          rows.length > pageSize && last
            ? auditCursor([
                resource,
                id.toLowerCase(),
                last.kind,
                last.revision,
              ])
            : null,
      };
    });
  }

  @Get("workspaces") listWorkspaces(
    @Req() req: Request,
    @Query("after", new ParseUUIDPipe({ optional: true })) after?: string,
  ) {
    return this.list("workspace", req, after);
  }

  @Get("holdings") listHoldings(
    @Req() req: Request,
    @Query("after", new ParseUUIDPipe({ optional: true })) after?: string,
  ) {
    return this.list("holding", req, after);
  }

  private list(resource: Resource, req: Request, after?: string) {
    return inWorkspaceGovernance(req, async (db, token) => {
      const {
        rows: [{ page }],
      } = await db.query<{
        page: { can_create: boolean; items: LifecycleRecord[] };
      }>(commands[resource].list, [token, after ?? null]);
      const items = page.items.slice(0, pageSize);
      const { rows } = await db.query(
        "SELECT platform_ownership_access($1)='owner' AS allowed",
        [token],
      );
      const owner = rows[0].allowed;
      const details = new Map<string, Partial<WorkspaceDescription>>();
      if (resource === "workspace" && items.length) {
        const described = await db.query<WorkspaceDescription>(
          "SELECT * FROM describe_platform_workspaces($1,$2)",
          [token, items.map(({ id }) => id)],
        );
        for (const { id, holding, ...counts } of described.rows)
          details.set(id, { holding, ...(owner && counts) });
      }
      return {
        can_create: page.can_create,
        ...(owner && resource === "holding" && { can_report: true }),
        ...(owner &&
          resource === "workspace" && { can_manage_member_limits: true }),
        ...(owner &&
          resource === "workspace" &&
          page.can_create && { can_clone: true }),
        items: items.map((item) => ({ ...item, ...details.get(item.id) })),
        next: page.items.length > pageSize ? items.at(-1)!.id : null,
      };
    });
  }

  @Post("workspaces") createWorkspace(
    @Req() req: Request,
    @Body() body: unknown,
  ) {
    return this.create("workspace", req, body);
  }

  @Get("workspaces/:workspace/member-limit") readMemberLimit(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
  ) {
    return this.memberLimit(req, workspace, null, null);
  }

  @Get("workspaces/:workspace/branding") readBranding(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
  ) {
    return this.branding(req, workspace, null, null, null);
  }

  @Get("workspaces/:workspace/branding/logo") readLogo(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
  ) {
    return this.logo(req, workspace, null, null);
  }

  @Put("workspaces/:workspace/branding/logo") async changeLogo(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Body() input: { revision?: unknown; png?: unknown } | null,
  ) {
    const { revision, png } = input ?? {};
    if (
      typeof revision !== "number" ||
      !Number.isInteger(revision) ||
      revision < 0 ||
      revision >= 2147483647 ||
      (png !== null && (typeof png !== "string" || png.length > 87384))
    )
      throw new BadRequestException("Invalid workspace logo");
    let bytes: Buffer | null = null;
    if (png !== null) {
      await this.logo(req, workspace, null, null);
      bytes = Buffer.from(png, "base64");
      if (bytes.length > 65536 || bytes.toString("base64") !== png)
        throw new BadRequestException("Invalid workspace logo");
      attachmentContentType("logo.png", bytes);
      if (bytes.readUInt32BE(16) > 512 || bytes.readUInt32BE(20) > 512)
        throw new BadRequestException("Workspace logo exceeds 512 pixels");
      if (!process.env.CLAMAV_HOST || !process.env.CLAMAV_PORT)
        throw new ServiceUnavailableException("Scanner unavailable");
      await scanAttachment(bytes);
    }
    return this.logo(req, workspace, revision, bytes);
  }

  private logo(
    req: Request,
    workspace: string,
    revision: number | null,
    bytes: Buffer | null,
  ) {
    return inWorkspaceGovernance(req, async (db, token) => {
      const { rows } = await db.query(
        "SELECT manage_workspace_logo($1,$2,$3,$4) AS logo",
        [workspace, token, revision, bytes],
      );
      return rows[0].logo;
    });
  }

  @Put("workspaces/:workspace/branding") changeBranding(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Body()
    input: { revision?: unknown; palette?: unknown; monogram?: unknown } | null,
  ) {
    const { revision, palette, monogram } = input ?? {};
    if (
      typeof revision !== "number" ||
      !Number.isInteger(revision) ||
      revision < 0 ||
      revision > 2147483647 ||
      (palette !== null &&
        (typeof palette !== "string" ||
          !["iris", "blue", "teal"].includes(palette))) ||
      (monogram !== null &&
        (typeof monogram !== "string" || !/^[A-Z0-9]{1,3}$/.test(monogram)))
    )
      throw new BadRequestException("Invalid workspace branding");
    return this.branding(req, workspace, revision, palette, monogram);
  }

  private branding(
    req: Request,
    workspace: string,
    revision: number | null,
    palette: string | null,
    monogram: string | null,
  ) {
    return inWorkspaceGovernance(req, async (db, token) => {
      const { rows } = await db.query(
        "SELECT manage_workspace_branding($1,$2,$3,$4,$5) AS branding",
        [workspace, token, revision, palette, monogram],
      );
      return rows[0].branding;
    });
  }

  @Put("workspaces/:workspace/member-limit") changeMemberLimit(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Body() input: { revision?: unknown; member_limit?: unknown } | null,
  ) {
    const revision = input?.revision;
    const limit = input?.member_limit;
    if (
      typeof revision !== "number" ||
      !Number.isInteger(revision) ||
      revision < 0 ||
      revision > 2147483647 ||
      (limit !== null &&
        (typeof limit !== "number" ||
          !Number.isInteger(limit) ||
          limit < 1 ||
          limit > 2147483647))
    )
      throw new BadRequestException("Invalid workspace member limit");
    return this.memberLimit(req, workspace, revision, limit);
  }

  private memberLimit(
    req: Request,
    workspace: string,
    revision: number | null,
    limit: number | null,
  ) {
    return inWorkspaceGovernance(req, async (db, token) => {
      const { rows } = await db.query(
        "SELECT manage_workspace_member_limit($1,$2,$3,$4) AS capacity",
        [workspace, token, revision, limit],
      );
      return rows[0].capacity;
    });
  }

  @Get("workspaces/:workspace/clone") previewClone(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) source: string,
  ) {
    return inWorkspaceGovernance(req, async (db, token) => {
      const { rows } = await db.query(
        "SELECT preview_workspace_clone($1,$2) AS snapshot",
        [token, source],
      );
      return rows[0].snapshot;
    });
  }

  @Post("workspaces/:workspace/clone") cloneWorkspace(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) source: string,
    @Body()
    body: {
      name?: unknown;
      snapshot?: unknown;
      sections?: unknown;
      template_id?: unknown;
    } | null,
  ) {
    const { name, key, snapshot, sections } = workspaceCloneInput(req, body);
    const template = body?.template_id;
    if (
      template !== undefined &&
      (typeof template !== "string" ||
        !uuid.test(template) ||
        sections === null)
    )
      throw new BadRequestException("Invalid workspace template");
    return inWorkspaceGovernance(req, async (db, token) => {
      const {
        rows: [workspace],
      } = await db.query<LifecycleRecord>(
        "SELECT * FROM clone_platform_workspace($1,$2,$3,$4,$5,$6,$7)",
        [token, key, name, source, snapshot, sections, template ?? null],
      );
      return workspace;
    });
  }

  @Get("workspaces/:workspace/templates") listConfigurationTemplates(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) source: string,
  ) {
    return inWorkspaceGovernance(req, async (db, token) => {
      const { rows } = await db.query(
        "SELECT list_workspace_configuration_templates($1,$2) AS templates",
        [token, source],
      );
      return rows[0].templates;
    });
  }

  @Post("workspaces/:workspace/templates") saveConfigurationTemplate(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) source: string,
    @Body()
    body: { name?: unknown; snapshot?: unknown; sections?: unknown } | null,
  ) {
    const { name, key, snapshot, sections } = workspaceCloneInput(req, body);
    if (sections === null)
      throw new BadRequestException("Workspace template sections are required");
    return inWorkspaceGovernance(req, async (db, token) => {
      const { rows } = await db.query(
        "SELECT save_workspace_configuration_template($1,$2,$3,$4,$5,$6) AS id",
        [token, source, key, name, snapshot, sections],
      );
      return rows[0];
    });
  }

  @Delete("workspaces/:workspace/templates/:template")
  @HttpCode(204)
  retireConfigurationTemplate(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) source: string,
    @Param("template", ParseUUIDPipe) template: string,
  ) {
    return inWorkspaceGovernance(req, async (db, token) => {
      await db.query(
        "SELECT retire_workspace_configuration_template($1,$2,$3)",
        [token, source, template],
      );
    });
  }

  @Post("holdings") createHolding(@Req() req: Request, @Body() body: unknown) {
    return this.create("holding", req, body);
  }

  private create(resource: Resource, req: Request, body: unknown) {
    const name = workspaceName(body);
    const key = req.get("idempotency-key");
    if (!key || !uuid.test(key))
      throw new BadRequestException(
        "Workspace creation requires an idempotency key",
      );
    return inWorkspaceGovernance(req, async (db, token) => {
      const {
        rows: [workspace],
      } = await db.query<LifecycleRecord>(commands[resource].create, [
        token,
        key,
        name,
      ]);
      return workspace;
    });
  }

  @Put("workspaces/:workspace") changeWorkspace(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Body() body: { state?: unknown; revision?: unknown } | null,
  ) {
    return this.change("workspace", req, workspace, body);
  }

  @Put("holdings/:holding") changeHolding(
    @Req() req: Request,
    @Param("holding", ParseUUIDPipe) holding: string,
    @Body() body: { state?: unknown; revision?: unknown } | null,
  ) {
    return this.change("holding", req, holding, body);
  }

  private change(
    resource: Resource,
    req: Request,
    id: string,
    body: { state?: unknown; revision?: unknown } | null,
  ) {
    const name = workspaceName(body);
    const { state, revision } = body ?? {};
    if (
      typeof state !== "string" ||
      !states.has(state) ||
      typeof revision !== "number" ||
      !Number.isInteger(revision) ||
      revision < 1 ||
      revision > 2147483647
    )
      throw new BadRequestException("Invalid workspace state or revision");
    return inWorkspaceGovernance(req, async (db, token) => {
      const {
        rows: [changed],
      } = await db.query<LifecycleRecord>(commands[resource].change, [
        id,
        token,
        revision,
        name,
        state,
      ]);
      return changed;
    });
  }

  @Get("workspaces/:workspace/holding") readWorkspaceHolding(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
  ) {
    return inWorkspaceGovernance(req, async (db, token) => {
      const {
        rows: [{ link }],
      } = await db.query(
        "SELECT read_platform_workspace_holding($1,$2) AS link",
        [workspace, token],
      );
      return link;
    });
  }

  @Put("workspaces/:workspace/holding") changeWorkspaceHolding(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Body() body: { holding_id?: unknown; revision?: unknown } | null,
  ) {
    const { holding_id: holding, revision } = body ?? {};
    if (
      (holding !== null &&
        (typeof holding !== "string" || !uuid.test(holding))) ||
      typeof revision !== "number" ||
      !Number.isInteger(revision) ||
      revision < 0 ||
      revision > 2147483647
    )
      throw new BadRequestException("Invalid holding link");
    return inWorkspaceGovernance(req, async (db, token) => {
      const {
        rows: [{ link }],
      } = await db.query(
        "SELECT change_platform_workspace_holding($1,$2,$3,$4) AS link",
        [workspace, token, holding, revision],
      );
      return link;
    });
  }
}
