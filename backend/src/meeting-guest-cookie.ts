import type { Request } from "express";
import { cookie, origin } from "./identity.js";

const secure = new URL(origin).protocol === "https:";
export const meetingGuestCookie =
  (secure ? "__Host-" : "") + "forma_meeting_guest";
export const meetingGuestCookieOptions = {
  secure,
  httpOnly: true,
  sameSite: "strict" as const,
  path: "/",
};
export function meetingGuestSession(req: Request) {
  const value = cookie(req, meetingGuestCookie);
  return /^[a-f\d]{64}$/.test(value) ? value : "";
}
