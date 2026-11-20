import {
  Controller,
  Body,
  Put,
  BadRequestException,
  Delete,
  HttpCode,
  Param,
  ParseUUIDPipe,
  ConflictException,
  Get,
  Post,
  Req,
  Query,
  Res,
  ForbiddenException,
  UnauthorizedException,
  NotFoundException,
} from "@nestjs/common";
import type { Request, Response } from "express";
import type { PoolClient } from "pg";
import { randomBytes } from "node:crypto";
import * as oidc from "openid-client";
import { currentUser, digest, pool, transaction } from "./database.js";
import { createFixtures } from "./fixtures.js";

export const origin = process.env.PUBLIC_ORIGIN || "http://127.0.0.1:3000";
export const local =
  process.env.DASHBOARD_LOCAL === "1" &&
  process.env.NODE_ENV !== "production" &&
  new URL(origin).hostname === "127.0.0.1";
const secure = new URL(origin).protocol === "https:";
const cookieOptions = {
  httpOnly: true,
  secure,
  sameSite: "lax" as const,
  path: "/",
};
export function cookie(req: Request, name: string) {
  return (
    (req.headers.cookie || "")
      .split(";")
      .map((part) => part.trim())
      .find((part) => part.startsWith(name + "="))
      ?.slice(name.length + 1) || ""
  );
}
export const session = (req: Request) => cookie(req, "forma_session");
function browserFamily(req: Request) {
  const ua = req.get("user-agent") || "";
  for (const [pattern, name] of [
    [/Edg\//, "Edge"],
    [/Firefox\//, "Firefox"],
    [/Chrome\//, "Chrome"],
    [/Safari\//, "Safari"],
  ] as const) {
    if (pattern.test(ua)) return name;
  }
  return "Unknown";
}
async function issue(
  db: PoolClient,
  user: string,
  req: Request,
  authTime: number | null,
) {
  const token = randomBytes(32).toString("hex");
  await db.query("SELECT set_config('app.user_id',$1,true)", [user]);
  await db.query(
    "INSERT INTO sessions(digest,user_id,expires_at,browser_family,authenticated_at) VALUES($1,$2,now()+interval '8 hours',$3,to_timestamp($4))",
    [digest(token), user, browserFamily(req), authTime],
  );
  await db.query(
    "INSERT INTO account_events(user_id,kind) VALUES($1,'signed_in')",
    [user],
  );
  return token;
}
let provider: Promise<oidc.Configuration> | undefined;
function configuration() {
  provider ??= oidc
    .discovery(
      new URL(process.env.OIDC_ISSUER!),
      process.env.OIDC_CLIENT_ID!,
      process.env.OIDC_CLIENT_SECRET,
    )
    .catch((error) => {
      provider = undefined;
      throw error;
    });
  return provider;
}
const callback = origin + "/api/v1/auth/callback";

@Controller()
export class IdentityController {
  @Get("auth/mode") mode() {
    return { local };
  }

  @Post("auth/local") async startLocal(
    @Req() req: Request,
    @Res() res: Response,
  ) {
    if (!local) throw new NotFoundException();
    const token = await transaction(async (db) =>
      issue(db, await createFixtures(db), req, Math.floor(Date.now() / 1000)),
    );
    res
      .cookie("forma_session", token, { ...cookieOptions, maxAge: 8 * 3600000 })
      .status(201)
      .end();
  }

  @Post("auth/local/confirm") async confirmFixture(
    @Req() req: Request,
    @Res() res: Response,
  ) {
    if (!local) throw new NotFoundException();
    const token = await transaction(async (db) => {
      const old = session(req);
      const user = await currentUser(db, old);
      if (
        !(
          await db.query(
            "SELECT 1 FROM identities WHERE id=$1 AND issuer='local-development'",
            [user.id],
          )
        ).rowCount
      )
        throw new ForbiddenException();
      await db.query("DELETE FROM sessions WHERE digest=$1", [digest(old)]);
      return issue(db, user.id, req, Math.floor(Date.now() / 1000));
    });
    res
      .cookie("forma_session", token, { ...cookieOptions, maxAge: 8 * 3600000 })
      .status(204)
      .end();
  }

  @Get("auth/login") async login(
    @Res() res: Response,
    @Query("fresh") fresh?: string,
  ) {
    if (local) throw new NotFoundException();
    const config = await configuration();
    const verifier = oidc.randomPKCECodeVerifier(),
      state = oidc.randomState(),
      nonce = oidc.randomNonce();
    const url = oidc.buildAuthorizationUrl(config, {
      ...(fresh === "1" ? { max_age: "0", prompt: "login" } : {}),
      redirect_uri: callback,
      scope: "openid profile",
      response_type: "code",
      state,
      nonce,
      code_challenge: await oidc.calculatePKCECodeChallenge(verifier),
      code_challenge_method: "S256",
    });
    await pool.query(
      "INSERT INTO login_flows(digest,verifier,nonce,expires_at,fresh) VALUES($1,$2,$3,now()+interval '5 minutes',$4)",
      [digest(state), verifier, nonce, fresh === "1"],
    );
    res
      .cookie("forma_login", state, { ...cookieOptions, maxAge: 300000 })
      .redirect(url.href);
  }

  @Get("auth/callback") async callback(
    @Req() req: Request,
    @Res() res: Response,
  ) {
    if (local) throw new NotFoundException();
    const state = cookie(req, "forma_login"),
      url = new URL(req.originalUrl, origin);
    if (!state || state !== url.searchParams.get("state"))
      throw new UnauthorizedException();
    const flow = (
      await pool.query(
        "DELETE FROM login_flows WHERE digest=$1 AND expires_at>now() RETURNING verifier,nonce,fresh",
        [digest(state)],
      )
    ).rows[0];
    if (!flow) throw new UnauthorizedException();
    const config = await configuration();
    const tokens = await oidc
      .authorizationCodeGrant(config, url, {
        pkceCodeVerifier: flow.verifier,
        expectedState: state,
        expectedNonce: flow.nonce,
        idTokenExpected: true,
        ...(flow.fresh ? { maxAge: 300 } : {}),
      })
      .catch(() => {
        throw new UnauthorizedException();
      });
    const claims = tokens.claims();
    if (!claims) throw new UnauthorizedException();
    const token = await transaction(async (db) => {
      const user = (
        await db.query("SELECT id FROM active_oidc_identity($1,$2)", [
          claims.iss,
          claims.sub,
        ])
      ).rows[0];
      if (!user) throw new ForbiddenException();
      return issue(
        db,
        user.id,
        req,
        typeof claims.auth_time === "number" ? claims.auth_time : null,
      );
    });
    res
      .clearCookie("forma_login", cookieOptions)
      .cookie("forma_session", token, { ...cookieOptions, maxAge: 8 * 3600000 })
      .redirect("/");
  }

  @Get("me") me(@Req() req: Request) {
    return transaction(async (db) => {
      const user = await currentUser(db, session(req));
      const result = await db.query(
        "SELECT w.id,w.name FROM workspaces w JOIN memberships m ON m.workspace_id=w.id WHERE m.user_id=$1 AND m.active AND w.active ORDER BY w.name DESC",
        [user.id],
      );
      const pref = (
        await db.query(
          "SELECT display_name,timezone,event_reminders,task_deadline_notices,version FROM profile_preferences WHERE user_id=$1",
          [user.id],
        )
      ).rows[0];
      return {
        name: pref?.display_name ?? user.name,
        timezone: pref?.timezone ?? "UTC",
        event_reminders: pref?.event_reminders ?? true,
        task_deadline_notices: pref?.task_deadline_notices ?? true,
        version: pref?.version ?? 0,
        workspaces: result.rows,
      };
    });
  }

  @Put("me/profile") updateProfile(
    @Req() req: Request,
    @Body()
    body: {
      name?: unknown;
      timezone?: unknown;
      event_reminders?: unknown;
      task_deadline_notices?: unknown;
      version?: number;
    },
  ) {
    if (
      typeof body?.name !== "string" ||
      !body.name.trim() ||
      body.name.trim().length > 80 ||
      typeof body.timezone !== "string" ||
      body.timezone.length > 80 ||
      (body.event_reminders !== undefined &&
        typeof body.event_reminders !== "boolean") ||
      (body.task_deadline_notices !== undefined &&
        typeof body.task_deadline_notices !== "boolean") ||
      !Number.isSafeInteger(body.version) ||
      (body.version ?? -1) < 0
    )
      throw new BadRequestException();
    const name = body.name.trim(),
      timezone = body.timezone,
      version = body.version;
    try {
      new Intl.DateTimeFormat("en", { timeZone: timezone });
    } catch {
      throw new BadRequestException();
    }
    return transaction(async (db) => {
      const user = await currentUser(db, session(req));
      if (
        !(
          await db.query("SELECT 1 FROM pg_timezone_names WHERE name=$1", [
            timezone,
          ])
        ).rowCount
      )
        throw new BadRequestException();
      const result =
        version === 0
          ? await db.query(
              "INSERT INTO profile_preferences(user_id,display_name,timezone,event_reminders,task_deadline_notices) VALUES($1,$2,$3,coalesce($4,true),coalesce($5,true)) ON CONFLICT DO NOTHING RETURNING version,event_reminders,task_deadline_notices",
              [
                user.id,
                name,
                timezone,
                body.event_reminders,
                body.task_deadline_notices,
              ],
            )
          : await db.query(
              "UPDATE profile_preferences SET display_name=$2,timezone=$3,event_reminders=coalesce($5,event_reminders),task_deadline_notices=coalesce($6,task_deadline_notices),version=version+1 WHERE user_id=$1 AND version=$4 RETURNING version,event_reminders,task_deadline_notices",
              [
                user.id,
                name,
                timezone,
                version,
                body.event_reminders,
                body.task_deadline_notices,
              ],
            );
      if (!result.rowCount) throw new ConflictException();
      return { name, timezone, ...result.rows[0] };
    });
  }

  @Get("me/security") security(
    @Req() req: Request,
    @Query("notice", new ParseUUIDPipe({ optional: true })) notice?: string,
  ) {
    const token = session(req);
    return transaction(async (db) => {
      const user = await currentUser(db, token);
      const sessions = await db.query(
        "SELECT id,browser_family,created_at,least(expires_at,last_active_at+interval '30 minutes') AS expires_at,digest=$2 AS current FROM sessions WHERE user_id=$1 AND expires_at>now() AND last_active_at>now()-interval '30 minutes' ORDER BY current DESC,created_at DESC",
        [user.id, digest(token)],
      );
      const events = await db.query(
        "SELECT id,kind,occurred_at FROM account_events WHERE user_id=$1 ORDER BY occurred_at DESC,id DESC LIMIT 20",
        [user.id],
      );
      const selected = notice
        ? (
            await db.query(
              "SELECT id,kind,occurred_at FROM account_events WHERE user_id=$1 AND notice_id=$2",
              [user.id, notice],
            )
          ).rows[0]
        : undefined;
      if (notice && !selected) throw new NotFoundException();
      return {
        sessions: sessions.rows,
        events: events.rows,
        ...(selected && { selected }),
      };
    });
  }

  @Delete("me/sessions/:id")
  @HttpCode(204)
  async revoke(@Req() req: Request, @Param("id", ParseUUIDPipe) id: string) {
    const token = session(req);
    await transaction(async (db) => {
      const user = await currentUser(db, token);
      const result = await db.query(
        "DELETE FROM sessions WHERE id=$1 AND user_id=$2 AND digest<>$3 AND expires_at>now() RETURNING id",
        [id, user.id, digest(token)],
      );
      if (!result.rowCount) {
        if (
          (
            await db.query("SELECT 1 FROM sessions WHERE id=$1 AND digest=$2", [
              id,
              digest(token),
            ])
          ).rowCount
        )
          throw new ConflictException();
        throw new NotFoundException();
      }
      await db.query(
        "INSERT INTO account_events(user_id,kind) VALUES($1,'session_revoked')",
        [user.id],
      );
    });
  }

  @Post("auth/logout") async logout(@Req() req: Request, @Res() res: Response) {
    await transaction(async (db) => {
      const {
        rows: [ended],
      } = await db.query(
        "DELETE FROM sessions WHERE digest=$1 RETURNING user_id",
        [digest(session(req))],
      );
      if (!ended) return;
      await db.query("SELECT set_config('app.user_id',$1,true)", [
        ended.user_id,
      ]);
      await db.query(
        "INSERT INTO account_events(user_id,kind) VALUES($1,'signed_out')",
        [ended.user_id],
      );
    });
    res.clearCookie("forma_session", cookieOptions).status(204).end();
  }
}
