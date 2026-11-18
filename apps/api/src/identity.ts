import {
  Controller,
  Get,
  Post,
  Req,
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
async function issue(db: PoolClient, user: string) {
  const token = randomBytes(32).toString("hex");
  await db.query(
    "INSERT INTO sessions VALUES($1,$2,now()+interval '8 hours')",
    [digest(token), user],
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

  @Post("auth/local") async startLocal(@Res() res: Response) {
    if (!local) throw new NotFoundException();
    const token = await transaction(async (db) =>
      issue(db, await createFixtures(db)),
    );
    res
      .cookie("forma_session", token, { ...cookieOptions, maxAge: 8 * 3600000 })
      .status(201)
      .end();
  }

  @Get("auth/login") async login(@Res() res: Response) {
    if (local) throw new NotFoundException();
    const config = await configuration();
    const verifier = oidc.randomPKCECodeVerifier(),
      state = oidc.randomState(),
      nonce = oidc.randomNonce();
    const url = oidc.buildAuthorizationUrl(config, {
      redirect_uri: callback,
      scope: "openid profile",
      response_type: "code",
      state,
      nonce,
      code_challenge: await oidc.calculatePKCECodeChallenge(verifier),
      code_challenge_method: "S256",
    });
    await pool.query(
      "INSERT INTO login_flows VALUES($1,$2,$3,now()+interval '5 minutes')",
      [digest(state), verifier, nonce],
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
        "DELETE FROM login_flows WHERE digest=$1 AND expires_at>now() RETURNING verifier,nonce",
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
      })
      .catch(() => {
        throw new UnauthorizedException();
      });
    const claims = tokens.claims();
    if (!claims) throw new UnauthorizedException();
    const token = await transaction(async (db) => {
      const user = (
        await db.query(
          "SELECT id FROM identities WHERE issuer=$1 AND subject=$2 AND enabled",
          [claims.iss, claims.sub],
        )
      ).rows[0];
      if (!user) throw new ForbiddenException();
      return issue(db, user.id);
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
      return { name: user.name, workspaces: result.rows };
    });
  }

  @Post("auth/logout") async logout(@Req() req: Request, @Res() res: Response) {
    await pool.query("DELETE FROM sessions WHERE digest=$1", [
      digest(session(req)),
    ]);
    res.clearCookie("forma_session", cookieOptions).status(204).end();
  }
}
