import {
  Controller,
  Body,
  Put,
  BadRequestException,
  Delete,
  HttpCode,
  HttpException,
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
  ServiceUnavailableException,
} from "@nestjs/common";
import type { Request, Response } from "express";
import type { PoolClient } from "pg";
import { randomBytes } from "node:crypto";
import * as oidc from "openid-client";
import {
  currentUser,
  defaultTimeZone,
  digest,
  pool,
  transaction,
} from "./database.js";
import { createFixtures } from "./fixtures.js";
import { invitationEmail } from "./invitation-email.js";
import { invitationCode } from "./invitation-link.js";
import { isLanguage } from "./languages.js";
import { notificationEmailConfigured } from "./notification-providers.js";
import { providerClaim, verifyProviderLogout } from "./oidc-logout.js";
import { limitAuthFlow } from "./auth-flow-limits.js";
import { vaultPreviewUrl } from "./vault-preview.js";
import { desktopStandalone, desktopAccountId } from "./desktop-standalone.js";

export const origin = process.env.PUBLIC_ORIGIN || "http://127.0.0.1:3000";
export const local =
  process.env.DASHBOARD_LOCAL === "1" &&
  process.env.NODE_ENV !== "production" &&
  new URL(origin).hostname === "127.0.0.1";
const personalVaultPreview = vaultPreviewUrl(
  process.env.PERSONAL_VAULT_PREVIEW_ORIGIN,
  origin,
  local || desktopStandalone,
);
const secure = new URL(origin).protocol === "https:";
// On HTTPS the __Host- prefix makes browsers reject cookies that a sibling
// subdomain sets for the parent domain, so no other origin can plant a session.
const cookiePrefix = secure ? "__Host-" : "";
const sessionCookie = cookiePrefix + "forma_session";
const loginCookie = cookiePrefix + "forma_login";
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
export const session = (req: Request) => cookie(req, sessionCookie);
async function lockAccountSession(db: PoolClient, token: string) {
  if (!token) throw new UnauthorizedException();
  const {
    rows: [sessionOwner],
  } = await db.query<{ user_id: string }>(
    "SELECT user_id FROM sessions WHERE digest=$1",
    [digest(token)],
  );
  if (!sessionOwner) throw new UnauthorizedException();
  // Serialize revocations before authenticating and locking the current session.
  await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1,9064))", [
    sessionOwner.user_id,
  ]);
  const user = await currentUser(db, token);
  if (user.id !== sessionOwner.user_id) throw new UnauthorizedException();
  return user;
}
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
  membershipMfa: boolean,
  providerSid: string | null = null,
) {
  const token = randomBytes(32).toString("hex");
  await db.query("SELECT set_config('app.user_id',$1,true)", [user]);
  const family = browserFamily(req);
  const { rows } = await db.query(
    "SELECT sign_in_with_security_policy($1) AS hours",
    [family],
  );
  await db.query(
    "INSERT INTO sessions(digest,user_id,expires_at,browser_family,authenticated_at,membership_mfa,provider_sid_digest) VALUES($1,$2,now()+make_interval(hours => $7),$3,to_timestamp($4),$5,$6)",
    [
      digest(token),
      user,
      family,
      authTime,
      membershipMfa,
      providerSid,
      rows[0].hours,
    ],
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
const accountActionsEnabled =
  !local &&
  !desktopStandalone &&
  process.env.OIDC_ACCOUNT_ACTIONS === "keycloak";
const passkeyEnrollmentEnabled =
  accountActionsEnabled && process.env.OIDC_PASSKEY_ENROLLMENT === "keycloak";
const accountRecoveryEnabled =
  !local &&
  !desktopStandalone &&
  process.env.OIDC_ACCOUNT_RECOVERY === "keycloak";
const recoveryEmailChangeEnabled =
  accountActionsEnabled &&
  accountRecoveryEnabled &&
  process.env.OIDC_RECOVERY_EMAIL_CHANGE === "keycloak";
const providerLogoutEnabled =
  !local &&
  !desktopStandalone &&
  process.env.OIDC_BACKCHANNEL_LOGOUT === "keycloak";
const upstreamLogoutEnabled =
  !local && !desktopStandalone && process.env.OIDC_RP_LOGOUT === "keycloak";
const membershipMfaAcr = process.env.OIDC_MEMBERSHIP_MFA_ACR?.trim();
export const membershipAdminEnabled = local || Boolean(membershipMfaAcr);

async function upstreamLogoutUrl() {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const config = await Promise.race([
      configuration(),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), 3000);
      }),
    ]);
    if (!config) return null;
    const url = oidc.buildEndSessionUrl(config, {
      client_id: config.clientMetadata().client_id,
      post_logout_redirect_uri: new URL("/", origin).href,
    });
    const issuer = new URL(config.serverMetadata().issuer);
    return url.protocol === "https:" &&
      url.origin === issuer.origin &&
      url.pathname ===
        issuer.pathname.replace(/\/$/, "") + "/protocol/openid-connect/logout"
      ? url.href
      : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function startLogin(
  fresh: boolean,
  {
    accountAction,
    initiator,
    acr,
    invitation,
    recovery = false,
  }: {
    accountAction?:
      | "UPDATE_PASSWORD"
      | "CONFIGURE_TOTP"
      | "UPDATE_EMAIL"
      | "webauthn-register-passwordless";
    initiator?: string;
    acr?: string;
    invitation?: string;
    recovery?: boolean;
  } = {},
) {
  const config = await configuration();
  const verifier = oidc.randomPKCECodeVerifier(),
    state = oidc.randomState(),
    nonce = oidc.randomNonce();
  const url = oidc.buildAuthorizationUrl(config, {
    ...(fresh ? { max_age: "0", prompt: "login" } : {}),
    ...(accountAction && { kc_action: accountAction }),
    ...(acr && { acr_values: acr }),
    redirect_uri: callback,
    scope:
      invitation || notificationEmailConfigured
        ? "openid profile email"
        : "openid profile",
    response_type: "code",
    state,
    nonce,
    code_challenge: await oidc.calculatePKCECodeChallenge(verifier),
    code_challenge_method: "S256",
  });
  if (recovery) {
    if (
      url.origin !== new URL(process.env.OIDC_ISSUER!).origin ||
      !url.pathname.endsWith("/protocol/openid-connect/auth")
    )
      throw new ServiceUnavailableException("Account recovery unavailable");
    url.pathname = url.pathname.replace(/\/auth$/, "/forgot-credentials");
  }
  await pool.query(
    "INSERT INTO login_flows(digest,verifier,nonce,expires_at,fresh,initiator_digest,invitation_digest,recovery) VALUES($1,$2,$3,now()+interval '5 minutes',$4,$5,$6,$7)",
    [
      digest(state),
      verifier,
      nonce,
      fresh,
      initiator ?? null,
      invitation ?? null,
      recovery,
    ],
  );
  return { state, url };
}

