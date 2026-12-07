import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Headers,
  HttpCode,
  NotFoundException,
  Post,
  UnauthorizedException,
} from "@nestjs/common";
import { timingSafeEqual } from "node:crypto";
import { pool } from "./database.js";

export const vaultIdentityPath = "/internal/vault/v1/identity";
const token = process.env.VAULT_CORE_BRIDGE_TOKEN;
const issuer = process.env.VAULT_CORE_BRIDGE_ISSUER;
const local =
  process.env.DASHBOARD_LOCAL === "1" && process.env.NODE_ENV !== "production";
if (
  local &&
  (token || issuer) &&
  (!token || !/^[a-f0-9]{64}$/.test(token) || !issuer)
)
  throw new Error(
    "Configure the Vault bridge with a dedicated token and OIDC issuer.",
  );

@Controller("internal/vault/v1")
export class VaultIdentityContextController {
  @Post("identity")
  @HttpCode(200)
  async resolve(
    @Headers("authorization") authorization: string | undefined,
    @Headers("origin") origin: string | undefined,
    @Body() body: { issuer?: unknown; subject?: unknown } | null,
  ) {
    if (!local || !token || !issuer) throw new NotFoundException();
    if (origin !== undefined) throw new ForbiddenException();
    const bearer = /^Bearer ([a-f0-9]{64})$/.exec(authorization ?? "")?.[1];
    if (
      !bearer ||
      !timingSafeEqual(Buffer.from(bearer, "hex"), Buffer.from(token, "hex"))
    )
      throw new UnauthorizedException();
    if (
      body?.issuer !== issuer ||
      typeof body.subject !== "string" ||
      body.subject.length < 1 ||
      body.subject.length > 255 ||
      [...body.subject].some(
        (char) => char.charCodeAt(0) <= 32 || char.charCodeAt(0) === 127,
      ) ||
      Object.keys(body).some((key) => key !== "issuer" && key !== "subject")
    )
      throw new BadRequestException();
    const {
      rows: [{ status, departure }],
    } = await pool.query<{
      status: string;
      departure: { id: string; occurred_at: string } | null;
    }>(
      `SELECT vault_identity_context($1,$2) AS status,
              vault_identity_last_departure($1,$2) AS departure`,
      [issuer, body.subject],
    );
    return departure
      ? { status, last_terminal_departure: departure }
      : { status };
  }
}
