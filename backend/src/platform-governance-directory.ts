import {
  BadRequestException,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Query,
  Req,
} from "@nestjs/common";
import type { Request } from "express";
import {
  governanceNames,
  inWorkspaceGovernance,
} from "./platform-workspaces.js";

const pageSize = 50;
const auditCursor =
  /^((?:owner|defaults):[0-9]{10}|(?:delegation|offboarding-delegation|workspace-role):[0-9a-f]{64}|(?:workspace|holding|association):[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}:[0-9]{10})$/;

@Controller("platform/governance")
export class PlatformGovernanceDirectoryController {
  @Get("scopes/:kind") scopes(
    @Req() req: Request,
    @Param("kind") kind: string,
    @Query("q") search?: unknown,
    @Query("after", new ParseUUIDPipe({ optional: true })) after?: string,
  ) {
    if (
      (kind !== "workspace" && kind !== "holding") ||
      (search !== undefined &&
        (typeof search !== "string" ||
          search.length > 160 ||
          search.includes("\0") ||
          /\p{Surrogate}/u.test(search)))
    )
      throw new BadRequestException("Invalid scope search");
    return inWorkspaceGovernance(req, async (db, token) => {
      const { rows } = await db.query<{
        id: string;
        name: string;
        state: string;
      }>("SELECT * FROM list_platform_governance_scopes($1,$2,$3,$4)", [
        token,
        kind,
        typeof search === "string" ? search.trim() || null : null,
        after ?? null,
      ]);
      const items = rows.slice(0, pageSize);
      return { items, next: rows.length > pageSize ? items.at(-1)?.id : null };
    });
  }

  @Get("audit") audit(@Req() req: Request, @Query("after") after?: unknown) {
    if (
      after !== undefined &&
      (typeof after !== "string" || !auditCursor.test(after))
    )
      throw new BadRequestException("Invalid governance audit cursor");
    return inWorkspaceGovernance(req, async (db, token) => {
      const { rows } = await db.query<{
        event_key: string;
        actor_id: string | null;
        account_id: string | null;
        scope_id: string | null;
        offboarding_member_id: string | null;
      }>("SELECT * FROM read_platform_governance_audit($1,$2)", [
        token,
        after ?? null,
      ]);
      const page = rows.slice(0, pageSize);
      const names = await governanceNames(
        db,
        token,
        page.flatMap((event) => [
          event.actor_id,
          event.account_id,
          event.offboarding_member_id,
        ]),
        page.map(({ scope_id }) => scope_id),
      );
      const items = page.map(({ offboarding_member_id, ...event }) => ({
        ...event,
        actor_name: names.account(event.actor_id),
        account_name: names.account(event.account_id),
        scope_name: names.scope(event.scope_id),
        ...(offboarding_member_id && {
          offboarding_member_id,
          offboarding_member_name: names.account(offboarding_member_id),
        }),
      }));
      return {
        items,
        next: rows.length > pageSize ? items.at(-1)?.event_key : null,
      };
    });
  }
}