/** Reads the secret of a link, or the short code that stands for it. */
async function invitationDigest(body: { token?: unknown } | undefined) {
  if (typeof body?.token !== "string") throw new BadRequestException();
  if (/^[0-9a-f]{64}$/.test(body.token)) return digest(body.token);
  if (!invitationCode.test(body.token)) throw new BadRequestException();
  const {
    rows: [{ link }],
  } = await pool.query<{ link: string | null }>(
    "SELECT workspace_invitation_of_code($1) AS link",
    [digest(body.token)],
  );
  if (!link) throw new ForbiddenException();
  return link;
}

@Controller()
export class IdentityController {
  @Get("auth/mode") mode() {
    return {
      local: local || desktopStandalone,
      canRecoverAccount: accountRecoveryEnabled,
    };
  }

  @Post("auth/local") async startLocal(
    @Req() req: Request,
    @Res() res: Response,
  ) {
    if (!local && !desktopStandalone) throw new NotFoundException();
    const token = await transaction(async (db) => {
      let user: string;
      if (desktopStandalone) {
        const { rows } = await db.query<{ id: string }>(
          "SELECT id FROM identities WHERE id=$1 AND issuer='forma-desktop' AND enabled",
          [desktopAccountId],
        );
        if (!rows[0]) throw new ForbiddenException();
        user = rows[0].id;
      } else {
        user = await createFixtures(db);
      }
      return issue(db, user, req, Math.floor(Date.now() / 1000), local);
    });
    res
      .cookie(sessionCookie, token, { ...cookieOptions, maxAge: 8 * 3600000 })
      .status(201)
      .end();
  }

