import {
  BadRequestException,
  Controller,
  Delete,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  Res,
} from "@nestjs/common";
import { randomBytes } from "node:crypto";
import type { Request, Response } from "express";
import type { PoolClient } from "pg";
import {
  calendarAuthorization,
  calendarProviderConfig,
  calendarProviders,
  readProviderSnapshot,
  type CalendarProvider,
} from "./calendar-providers.js";
import { currentUser, digest, inWorkspace, transaction } from "./database.js";
import { origin, session } from "./identity.js";

function parseProvider(value: string): CalendarProvider {
  if (value === "google" || value === "microsoft") return value;
  throw new NotFoundException();
}

export async function visibleProviderEvents(
  db: PoolClient,
  workspace: string,
  start: string,
  end: string,
) {
  const providers = calendarProviders.filter((provider) =>
    calendarProviderConfig(provider, origin),
  );
  if (!providers.length) return [];
  const { rows } = await db.query(
    `WITH displayed AS (
       SELECT e.id,coalesce(nullif(e.title,''),'') AS title,
         coalesce(e.start_day,e.starts_at::date)::text AS event_day,
         coalesce(e.end_day,(e.ends_at-interval '1 microsecond')::date)::text AS last_day,
         e.starts_at,e.ends_at,e.time_zone,s.provider AS external_provider
       FROM calendar_provider_sources s CROSS JOIN LATERAL jsonb_to_recordset(s.events) AS e(
         id text,title text,start_day date,end_day date,starts_at timestamptz,ends_at timestamptz,time_zone text
       ) WHERE s.workspace_id=$1 AND s.user_id=app_user_id() AND s.provider=ANY($4::text[])
         AND s.synced_at IS NOT NULL AND s.access_epoch=calendar_provider_epoch($1)
     ) SELECT * FROM displayed WHERE event_day<=$3 AND last_day>=$2`,
    [workspace, start, end, providers],
  );
  return rows.map((row) => ({
    ...row,
    title:
      row.title ||
      (row.external_provider === "google"
        ? "Evento Google Calendar"
        : "Evento Outlook"),
    description: "",
    cancelled: false,
    can_edit: false,
    can_manage_participants: false,
    event_version: 0,
    visibility: "personal",
    project_id: null,
    response: null,
    version: null,
  }));
}

@Controller()
export class CalendarProviderSyncController {
  @Get("workspaces/:workspace/calendar/providers") sources(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
  ) {
    return inWorkspace(
      session(req),
      workspace,
      "calendar",
      async (db, user) => {
        const { rows } = await db.query(
          `SELECT provider,synced_at FROM calendar_provider_sources
         WHERE (workspace_id,user_id)=($1,$2) AND access_epoch=calendar_provider_epoch($1)`,
          [workspace, user],
        );
        return calendarProviders.map((provider) => ({
          provider,
          available: Boolean(calendarProviderConfig(provider, origin)),
          synced_at:
            rows.find((row) => row.provider === provider)?.synced_at ?? null,
        }));
      },
    );
  }

  @Post("workspaces/:workspace/calendar/providers/:provider/sync")
  @HttpCode(200)
  begin(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("provider") kind: string,
  ) {
    const provider = parseProvider(kind);
    const token = session(req);
    return inWorkspace(token, workspace, "calendar", async (db, user) => {
      const config = calendarProviderConfig(provider, origin);
      if (!config) throw new NotFoundException();
      const state = randomBytes(32).toString("base64url");
      await db.query(
        `INSERT INTO calendar_provider_sources AS existing(workspace_id,user_id,provider,access_epoch,flow_digest,flow_session,flow_expires_at)
         SELECT $1,$2,$3,calendar_provider_epoch($1),$4,id,now()+interval '5 minutes'
         FROM sessions WHERE user_id=$2 AND digest=$5
         ON CONFLICT(workspace_id,user_id,provider) DO UPDATE SET
           events=CASE WHEN existing.access_epoch=excluded.access_epoch THEN existing.events ELSE '[]'::jsonb END,
           synced_at=CASE WHEN existing.access_epoch=excluded.access_epoch THEN existing.synced_at END,
           access_epoch=excluded.access_epoch,flow_digest=excluded.flow_digest,flow_session=excluded.flow_session,
           flow_expires_at=excluded.flow_expires_at,flow_claimed=false`,
        [workspace, user, provider, digest(state), digest(token)],
      );
      return {
        authorization_url: calendarAuthorization(config, state, provider),
      };
    });
  }

  @Delete("workspaces/:workspace/calendar/providers/:provider")
  @HttpCode(204)
  disconnect(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("provider") kind: string,
  ) {
    const provider = parseProvider(kind);
    return inWorkspace(
      session(req),
      workspace,
      "calendar",
      async (db, user) => {
        await db.query(
          "DELETE FROM calendar_provider_sources WHERE (workspace_id,user_id,provider)=($1,$2,$3)",
          [workspace, user, provider],
        );
      },
    );
  }

  @Get("calendar/providers/:provider/callback")
  async callback(
    @Req() req: Request,
    @Res() res: Response,
    @Param("provider") kind: string,
    @Query("code") code: unknown,
    @Query("state") state: unknown,
    @Query("error") error: unknown,
  ) {
    res.set({
      "Referrer-Policy": "no-referrer",
      "Cache-Control": "private, no-store",
    });
    const provider = parseProvider(kind);
    const config = calendarProviderConfig(provider, origin);
    if (!config) throw new NotFoundException();
    if (typeof state !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(state))
      throw new BadRequestException();
    const token = session(req);
    const flowDigest = digest(state);
    const pending = await transaction(async (db) => {
      await currentUser(db, token, false);
      const {
        rows: [flow],
      } = await db.query<{ workspace_id: string; access_epoch: string }>(
        "SELECT * FROM claim_calendar_provider_source($1,$2,$3)",
        [digest(token), flowDigest, provider],
      );
      if (!flow)
        throw new BadRequestException("Calendar authorization expired");
      return flow;
    });
    const target = new URL("/", origin);
    target.searchParams.set("w", pending.workspace_id);
    let status = error === "access_denied" ? "cancelled" : "failed";
    if (
      !error &&
      typeof code === "string" &&
      code.length > 0 &&
      code.length <= 2048
    ) {
      try {
        const zone = await inWorkspace(
          token,
          pending.workspace_id,
          "calendar",
          async (db) => {
            const {
              rows: [profile],
            } = await db.query("SELECT current_setting('TimeZone') AS zone");
            return profile.zone as string;
          },
          { recordActivity: false },
        );
        const events = await readProviderSnapshot(
          provider,
          config,
          state,
          code,
          zone,
        );
        const updated = await inWorkspace(
          token,
          pending.workspace_id,
          "calendar",
          async (db, user) =>
            db.query(
              `UPDATE calendar_provider_sources SET events=$6::jsonb,synced_at=now(),flow_digest=NULL,
               flow_session=NULL,flow_expires_at=NULL,flow_claimed=false
             WHERE (workspace_id,user_id,provider,flow_digest,access_epoch)=($1,$2,$3,$4,$5)
               AND access_epoch=calendar_provider_epoch($1) AND flow_claimed AND flow_expires_at>now()`,
              [
                pending.workspace_id,
                user,
                provider,
                flowDigest,
                pending.access_epoch,
                JSON.stringify(events),
              ],
            ),
          { recordActivity: false },
        );
        if (updated.rowCount) status = "success";
      } catch {
        // A failed provider round leaves the previous complete snapshot in place.
      }
    }
    target.searchParams.set("calendar_sync", status);
    res.redirect(303, target.pathname + target.search);
  }
}
