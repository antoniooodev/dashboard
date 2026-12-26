import { createECDH, ECDH } from "node:crypto";
import nodemailer from "nodemailer";
import { generateRequestDetails } from "web-push";
import type { PushSubscription } from "web-push";
import { invitationEmail } from "./invitation-email.js";
import { noticeTexts, type Language } from "./languages.js";

function smtpConfiguration() {
  const endpoint = process.env.NOTIFICATION_SMTP_URL;
  const from = invitationEmail(process.env.NOTIFICATION_SMTP_FROM);
  if (!endpoint && !process.env.NOTIFICATION_SMTP_FROM) return null;
  let url: URL;
  try {
    url = new URL(endpoint ?? "");
  } catch {
    throw new Error("Invalid notification SMTP configuration");
  }
  if (
    !from ||
    !["smtp:", "smtps:"].includes(url.protocol) ||
    !url.hostname ||
    !["", "/"].includes(url.pathname) ||
    url.search ||
    url.hash ||
    Boolean(url.username) !== Boolean(url.password)
  )
    throw new Error("Invalid notification SMTP configuration");
  const secure = url.protocol === "smtps:";
  const local =
    process.env.NODE_ENV !== "production" && url.hostname === "127.0.0.1";
  return {
    from,
    options: {
      host: url.hostname,
      port: Number(url.port || (secure ? 465 : local ? 25 : 587)),
      secure,
      requireTLS: !secure && !local,
      ignoreTLS: !secure && local,
      auth: url.username
        ? {
            user: decodeURIComponent(url.username),
            pass: decodeURIComponent(url.password),
          }
        : undefined,
      connectionTimeout: 4500,
      greetingTimeout: 4500,
      socketTimeout: 6500,
      disableFileAccess: true,
      disableUrlAccess: true,
    },
  };
}

function pushConfiguration() {
  const {
    NOTIFICATION_VAPID_PUBLIC_KEY: publicKey,
    NOTIFICATION_VAPID_PRIVATE_KEY: privateKey,
    NOTIFICATION_VAPID_CONTACT: contact,
  } = process.env;
  if (!publicKey && !privateKey && !contact) return null;
  const subject =
    contact &&
    /^mailto:[^\s]+$/.test(contact) &&
    invitationEmail(contact.slice(7))
      ? contact
      : null;
  if (!publicKey || !privateKey || !subject || !/^[\w-]{43}$/.test(privateKey))
    throw new Error("Invalid notification VAPID configuration");
  const key = createECDH("prime256v1");
  key.setPrivateKey(Buffer.from(privateKey, "base64url"));
  if (key.getPublicKey().toString("base64url") !== publicKey)
    throw new Error("Notification VAPID keys do not match");
  return { publicKey, privateKey, subject };
}

const smtp = smtpConfiguration();
const vapid = pushConfiguration();
export const notificationEmailConfigured = Boolean(smtp);
export const notificationPushKey = vapid?.publicKey ?? null;

export function notificationPushSubscription(
  value: unknown,
): PushSubscription | null {
  if (value === null || typeof value !== "object") return null;
  const { endpoint, keys } = value as Partial<PushSubscription>;
  if (
    typeof endpoint !== "string" ||
    endpoint.length > 2048 ||
    !keys ||
    typeof keys.auth !== "string" ||
    typeof keys.p256dh !== "string" ||
    !/^[\w-]{22}$/.test(keys.auth) ||
    !/^[\w-]{87}$/.test(keys.p256dh)
  )
    return null;
  try {
    const url = new URL(endpoint);
    const host = url.hostname;
    const validHost =
      host === "fcm.googleapis.com" ||
      host === "updates.push.services.mozilla.com" ||
      host === "web.push.apple.com" ||
      /^[a-z0-9-]+\.notify\.windows\.com$/.test(host);
    if (
      !validHost ||
      url.protocol !== "https:" ||
      url.port ||
      url.username ||
      url.password ||
      url.hash ||
      url.pathname === "/"
    )
      return null;
    ECDH.convertKey(Buffer.from(keys.p256dh, "base64url"), "prime256v1");
    return {
      endpoint: url.href,
      keys: { auth: keys.auth, p256dh: keys.p256dh },
    };
  } catch {
    return null;
  }
}

export function notificationTransports(publicOrigin: string) {
  const mailer = smtp && nodemailer.createTransport(smtp.options);
  const inbox = new URL("/?notifications=1", publicOrigin).href;
  return {
    async email(
      address: string,
      key: string,
      count: number | null,
      language: Language,
    ) {
      if (!smtp || !mailer) return false;
      const text = noticeTexts[language];
      const line =
        count === null
          ? text.waiting
          : count === 1
            ? text.one
            : text.many(count === 250 ? text.atLeast + " 250" : String(count));
      const result = await mailer.sendMail({
        from: { name: "Forma", address: smtp.from },
        to: { address },
        envelope: { from: smtp.from, to: [address] },
        messageId: "<notification-" + key + "@" + smtp.from.split("@")[1] + ">",
        subject: text.title,
        text: line + "\n\n" + inbox,
        disableFileAccess: true,
        disableUrlAccess: true,
      });
      return result.accepted.length === 1;
    },
    async push(subscription: PushSubscription, language: Language) {
      if (!vapid || !notificationPushSubscription(subscription))
        return "expired";
      const { title, waiting } = noticeTexts[language];
      const payload = JSON.stringify({ title, body: waiting });
      const details = generateRequestDetails(subscription, payload, {
        vapidDetails: vapid,
        TTL: 60,
        topic: "forma-inbox",
        urgency: "normal",
      });
      const response = await fetch(details.endpoint, {
        method: "POST",
        headers: Object.fromEntries(
          Object.entries(details.headers).map(([name, value]) => [
            name,
            String(value),
          ]),
        ),
        body: details.body && Uint8Array.from(details.body),
        redirect: "error",
        signal: AbortSignal.timeout(6000),
      });
      await response.body?.cancel();
      if (response.status === 404 || response.status === 410) return "expired";
      return response.ok ? "sent" : "retry";
    },
  } as const;
}