  @Post("auth/local/confirm") async confirmFixture(
    @Req() req: Request,
    @Res() res: Response,
  ) {
    if (!local && !desktopStandalone) throw new NotFoundException();
    const token = await transaction(async (db) => {
      const old = session(req);
      const user = await currentUser(db, old);
      if (
        !(
          await db.query(
            "SELECT 1 FROM identities WHERE id=$1 AND enabled AND issuer=$2",
            [
              user.id,
              desktopStandalone ? "forma-desktop" : "local-development",
            ],
          )
        ).rowCount
      )
        throw new ForbiddenException();
      if (desktopStandalone && user.id !== desktopAccountId)
        throw new ForbiddenException();
      await db.query("DELETE FROM sessions WHERE digest=$1", [digest(old)]);
      return issue(db, user.id, req, Math.floor(Date.now() / 1000), local);
    });
    res
      .cookie(sessionCookie, token, { ...cookieOptions, maxAge: 8 * 3600000 })
      .status(204)
      .end();
  }

  @Get("auth/login") async login(
    @Req() req: Request,
    @Res() res: Response,
    @Query("fresh") fresh?: string,
    @Query("membership") membership?: string,
    @Query("bind") bind?: string,
  ) {
    if (local || desktopStandalone) throw new NotFoundException();
    await limitAuthFlow("login", req, res);
    if (bind === "1" && fresh !== "1") throw new BadRequestException();
    const token = session(req);
    if (bind === "1") await transaction((db) => currentUser(db, token, false));
    const { state, url } = await startLogin(fresh === "1", {
      acr: fresh === "1" && membership === "1" ? membershipMfaAcr : undefined,
      initiator: bind === "1" ? digest(token) : undefined,
    });
    res
      .cookie(loginCookie, state, { ...cookieOptions, maxAge: 300000 })
      .redirect(url.href);
  }

  @Get("auth/recovery") async recover(
    @Req() req: Request,
    @Res() res: Response,
  ) {
    if (!accountRecoveryEnabled) throw new NotFoundException();
    await limitAuthFlow("recovery", req, res);
    const { state, url } = await startLogin(true, { recovery: true });
    res
      .cookie(loginCookie, state, { ...cookieOptions, maxAge: 300000 })
      .redirect(url.href);
  }

  /** Who invites whom and where, for the holder of a link that still works. */
  @Post("auth/invitation/details")
  @HttpCode(200)
  async invitationDetails(
    @Req() req: Request,
    @Body() body: { token?: unknown },
    @Res({ passthrough: true }) res: Response,
  ) {
    await limitAuthFlow("invitation", req, res);
    const {
      rows: [{ card }],
    } = await pool.query("SELECT read_workspace_invitation_card($1) AS card", [
      await invitationDigest(body),
    ]);
    if (!card) throw new ForbiddenException();
    return card;
  }

  @Post("auth/invitation") async invitationLogin(
    @Req() req: Request,
    @Body() body: { token?: unknown },
    @Res({ passthrough: true }) res: Response,
  ) {
    if (desktopStandalone) throw new NotFoundException();
    await limitAuthFlow("invitation", req, res);
    const invitation = await invitationDigest(body);
    const {
      rows: [result],
    } = await pool.query(
      "SELECT can_start_workspace_invitation($1) AS allowed",
      [invitation],
    );
    if (!result.allowed) throw new ForbiddenException();
    if (local) {
      // Local development has no provider: the invitation makes the account.
      const token = await transaction(async (db) => {
        const {
          rows: [{ id }],
        } = await db.query<{ id: string | null }>(
          "SELECT accept_local_invitation($1) AS id",
          [invitation],
        );
        if (!id) throw new ForbiddenException();
        return issue(db, id, req, Math.floor(Date.now() / 1000), true);
      });
      res.cookie(sessionCookie, token, {
        ...cookieOptions,
        maxAge: 8 * 3600000,
      });
      return { authorizationUrl: "/" };
    }
    const { state, url } = await startLogin(true, { invitation });
    res.cookie(loginCookie, state, { ...cookieOptions, maxAge: 300000 });
    return { authorizationUrl: url.href };
  }

