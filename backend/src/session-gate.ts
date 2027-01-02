import type { NextFunction, Request, Response } from "express";
import { digest, pool } from "./database.js";
import { session } from "./identity.js";
import { meetingSignalPath } from "./meeting-media.js";
import { vaultIdentityPath } from "./vault-identity-context.js";

const part = "[^/]+";
/** The few places that answer before a sign-in. Each checks its own caller. */
const open = [
  "/internal/health/(live|ready)",
  vaultIdentityPath,
  meetingSignalPath,
  "/api/v1/auth/.+",
  "/api/v1/meeting-guest(/redeem)?",
  "/api/v1/storage/shared-download",
  `/api/v1/calendar/subscribed/${part}`,
  `/api/v1/workspace-entry/${part}`,
  `/api/v1/service/workspaces/${part}/status`,
].map((path) => new RegExp(`^${path}/?$`, "i"));

/**
 * Turns strangers away before anything reads what they send. Every route also
 * checks who may do what; this gate covers a route that would forget it.
 */
export async function requireSession(
  req: Request,
  res: Response,
  next: NextFunction,
) {
  if (open.some((path) => path.test(req.path))) return next();
  const refuse = () =>
    res.status(401).json({ message: "Unauthorized", statusCode: 401 });
  const token = session(req);
  if (!token) return refuse();
  const { rowCount } = await pool.query(
    "SELECT FROM sessions WHERE digest=$1 AND expires_at>now()",
    [digest(token)],
  );
  return rowCount ? next() : refuse();
}
