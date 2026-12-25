import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  ParseUUIDPipe,
  Put,
  Query,
  Req,
} from "@nestjs/common";
import type { Request } from "express";
import type { PoolClient } from "pg";
import { digest, inWorkspace } from "./database.js";
import { session } from "./identity.js";
import {
  notificationEmailConfigured,
  notificationPushKey,
  notificationPushSubscription,
} from "./notification-providers.js";

function minute(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 0 &&
    value < 1440
  );
}

async function settings(db: PoolClient, workspace: string, token: string) {
  const {
    rows: [row],
  } = await db.query(
    `SELECT coalesce(c.email,false) AND $3::boolean AS email_available,
      coalesce(c.push,false) AND $4::text IS NOT NULL AS push_available,
      EXISTS(SELECT FROM notification_verified_addresses) AS verified_email,
      EXISTS(SELECT FROM notification_push_subscriptions b WHERE b.workspace_id=$1 AND b.session_digest=$2) AS push_enabled,
      coalesce(p.email_mode,'off') AS email_mode,p.quiet_start,p.quiet_end,coalesce(p.digest_at,480) AS digest_at
    FROM (SELECT $1::uuid AS workspace_id) w
    LEFT JOIN workspace_notification_channels c USING(workspace_id)
    LEFT JOIN notification_delivery_preferences p USING(workspace_id)`,
    [
      workspace,
      digest(token),
      notificationEmailConfigured,
      notificationPushKey,
    ],
  );
  return { ...row, push_key: row.push_available ? notificationPushKey : null };
}

@Controller("me/notifications/delivery")
export class NotificationDeliverySettingsController {
  @Get() get(
    @Req() req: Request,
    @Query("workspace", ParseUUIDPipe) workspace: string,
  ) {
    const token = session(req);
    return inWorkspace(
      token,
      workspace,
      "overview",
      (db) => settings(db, workspace, token),
      { recordActivity: false },
    );
  }

  @Put() save(
    @Req() req: Request,
    @Query("workspace", ParseUUIDPipe) workspace: string,
    @Body()
    body: {
      email_mode?: unknown;
      quiet_start?: unknown;
      quiet_end?: unknown;
      digest_at?: unknown;
    } | null,
  ) {
    if (
      !body ||
      (body.email_mode !== "off" &&
        body.email_mode !== "instant" &&
        body.email_mode !== "digest") ||
      !minute(body.digest_at) ||
      !(
        (body.quiet_start === null && body.quiet_end === null) ||
        (minute(body.quiet_start) &&
          minute(body.quiet_end) &&
          body.quiet_start !== body.quiet_end)
      )
    )
      throw new BadRequestException();
    const token = session(req);
    return inWorkspace(token, workspace, "overview", async (db, user) => {
      const current = await settings(db, workspace, token);
      if (
        body.email_mode !== "off" &&
        (!current.email_available || !current.verified_email)
      )
        throw new ForbiddenException();
      await db.query(
        `INSERT INTO notification_delivery_preferences(workspace_id,user_id,email_mode,quiet_start,quiet_end,digest_at)
         VALUES($1,$2,$3,$4,$5,$6)
         ON CONFLICT(workspace_id,user_id) DO UPDATE SET email_mode=excluded.email_mode,
           quiet_start=excluded.quiet_start,quiet_end=excluded.quiet_end,digest_at=excluded.digest_at,next_check=now(),failures=0,
           email_since=CASE WHEN notification_delivery_preferences.email_mode='off'
             AND excluded.email_mode<>'off' THEN clock_timestamp() ELSE notification_delivery_preferences.email_since END`,
        [
          workspace,
          user,
          body.email_mode,
          body.quiet_start,
          body.quiet_end,
          body.digest_at,
        ],
      );
      return settings(db, workspace, token);
    });
  }

  @Put("push") subscribe(
    @Req() req: Request,
    @Query("workspace", ParseUUIDPipe) workspace: string,
    @Body() body: unknown,
  ) {
    const subscription = notificationPushSubscription(body);
    if (!subscription) throw new BadRequestException();
    const token = session(req);
    return inWorkspace(token, workspace, "overview", async (db, user) => {
      const current = await settings(db, workspace, token);
      if (!current.push_available) throw new ForbiddenException();
      await db.query(
        `INSERT INTO notification_delivery_preferences(workspace_id,user_id) VALUES($1,$2)
         ON CONFLICT(workspace_id,user_id) DO UPDATE SET next_check=now(),failures=0`,
        [workspace, user],
      );
      await db.query(
        `INSERT INTO notification_push_subscriptions(workspace_id,user_id,session_digest,subscription)
         VALUES($1,$2,$3,$4)
         ON CONFLICT(workspace_id,user_id,session_digest) DO UPDATE SET subscription=excluded.subscription,
           subscribed_at=clock_timestamp() WHERE notification_push_subscriptions.subscription<>excluded.subscription`,
        [workspace, user, digest(token), subscription],
      );
      return settings(db, workspace, token);
    });
  }

  @Delete("push")
  @HttpCode(204)
  unsubscribe(
    @Req() req: Request,
    @Query("workspace", ParseUUIDPipe) workspace: string,
  ) {
    const token = session(req);
    return inWorkspace(token, workspace, "overview", async (db, user) => {
      await db.query(
        "SELECT 1 FROM notification_delivery_preferences WHERE workspace_id=$1 AND user_id=$2 FOR UPDATE",
        [workspace, user],
      );
      await db.query(
        "DELETE FROM notification_push_subscriptions WHERE workspace_id=$1 AND user_id=$2 AND session_digest=$3",
        [workspace, user, digest(token)],
      );
    });
  }
}