  @Get("auth/callback") async callback(
    @Req() req: Request,
    @Res() res: Response,
  ) {
    if (local || desktopStandalone) throw new NotFoundException();
    const state = cookie(req, loginCookie),
      url = new URL(req.originalUrl, origin);
    if (!state || state !== url.searchParams.get("state"))
      throw new UnauthorizedException();
    const previousSession = session(req);
    const previousDigest = digest(previousSession);
    const flow = (
      await pool.query(
        `DELETE FROM login_flows WHERE digest=$1 AND expires_at>now()
         AND (initiator_digest IS NULL OR initiator_digest=$2)
         RETURNING verifier,nonce,fresh,initiator_digest,invitation_digest,recovery`,
        [digest(state), previousDigest],
      )
    ).rows[0];
    if (!flow) throw new UnauthorizedException();
    if (flow.recovery) {
      res.clearCookie(loginCookie, cookieOptions).redirect("/");
      return;
    }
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
    const providerSid =
      providerLogoutEnabled && providerClaim(claims.sid)
        ? digest(claims.sid)
        : null;
    if (providerLogoutEnabled && !providerSid)
      throw new UnauthorizedException("Missing provider session");
    const token = await transaction(async (db) => {
      if (
        providerSid &&
        !(
          await db.query(
            "SELECT provider_session_can_start($1,$2,$3) AS allowed",
            [claims.iss, claims.sub, providerSid],
          )
        ).rows[0].allowed
      )
        throw new UnauthorizedException();
      let userId: string | null | undefined;
      if (flow.invitation_digest) {
        const email =
          claims.email_verified === true && invitationEmail(claims.email);
        if (!email) throw new ForbiddenException();
        const name =
          typeof claims.name === "string"
            ? claims.name.replaceAll("\0", "").trim().slice(0, 80)
            : "";
        userId = (
          await db
            .query("SELECT accept_workspace_invitation($1,$2,$3,$4,$5) AS id", [
              flow.invitation_digest,
              claims.iss,
              claims.sub,
              email,
              name || "New member",
            ])
            .catch((error: unknown) => {
              if (
                error instanceof Error &&
                "code" in error &&
                error.code === "PT429"
              )
                throw new ForbiddenException();
              throw error;
            })
        ).rows[0].id;
        // A verified recipient mismatch can commit an audit entry without an account session.
        if (!userId) return null;
      } else {
        userId = (
          await db.query("SELECT id FROM active_oidc_identity($1,$2)", [
            claims.iss,
            claims.sub,
          ])
        ).rows[0]?.id;
      }
      if (!userId) throw new ForbiddenException();
      if (notificationEmailConfigured) {
        const address =
          claims.email_verified === true && invitationEmail(claims.email);
        await db.query("SELECT set_config('app.user_id',$1,true)", [userId]);
        if (address) {
          await db.query(
            `INSERT INTO notification_verified_addresses(user_id,address) VALUES($1,$2)
             ON CONFLICT(user_id) DO UPDATE SET address=excluded.address`,
            [userId, address],
          );
        } else {
          await db.query(
            "DELETE FROM notification_verified_addresses WHERE user_id=$1",
            [userId],
          );
        }
      }
      if (flow.initiator_digest) {
        const rotated = await db.query(
          `DELETE FROM sessions WHERE digest=$1 AND user_id=$2
           AND expires_at>now() AND last_active_at>now()-interval '30 minutes'`,
          [previousDigest, userId],
        );
        if (!rotated.rowCount) throw new UnauthorizedException();
      }
      return issue(
        db,
        userId,
        req,
        typeof claims.auth_time === "number" ? claims.auth_time : null,
        Boolean(membershipMfaAcr && claims.acr === membershipMfaAcr),
        providerSid,
      );
    });
    if (!token) throw new ForbiddenException();
    res
      .clearCookie(loginCookie, cookieOptions)
      .cookie(sessionCookie, token, { ...cookieOptions, maxAge: 8 * 3600000 })
      .redirect("/");
  }

