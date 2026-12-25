import { timingSafeEqual } from "node:crypto";
import type { Request } from "express";

export const desktopStandalone = process.env.DASHBOARD_STANDALONE === "1";
export const desktopAccountId = process.env.FORMA_DESKTOP_ACCOUNT;
const key = process.env.FORMA_DESKTOP_KEY;

if (desktopStandalone) {
  const origin = URL.parse(process.env.PUBLIC_ORIGIN ?? "");
  if (
    process.env.NODE_ENV !== "production" ||
    process.env.DASHBOARD_LOCAL === "1" ||
    origin?.protocol !== "http:" ||
    origin.hostname !== "127.0.0.1" ||
    origin.origin !== process.env.PUBLIC_ORIGIN ||
    !/^[a-f0-9]{64}$/.test(key ?? "") ||
    !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(
      desktopAccountId ?? "",
    )
  ) {
    throw new Error("Invalid private desktop instance configuration.");
  }
}

export function desktopRequestAllowed(req: Request) {
  if (!desktopStandalone) return true;
  const supplied = req.get("x-forma-desktop-key") ?? "";
  return (
    /^[a-f0-9]{64}$/.test(supplied) &&
    timingSafeEqual(Buffer.from(supplied, "hex"), Buffer.from(key!, "hex"))
  );
}
