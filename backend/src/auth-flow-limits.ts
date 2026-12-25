import {
  HttpException,
  HttpStatus,
  ServiceUnavailableException,
} from "@nestjs/common";
import { createHmac } from "node:crypto";
import { isIP } from "node:net";
import type { Request, Response } from "express";
import { pool } from "./database.js";

type AuthFlow = "login" | "invitation" | "recovery";

const configuredKey = process.env.AUTH_TRUSTED_CLIENT_IP_KEY;
if (configuredKey !== undefined && !/^[0-9a-f]{64}$/i.test(configuredKey))
  throw new Error("AUTH_TRUSTED_CLIENT_IP_KEY must be a 32-byte hex key.");
const sourceKey = configuredKey ? Buffer.from(configuredKey, "hex") : null;

function clientAddress(req: Request) {
  const source = req.headers["x-forma-client-ip"];
  if (
    req.socket.remoteAddress !== "127.0.0.1" ||
    typeof source !== "string" ||
    source.includes("%")
  )
    return null;
  const family = isIP(source);
  if (family === 4) return source;
  if (family !== 6) return null;
  const canonical = new URL("http://[" + source + "]").hostname.slice(1, -1);
  const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(canonical);
  return mapped
    ? mapped
        .slice(1)
        .flatMap((word) => {
          const value = parseInt(word, 16);
          return [value >> 8, value & 255];
        })
        .join(".")
    : canonical;
}

export async function limitAuthFlow(
  flow: AuthFlow,
  req: Request,
  res: Response,
) {
  if (!sourceKey) return;
  const address = clientAddress(req);
  if (!address)
    throw new ServiceUnavailableException(
      "Authentication client source unavailable",
    );
  const sourceDigest = createHmac("sha256", sourceKey)
    .update("forma-auth-flow-source-v1\0")
    .update(flow + "\0")
    .update(address)
    .digest("hex");
  const { rows } = await pool
    .query<{ retry_after: number }>(
      "SELECT consume_auth_flow_limit($1,$2) AS retry_after",
      [flow, sourceDigest],
    )
    .catch(() => {
      throw new ServiceUnavailableException(
        "Authentication service unavailable",
      );
    });
  const { retry_after: retryAfter } = rows[0];
  if (retryAfter > 0) {
    res.setHeader("Retry-After", String(retryAfter));
    throw new HttpException(
      "Too many authentication requests",
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }
}