  @Post("auth/backchannel-logout") async backchannelLogout(
    @Req() req: Request,
    @Body() body: { logout_token?: unknown } | undefined,
    @Res() res: Response,
  ) {
    if (!providerLogoutEnabled) throw new NotFoundException();
    const token = body?.logout_token;
    if (
      !req.is("application/x-www-form-urlencoded") ||
      typeof token !== "string" ||
      token.length > 8192 ||
      !/^[\w-]+\.[\w-]+\.[\w-]+$/.test(token)
    ) {
      res.status(400).json({ error: "invalid_request" });
      return;
    }
    const config = await configuration().catch(() => {
      throw new ServiceUnavailableException("OIDC discovery unavailable");
    });
    const metadata = config.serverMetadata();
    const logout = await verifyProviderLogout(
      token,
      metadata.issuer,
      config.clientMetadata().client_id,
      metadata.jwks_uri,
    ).catch(() => {
      throw new ServiceUnavailableException("OIDC signing keys unavailable");
    });
    if (!logout) {
      res.status(400).json({ error: "invalid_request" });
      return;
    }
    await pool.query("SELECT end_provider_session($1,$2,$3)", [
      metadata.issuer,
      logout.principal,
      digest(logout.sid),
    ]);
    res.status(200).end();
  }

