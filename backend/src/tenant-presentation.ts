import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  Header,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Req,
} from "@nestjs/common";
import { randomBytes } from "node:crypto";
import { Resolver } from "node:dns/promises";
import type { Request } from "express";
import { transaction } from "./database.js";
import { origin } from "./identity.js";
import { inWorkspaceGovernance } from "./platform-workspaces.js";
import { expectedRevision } from "./workspace-scoped-roles.js";

const holdingSections = ["workspaces", "allocations", "planned_time"];
const resolver = new Resolver({ timeout: 1500, tries: 2 });
const syntheticResolver = process.env.LOCAL_CUSTOM_DOMAIN_DNS;
if (
  process.env.NODE_ENV !== "production" &&
  syntheticResolver &&
  /^127\.0\.0\.1:[1-9]\d{0,4}$/.test(syntheticResolver)
)
  resolver.setServers([syntheticResolver]);

function domainName(input: unknown) {
  if (typeof input !== "string" || input.length > 253)
    throw new BadRequestException("Invalid hostname");
  const host = input.toLowerCase();
  const labels = host.split(".");
  if (
    labels.length < 2 ||
    labels.some(
      (label) => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label),
    ) ||
    !/^[a-z][a-z0-9-]*[a-z0-9]$/.test(labels.at(-1)!) ||
    host === new URL(origin).hostname ||
    ["localhost", "local", "internal", "invalid"].includes(labels.at(-1)!)
  )
    throw new BadRequestException("Invalid hostname");
  return host;
}

@Controller()
export class TenantPresentationController {
  @Get("platform/holdings/:holding/dashboard-template") readHolding(
    @Req() req: Request,
    @Param("holding", ParseUUIDPipe) holding: string,
  ) {
    return inWorkspaceGovernance(req, async (db, token) => {
      const { rows } = await db.query(
        "SELECT read_holding_dashboard_template($1,$2) AS result",
        [holding, token],
      );
      return rows[0].result;
    });
  }

  @Put("platform/holdings/:holding/dashboard-template") saveHolding(
    @Req() req: Request,
    @Param("holding", ParseUUIDPipe) holding: string,
    @Body() input: { revision?: unknown; sections?: unknown } | null,
  ) {
    const revision = expectedRevision(input?.revision);
    const sections = input?.sections;
    if (
      !Array.isArray(sections) ||
      sections.length < 1 ||
      sections.length > holdingSections.length ||
      new Set(sections).size !== sections.length ||
      sections.some((section) => !holdingSections.includes(section))
    )
      throw new BadRequestException("Invalid holding dashboard sections");
    return inWorkspaceGovernance(req, async (db, token) => {
      const { rows } = await db.query(
        "SELECT save_holding_dashboard_template($1,$2,$3,$4) AS result",
        [holding, token, revision, sections],
      );
      return rows[0].result;
    });
  }

  @Get("platform/workspaces/:workspace/domain") readDomain(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
  ) {
    return inWorkspaceGovernance(req, async (db, token) => {
      const { rows } = await db.query(
        "SELECT read_workspace_domain($1,$2) AS domain",
        [workspace, token],
      );
      return rows[0].domain;
    });
  }

  @Put("platform/workspaces/:workspace/domain") saveDomain(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Body() input: { hostname?: unknown; revision?: unknown } | null,
  ) {
    const host = input?.hostname === null ? null : domainName(input?.hostname);
    const revision = expectedRevision(input?.revision);
    const challenge = host && randomBytes(32).toString("hex");
    return inWorkspaceGovernance(req, async (db, token) => {
      const { rows } = await db.query(
        "SELECT save_workspace_domain($1,$2,$3,$4,$5,false) AS domain",
        [workspace, token, revision, host, challenge],
      );
      return rows[0].domain;
    });
  }

  @Post("platform/workspaces/:workspace/domain/verify") async verifyDomain(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Body() input: { revision?: unknown } | null,
  ) {
    const revision = expectedRevision(input?.revision);
    const domain = (await this.readDomain(req, workspace)) as {
      revision: number;
      hostname: string | null;
      challenge: string | null;
    };
    if (revision !== domain.revision || !domain.hostname || !domain.challenge)
      throw new ConflictException();
    const records = await resolver
      .resolveTxt("_forma." + domain.hostname)
      .catch(() => []);
    if (
      !records.some(
        (record) => record.join("") === "forma-domain=" + domain.challenge,
      )
    )
      throw new ConflictException("Domain ownership could not be verified");
    return inWorkspaceGovernance(req, async (db, token) => {
      const { rows } = await db.query(
        "SELECT save_workspace_domain($1,$2,$3,$4,$5,true) AS domain",
        [workspace, token, revision, domain.hostname, domain.challenge],
      );
      return rows[0].domain;
    });
  }

  @Get("workspace-entry/:hostname")
  @Header("Cache-Control", "no-store")
  async resolveDomain(@Param("hostname") hostname: string) {
    if (process.env.CUSTOM_DOMAIN_ROUTING !== "1")
      throw new NotFoundException();
    const host = domainName(hostname);
    return transaction(async (db) => {
      const { rows } = await db.query(
        "SELECT resolve_workspace_domain($1) AS workspace_id",
        [host],
      );
      if (!rows[0].workspace_id) throw new NotFoundException();
      return rows[0];
    });
  }
}
