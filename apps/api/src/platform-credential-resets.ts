import {
  BadRequestException,
  Body,
  Controller,
  Get,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
} from "@nestjs/common";
import type { Request } from "express";
import type { PoolClient } from "pg";
import { uuid } from "./creation.js";
import { transaction } from "./database.js";
import { local } from "./identity.js";
import { inWorkspaceGovernance } from "./platform-workspaces.js";

type Delivery = "accepted" | "rejected" | "delivery_unknown";
type Receipt = {
  attempt_id: string | null;
  initiating_actor: string | null;
  subject: string | null;
  status: Delivery | "sending";
};

function assistedResetConfiguration() {
  if (local || process.env.OIDC_ASSISTED_PASSWORD_RESET !== "keycloak")
    return null;
  const issuer = process.env.OIDC_ISSUER ?? "";
  const url = URL.parse(issuer);
  const client = process.env.OIDC_ASSISTED_RESET_CLIENT_ID;
  const secret = process.env.OIDC_ASSISTED_RESET_CLIENT_SECRET;
  const realm = url?.pathname.match(
    /^((?:\/[A-Za-z0-9_-]+)*)\/realms\/([A-Za-z0-9_-]+)$/,
  );
  if (
    !url ||
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !realm ||
    !client ||
    !secret ||
    client === process.env.OIDC_CLIENT_ID
  ) {
    throw new Error("Invalid assisted Keycloak password reset configuration");
  }
  return {
    issuer,
    client,
    secret,
    tokenEndpoint: url.origin + url.pathname + "/protocol/openid-connect/token",
    usersEndpoint:
      url.origin + realm[1] + "/admin/realms/" + realm[2] + "/users/",
  };
}

const configuration = assistedResetConfiguration();
export const assistedResetEnabled = Boolean(configuration);
const providerRequest = { redirect: "error", cache: "no-store" } as const;
const providerTimeout = 5_000;

async function lookupResetAccount(
  settings: NonNullable<typeof configuration>,
  subject: string,
) {
  const tokenResponse = await fetch(settings.tokenEndpoint, {
    ...providerRequest,
    method: "POST",
    body: new URLSearchParams({
      grant_type: "client_credentials",
      client_id: settings.client,
      client_secret: settings.secret,
    }),
    signal: AbortSignal.timeout(providerTimeout),
  });
  if (!tokenResponse.ok) return null;
  const token = (await tokenResponse.json())?.access_token;
  if (
    typeof token !== "string" ||
    token.length > 32_768 ||
    !/^[A-Za-z0-9._~-]+$/.test(token)
  )
    return null;
  const url = settings.usersEndpoint + encodeURIComponent(subject);
  const profileResponse = await fetch(url, {
    ...providerRequest,
    headers: { Authorization: "Bearer " + token },
    signal: AbortSignal.timeout(providerTimeout),
  });
  if (!profileResponse.ok) return null;
  const profile = await profileResponse.json();
  return profile?.id === subject &&
    profile.enabled === true &&
    profile.emailVerified === true &&
    typeof profile.email === "string" &&
    profile.email.length > 0
    ? { url, token }
    : null;
}

async function sendPasswordAction({
  url,
  token,
}: NonNullable<
  Awaited<ReturnType<typeof lookupResetAccount>>
>): Promise<Delivery> {
  try {
    const response = await fetch(url + "/execute-actions-email?lifespan=900", {
      ...providerRequest,
      method: "PUT",
      headers: {
        Authorization: "Bearer " + token,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(["UPDATE_PASSWORD"]),
      signal: AbortSignal.timeout(providerTimeout),
    });
    if (response.status === 204) return "accepted";
    if ([400, 401, 403, 404].includes(response.status)) return "rejected";
    return "delivery_unknown";
  } catch {
    return "delivery_unknown";
  }
}

async function recordOutcome(
  db: PoolClient,
  attempt: string,
  actor: string,
  status: Delivery,
) {
  await db.query("SELECT complete_credential_reset($1,$2,$3)", [
    attempt,
    actor,
    status,
  ]);
}

async function credentialReset(
  req: Request,
  workspace: string | null,
  account: string,
  body: unknown,
) {
  const provider = configuration;
  if (!provider) throw new NotFoundException();
  const key = req.get("idempotency-key");
  if (
    !key ||
    !uuid.test(key) ||
    (body != null &&
      (typeof body !== "object" ||
        Array.isArray(body) ||
        Object.keys(body).length > 0))
  ) {
    throw new BadRequestException("Invalid credential reset request");
  }
  const receipt = await inWorkspaceGovernance(
    req,
    async (db, sessionDigest) => {
      const { rows } = await db.query<Receipt>(
        "SELECT * FROM reserve_credential_reset($1,$2,$3,$4,$5)",
        [sessionDigest, workspace, account, provider.issuer, key],
      );
      return rows[0];
    },
  );
  const { attempt_id: attempt, initiating_actor: actor, subject } = receipt;
  if (!attempt || !actor || !subject) return { status: receipt.status };

  // The committed reservation prevents a second submission even if the request process is lost.
  let dispatchStarted = false;
  const providerAccount = await lookupResetAccount(provider, subject).catch(
    () => null,
  );
  if (providerAccount) {
    try {
      return await inWorkspaceGovernance(req, async (db, sessionDigest) => {
        await db.query(
          "SELECT authorize_credential_reset_dispatch($1,$2,$3,$4)",
          [sessionDigest, attempt, provider.issuer, subject],
        );
        dispatchStarted = true;
        const status = await sendPasswordAction(providerAccount);
        await recordOutcome(db, attempt, actor, status);
        return { status };
      });
    } catch {
      // An error after starting the mail action leaves delivery uncertain.
    }
  }
  const status = dispatchStarted ? "delivery_unknown" : "rejected";
  await transaction((db) => recordOutcome(db, attempt, actor, status)).catch(
    () => {},
  );
  return { status };
}

@Controller("platform/credential-resets")
export class PlatformCredentialResetsController {
  @Get("access") access(@Req() req: Request) {
    return inWorkspaceGovernance(req, async (db, sessionDigest) => {
      await db.query("SELECT require_platform_credential_reset_access($1)", [
        sessionDigest,
      ]);
      return { enabled: assistedResetEnabled };
    });
  }

  @Post(":account") reset(
    @Req() req: Request,
    @Param("account", ParseUUIDPipe) account: string,
    @Body() body: unknown,
  ) {
    return credentialReset(req, null, account, body);
  }
}

@Controller("workspaces/:workspace/admin/members/:account/credential-reset")
export class WorkspaceCredentialResetsController {
  @Post() reset(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("account", ParseUUIDPipe) account: string,
    @Body() body: unknown,
  ) {
    return credentialReset(req, workspace, account, body);
  }
}