  @Get("me") me(@Req() req: Request) {
    return transaction(async (db) => {
      const token = session(req);
      const user = await currentUser(db, token);
      const result = await db.query(
        "SELECT w.id,w.name FROM workspaces w JOIN memberships m ON m.workspace_id=w.id WHERE m.user_id=$1 AND m.active AND w.active ORDER BY w.name DESC",
        [user.id],
      );
      const pref = (
        await db.query(
          `SELECT display_name,timezone,event_reminders,task_deadline_notices,language,avatar_color,version,
             calendar_notices,task_assignment_notices,finance_notices,event_reminder_minutes,
             CASE WHEN event_quiet_start IS NOT NULL THEN jsonb_build_object(
               'start',left(event_quiet_start::text,5),'end',left(event_quiet_end::text,5)) END AS event_quiet_hours
           FROM profile_preferences WHERE user_id=$1`,
          [user.id],
        )
      ).rows[0];
      const {
        rows: [picture],
      } = await db.query<{ photo_revision: number }>(
        "SELECT photo_revision FROM person_cards WHERE user_id=$1 AND photo IS NOT NULL",
        [user.id],
      );
      const platform = membershipAdminEnabled
        ? (
            await db.query<{
              workspaces: boolean;
              holdings: boolean;
              audit: boolean;
              recovery: boolean;
              reviews: boolean;
              ownership: "owner" | "nominee" | null;
              delegated: { id: string; name: string }[];
            }>(
              `SELECT has_platform_workspace_grant($1) AS workspaces,
                 has_platform_holding_grant($1) AS holdings,
                 has_platform_audit_grant($1) AS audit,
                 has_platform_recovery_grant($1) AS recovery,
                 has_workspace_operation_review_grant($1) AS reviews,
                 platform_ownership_access($1) AS ownership, list_my_super_admin_workspaces() AS delegated`,
              [digest(token)],
            )
          ).rows[0]
        : null;
      const {
        rows: [{ available: guestProjects }],
      } = await db.query(
        "SELECT jsonb_array_length(list_my_guest_projects())>0 AS available",
      );
      return {
        account_id: user.id,
        ...(picture && { photo: picture.photo_revision }),
        ...(guestProjects && { has_guest_projects: true }),
        name: pref?.display_name ?? user.name,
        timezone: pref?.timezone ?? defaultTimeZone,
        event_reminders: pref?.event_reminders ?? true,
        event_reminder_minutes: pref?.event_reminder_minutes ?? 15,
        event_quiet_hours: pref?.event_quiet_hours ?? null,
        task_deadline_notices: pref?.task_deadline_notices ?? true,
        calendar_notices: pref?.calendar_notices ?? true,
        task_assignment_notices: pref?.task_assignment_notices ?? true,
        finance_notices: pref?.finance_notices ?? true,
        language: pref?.language ?? "en",
        avatar_color: pref?.avatar_color ?? "violet",
        version: pref?.version ?? 0,
        workspaces: result.rows,
        ...(result.rowCount &&
          personalVaultPreview && {
            personal_vault_preview_url: personalVaultPreview,
          }),
        ...(platform?.workspaces && {
          can_manage_platform_workspaces: true,
        }),
        ...(platform?.holdings && { can_manage_platform_holdings: true }),
        ...(platform?.audit && { can_read_platform_audit: true }),
        ...(platform?.recovery && { can_read_platform_recovery: true }),
        ...(platform?.reviews && { can_review_platform_operations: true }),
        ...(platform?.delegated.length && {
          delegated_workspaces: platform.delegated,
        }),
        ...(platform?.ownership && {
          platform_ownership_role: platform.ownership,
        }),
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
      event_reminder_minutes?: unknown;
      event_quiet_hours?: { start?: unknown; end?: unknown } | null;
      task_deadline_notices?: unknown;
      calendar_notices?: unknown;
      task_assignment_notices?: unknown;
      finance_notices?: unknown;
      language?: unknown;
      avatar_color?: unknown;
      version?: number;
    },
  ) {
    if (
      typeof body?.name !== "string" ||
      !body.name.trim() ||
      body.name.trim().length > 80 ||
      body.name.includes("\0") ||
      typeof body.timezone !== "string" ||
      body.timezone.length > 80 ||
      (body.event_reminders !== undefined &&
        typeof body.event_reminders !== "boolean") ||
      (body.event_reminder_minutes !== undefined &&
        (typeof body.event_reminder_minutes !== "number" ||
          !Number.isInteger(body.event_reminder_minutes) ||
          body.event_reminder_minutes < 1 ||
          body.event_reminder_minutes > 1440)) ||
      (body.task_deadline_notices !== undefined &&
        typeof body.task_deadline_notices !== "boolean") ||
      (body.calendar_notices !== undefined &&
        typeof body.calendar_notices !== "boolean") ||
      (body.task_assignment_notices !== undefined &&
        typeof body.task_assignment_notices !== "boolean") ||
      (body.finance_notices !== undefined &&
        typeof body.finance_notices !== "boolean") ||
      (body.language !== undefined && !isLanguage(body.language)) ||
      (body.avatar_color !== undefined &&
        (typeof body.avatar_color !== "string" ||
          !["violet", "blue", "teal", "amber"].includes(body.avatar_color))) ||
      !Number.isSafeInteger(body.version) ||
      (body.version ?? -1) < 0 ||
      (body.version ?? 0) >= 2147483647
    )
      throw new BadRequestException();
    const quiet = body.event_quiet_hours;
    const time = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
    if (
      quiet != null &&
      (typeof quiet.start !== "string" ||
        typeof quiet.end !== "string" ||
        !time.test(quiet.start) ||
        !time.test(quiet.end) ||
        quiet.start === quiet.end)
    )
      throw new BadRequestException("Invalid quiet hours");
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
              `INSERT INTO profile_preferences(user_id,display_name,timezone,event_reminders,task_deadline_notices,
                   language,avatar_color,calendar_notices,task_assignment_notices,finance_notices,
                   event_reminder_minutes,event_quiet_start,event_quiet_end)
               VALUES($1,$2,$3,coalesce($4,true),coalesce($5,true),coalesce($6,'en'),coalesce($7,'violet'),
                   coalesce($8,true),coalesce($9,true),coalesce($10,true),coalesce($11,15),$12,$13)
               ON CONFLICT DO NOTHING RETURNING version,event_reminders,task_deadline_notices,language,avatar_color,
                   calendar_notices,task_assignment_notices,finance_notices,event_reminder_minutes,
                   CASE WHEN event_quiet_start IS NOT NULL THEN jsonb_build_object(
                     'start',left(event_quiet_start::text,5),'end',left(event_quiet_end::text,5)) END AS event_quiet_hours`,
              [
                user.id,
                name,
                timezone,
                body.event_reminders,
                body.task_deadline_notices,
                body.language,
                body.avatar_color,
                body.calendar_notices,
                body.task_assignment_notices,
                body.finance_notices,
                body.event_reminder_minutes,
                quiet?.start ?? null,
                quiet?.end ?? null,
              ],
            )
          : await db.query(
              `UPDATE profile_preferences
               SET display_name=$2,timezone=$3,event_reminders=coalesce($5,event_reminders),
                   task_deadline_notices=coalesce($6,task_deadline_notices),language=coalesce($7,language),
                   avatar_color=coalesce($8,avatar_color),calendar_notices=coalesce($9,calendar_notices),
                   task_assignment_notices=coalesce($10,task_assignment_notices),
                   finance_notices=coalesce($11,finance_notices),event_reminder_minutes=coalesce($12,event_reminder_minutes),
                   event_quiet_start=CASE WHEN $13 THEN $14::time ELSE event_quiet_start END,
                   event_quiet_end=CASE WHEN $13 THEN $15::time ELSE event_quiet_end END,version=version+1
               WHERE user_id=$1 AND version=$4
               RETURNING version,event_reminders,task_deadline_notices,language,avatar_color,
                   calendar_notices,task_assignment_notices,finance_notices,event_reminder_minutes,
                   CASE WHEN event_quiet_start IS NOT NULL THEN jsonb_build_object(
                     'start',left(event_quiet_start::text,5),'end',left(event_quiet_end::text,5)) END AS event_quiet_hours`,
              [
                user.id,
                name,
                timezone,
                version,
                body.event_reminders,
                body.task_deadline_notices,
                body.language,
                body.avatar_color,
                body.calendar_notices,
                body.task_assignment_notices,
                body.finance_notices,
                body.event_reminder_minutes,
                quiet !== undefined,
                quiet?.start ?? null,
                quiet?.end ?? null,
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
        canManageCredentials: accountActionsEnabled,
        ...(passkeyEnrollmentEnabled && { canEnrollPasskey: true }),
        ...(recoveryEmailChangeEnabled && { canChangeRecoveryEmail: true }),
        sessions: sessions.rows,
        events: events.rows,
        ...(selected && { selected }),
      };
    });
  }

  @Get("me/security/activity") securityActivity(@Req() req: Request) {
    const token = session(req);
    return transaction(async (db) => {
      const user = await currentUser(db, token);
      const { rows } = await db.query(
        `SELECT now()-interval '720 hours' AS starts_at,now() AS ends_at,
           (count(*) FILTER (WHERE kind='signed_in'))::int AS signed_in,
           (count(*) FILTER (WHERE kind='signed_out'))::int AS signed_out,
           (count(*) FILTER (WHERE kind='session_revoked'))::int AS session_revoked,
           nullif((count(*) FILTER (WHERE kind='new_browser'))::int,0) AS new_browser,
           nullif((count(*) FILTER (WHERE kind='sign_in_burst'))::int,0) AS sign_in_burst
         FROM account_events
         WHERE user_id=$1 AND occurred_at>=now()-interval '720 hours' AND occurred_at<now()`,
        [user.id],
      );
      const { new_browser, sign_in_burst, ...report } = rows[0];
      return {
        ...report,
        ...(new_browser && { new_browser }),
        ...(sign_in_burst && { sign_in_burst }),
      };
    });
  }

  @Get("me/security/policy") securityPolicy(@Req() req: Request) {
    return transaction(async (db) => {
      const user = await currentUser(db, session(req));
      const { rows } = await db.query(
        "SELECT revision,anomaly_notices,session_hours FROM account_security_policies WHERE user_id=$1",
        [user.id],
      );
      return (
        rows[0] ?? { revision: 0, anomaly_notices: false, session_hours: 8 }
      );
    });
  }

  @Put("me/security/policy") saveSecurityPolicy(
    @Req() req: Request,
    @Body()
    input: {
      revision?: unknown;
      anomaly_notices?: unknown;
      session_hours?: unknown;
    } | null,
  ) {
    const {
      revision,
      anomaly_notices: alerts,
      session_hours: hours,
    } = input ?? {};
    if (
      typeof revision !== "number" ||
      !Number.isInteger(revision) ||
      revision < 0 ||
      revision >= 2147483647 ||
      typeof alerts !== "boolean" ||
      typeof hours !== "number" ||
      ![2, 4, 8].includes(hours)
    )
      throw new BadRequestException("Invalid security policy");
    const token = session(req);
    return transaction(async (db) => {
      await currentUser(db, token, false);
      try {
        const { rows } = await db.query(
          "SELECT save_account_security_policy($1,$2,$3,$4) AS policy",
          [digest(token), revision, alerts, hours],
        );
        return rows[0].policy;
      } catch (error) {
        if (error instanceof Error && "code" in error) {
          if (error.code === "PT428")
            throw new HttpException("Recent authentication required", 428);
          if (error.code === "PT409") throw new ConflictException();
          if (error.code === "PT400") throw new BadRequestException();
        }
        throw error;
      }
    });
  }

  @Post("me/security/actions/:action") async credentialAction(
    @Req() req: Request,
    @Param("action") action: string,
    @Res({ passthrough: true }) res: Response,
  ) {
    if (
      !accountActionsEnabled ||
      (action === "recovery-email" && !recoveryEmailChangeEnabled) ||
      (action === "passkey" && !passkeyEnrollmentEnabled)
    )
      throw new NotFoundException();
    const token = session(req);
    await transaction((db) => currentUser(db, token));
    const actions = {
      password: "UPDATE_PASSWORD",
      authenticator: "CONFIGURE_TOTP",
      "recovery-email": "UPDATE_EMAIL",
      passkey: "webauthn-register-passwordless",
    } as const;
    const providerAction = Object.hasOwn(actions, action)
      ? actions[action as keyof typeof actions]
      : null;
    if (!providerAction) throw new BadRequestException();
    const { state, url } = await startLogin(true, {
      accountAction: providerAction,
      initiator: digest(token),
    });
    if (providerAction === "UPDATE_EMAIL" && notificationEmailConfigured) {
      // The provider confirms the new address outside the application callback.
      await transaction(async (db) => {
        const user = await currentUser(db, token, false);
        await db.query(
          "DELETE FROM notification_verified_addresses WHERE user_id=$1",
          [user.id],
        );
      });
    }
    res.cookie(loginCookie, state, { ...cookieOptions, maxAge: 300000 });
    return { authorizationUrl: url.href };
  }

  @Delete("me/sessions/:id")
  @HttpCode(204)
  async revoke(@Req() req: Request, @Param("id", ParseUUIDPipe) id: string) {
    const token = session(req);
    await transaction(async (db) => {
      const user = await lockAccountSession(db, token);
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

  @Post("me/sessions/revoke-others")
  @HttpCode(200)
  revokeOtherSessions(@Req() req: Request) {
    const token = session(req);
    return transaction(async (db) => {
      const user = await lockAccountSession(db, token);
      const activeDigest = digest(token);
      const confirmation = await db.query(
        `SELECT 1 FROM sessions WHERE digest=$1 AND user_id=$2
           AND authenticated_at BETWEEN now()-interval '10 minutes' AND now()`,
        [activeDigest, user.id],
      );
      if (!confirmation.rowCount)
        throw new HttpException("Recent authentication required", 428);
      const { rowCount } = await db.query(
        `DELETE FROM sessions WHERE user_id=$1 AND digest<>$2
          AND expires_at>now() AND last_active_at>now()-interval '30 minutes'`,
        [user.id, activeDigest],
      );
      if (rowCount)
        await db.query(
          "INSERT INTO account_events(user_id,kind) VALUES($1,'session_revoked')",
          [user.id],
        );
      return { revoked: rowCount ?? 0 };
    });
  }

  @Post("auth/logout") async logout(
    @Req() req: Request,
    @Body("provider") provider: unknown,
    @Res() res: Response,
  ) {
    const requestedLogin = cookie(req, loginCookie);
    const active = await transaction(async (db) => {
      if (requestedLogin)
        await db.query("DELETE FROM login_flows WHERE digest=$1", [
          digest(requestedLogin),
        ]);
      const {
        rows: [ended],
      } = await db.query(
        "DELETE FROM sessions WHERE digest=$1 RETURNING user_id,expires_at>now() AND last_active_at>now()-interval '30 minutes' AS active",
        [digest(session(req))],
      );
      if (!ended) return false;
      await db.query("SELECT set_config('app.user_id',$1,true)", [
        ended.user_id,
      ]);
      await db.query(
        "INSERT INTO account_events(user_id,kind) VALUES($1,'signed_out')",
        [ended.user_id],
      );
      return Boolean(ended.active);
    });
    res
      .clearCookie(sessionCookie, cookieOptions)
      .clearCookie(loginCookie, cookieOptions);
    if (active && upstreamLogoutEnabled && provider === true) {
      res.status(200).json({ providerLogoutUrl: await upstreamLogoutUrl() });
      return;
    }
    res.status(204).end();
  }
}
