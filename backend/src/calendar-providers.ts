import { createHash, createHmac } from "node:crypto";
import { Temporal } from "@js-temporal/polyfill";
import { findIana } from "windows-iana";

export const calendarProviders = ["google", "microsoft"] as const;
export type CalendarProvider = (typeof calendarProviders)[number];
const maxEvents = 500;
const maxPages = 15;

type ProviderConfiguration = {
  clientId: string;
  secret: string;
  authorize: URL;
  token: URL;
  events: URL;
  scope: string;
  callback: string;
};

export function calendarProviderConfig(
  provider: CalendarProvider,
  origin: string,
): ProviderConfiguration | undefined {
  const prefix =
    provider === "google" ? "CALENDAR_GOOGLE" : "CALENDAR_MICROSOFT";
  const clientId = process.env[prefix + "_CLIENT_ID"];
  const secret = process.env[prefix + "_CLIENT_SECRET"];
  if (!clientId || !secret) return;
  const publicUrl = new URL(origin);
  const fixture =
    process.env.NODE_ENV === "test" && process.env.CALENDAR_PROVIDER_TEST_ORIGIN
      ? new URL(process.env.CALENDAR_PROVIDER_TEST_ORIGIN)
      : null;
  if (
    fixture &&
    (fixture.protocol !== "http:" ||
      fixture.hostname !== "127.0.0.1" ||
      fixture.href !== fixture.origin + "/")
  )
    throw new Error("Calendar test provider must use a loopback origin");
  if (publicUrl.protocol !== "https:" && !fixture) return;
  const tenant = process.env.CALENDAR_MICROSOFT_TENANT ?? "common";
  if (
    provider === "microsoft" &&
    !/^(?:common|organizations|consumers|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i.test(
      tenant,
    )
  )
    throw new Error("Invalid Microsoft Calendar tenant");
  const google = provider === "google";
  const authority = `https://login.microsoftonline.com/${tenant}/oauth2/v2.0/`;
  return {
    clientId,
    secret,
    authorize: new URL(
      fixture
        ? `/${provider}/authorize`
        : google
          ? "https://accounts.google.com/o/oauth2/v2/auth"
          : authority + "authorize",
      fixture ?? undefined,
    ),
    token: new URL(
      fixture
        ? `/${provider}/token`
        : google
          ? "https://oauth2.googleapis.com/token"
          : authority + "token",
      fixture ?? undefined,
    ),
    events: new URL(
      google
        ? "/calendar/v3/calendars/primary/events"
        : "/v1.0/me/calendarView",
      fixture ??
        (google ? "https://www.googleapis.com" : "https://graph.microsoft.com"),
    ),
    scope: google
      ? "https://www.googleapis.com/auth/calendar.events.owned.readonly"
      : "https://graph.microsoft.com/Calendars.ReadBasic",
    callback: new URL(`/api/v1/calendar/providers/${provider}/callback`, origin)
      .href,
  };
}

const verifier = (config: ProviderConfiguration, state: string) =>
  createHmac("sha256", config.secret)
    .update("forma-calendar-pkce-v1:" + state)
    .digest("base64url");

export function calendarAuthorization(
  config: ProviderConfiguration,
  state: string,
  provider: CalendarProvider,
) {
  const url = new URL(config.authorize);
  url.search = new URLSearchParams({
    client_id: config.clientId,
    response_type: "code",
    scope: config.scope,
    redirect_uri: config.callback,
    state,
    prompt: "select_account",
    ...(provider === "google"
      ? { access_type: "online" }
      : { response_mode: "query" }),
    code_challenge_method: "S256",
    code_challenge: createHash("sha256")
      .update(verifier(config, state))
      .digest("base64url"),
  }).toString();
  return url.href;
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Invalid calendar provider document");
  return value as Record<string, unknown>;
}

async function providerDocument(
  url: URL,
  init: RequestInit,
  signal: AbortSignal,
) {
  const response = await fetch(url, { ...init, signal, redirect: "error" });
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new Error("Calendar provider request failed");
  }
  const reader = response.body.getReader();
  let bytes = 0;
  const chunks: Uint8Array[] = [];
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > 524288)
        throw new Error("Calendar provider page exceeds byte limit");
      chunks.push(value);
    }
  } finally {
    await reader.cancel();
  }
  return record(JSON.parse(Buffer.concat(chunks).toString("utf8")));
}

export type ProviderEvent = {
  id: string;
  title: string;
  start_day: string | null;
  end_day: string | null;
  starts_at: string | null;
  ends_at: string | null;
  time_zone: string;
};

function text(value: unknown) {
  if (typeof value !== "string")
    throw new Error("Invalid calendar provider field");
  return value;
}

function timeZone(value: unknown) {
  if (typeof value !== "string" || value.length > 120) return "UTC";
  try {
    return new Intl.DateTimeFormat("en", { timeZone: value }).resolvedOptions()
      .timeZone;
  } catch {
    return findIana(value)[0] ?? "UTC";
  }
}

function microsoftInstant(value: unknown) {
  const input = text(value);
  return Temporal.Instant.from(
    /(?:Z|[+-]\d\d:\d\d)$/i.test(input) ? input : input + "Z",
  );
}

function normalizeEvent(
  provider: CalendarProvider,
  value: unknown,
  calendarZone?: unknown,
): ProviderEvent | null {
  const raw = record(value);
  const google = provider === "google";
  if (raw.status === "cancelled" || raw.isCancelled === true) return null;
  const id = text(raw.id);
  if (!id.length || id.length > 1024)
    throw new Error("Invalid provider event ID");
  const start = record(raw.start);
  const end = record(raw.end);
  const zone = timeZone(
    google
      ? (start.timeZone ?? calendarZone)
      : (raw.originalStartTimeZone ?? start.timeZone),
  );
  const title = google ? raw.summary : raw.subject;
  const hash = createHash("sha256")
    .update(provider + ":" + id)
    .digest();
  hash[6] = (hash[6] & 15) | 128;
  hash[8] = (hash[8] & 63) | 128;
  const key = hash.subarray(0, 16).toString("hex");
  const event = {
    id: [
      key.slice(0, 8),
      key.slice(8, 12),
      key.slice(12, 16),
      key.slice(16, 20),
      key.slice(20),
    ].join("-"),
    title:
      typeof title === "string"
        ? Array.from(title.replace(/[\p{Cc}\p{Surrogate}]/gu, " ").trim())
            .slice(0, 200)
            .join("")
        : "",
    time_zone: zone,
  };
  if ((google && start.date !== undefined) || raw.isAllDay === true) {
    const graphDay = (part: Record<string, unknown>) => {
      const instant = microsoftInstant(part.dateTime);
      const utc = instant.toZonedDateTimeISO("UTC");
      const local = instant.toZonedDateTimeISO(zone);
      const midnight = Temporal.PlainTime.from("00:00");
      if (local.toPlainTime().equals(midnight)) return local.toPlainDate();
      if (utc.toPlainTime().equals(midnight)) return utc.toPlainDate();
      throw new Error("Invalid Microsoft all-day event boundary");
    };
    const startDay = google
      ? Temporal.PlainDate.from(text(start.date))
      : graphDay(start);
    const endDay = google
      ? Temporal.PlainDate.from(text(end.date))
      : graphDay(end);
    if (Temporal.PlainDate.compare(startDay, endDay) >= 0)
      throw new Error("Invalid all-day event range");
    return {
      ...event,
      start_day: startDay.toString(),
      end_day: endDay.subtract({ days: 1 }).toString(),
      starts_at: null,
      ends_at: null,
    };
  }
  const startsAt = google
    ? Temporal.Instant.from(text(start.dateTime))
    : microsoftInstant(start.dateTime);
  const endsAt = google
    ? Temporal.Instant.from(text(end.dateTime))
    : microsoftInstant(end.dateTime);
  if (Temporal.Instant.compare(startsAt, endsAt) >= 0)
    throw new Error("Invalid provider event duration");
  return {
    ...event,
    start_day: null,
    end_day: null,
    starts_at: startsAt.toString(),
    ends_at: endsAt.toString(),
  };
}

export async function readProviderSnapshot(
  provider: CalendarProvider,
  config: ProviderConfiguration,
  state: string,
  code: string,
  zone: string,
) {
  const signal = AbortSignal.timeout(25_000);
  const token = await providerDocument(
    config.token,
    {
      method: "POST",
      body: new URLSearchParams({
        client_id: config.clientId,
        client_secret: config.secret,
        code,
        redirect_uri: config.callback,
        code_verifier: verifier(config, state),
        grant_type: "authorization_code",
      }),
    },
    signal,
  );
  const accessToken = text(token.access_token);
  if (!/^[\x21-\x7e]{1,8192}$/.test(accessToken))
    throw new Error("Invalid calendar provider token");
  const today = Temporal.Now.plainDateISO(zone);
  const firstDay = today.subtract({ days: 7 });
  const lastDay = today.add({ days: 91 });
  const from = firstDay.toZonedDateTime(zone).toInstant().toString();
  const through = lastDay.toZonedDateTime(zone).toInstant().toString();
  const google = provider === "google";
  const initial = new URL(config.events);
  initial.search = new URLSearchParams(
    google
      ? {
          timeMin: from,
          timeMax: through,
          singleEvents: "true",
          maxResults: "100",
          fields: "timeZone,items(id,summary,start,end,status),nextPageToken",
        }
      : {
          startDateTime: from,
          endDateTime: through,
          $top: "100",
          $select:
            "id,subject,start,end,originalStartTimeZone,isAllDay,isCancelled",
        },
  ).toString();
  const events = new Map<string, ProviderEvent>();
  const seen = new Set<string>();
  let url = initial;
  for (let page = 0; page < maxPages; page++) {
    if (seen.has(url.href))
      throw new Error("Calendar provider pagination loop");
    seen.add(url.href);
    const result = await providerDocument(
      url,
      {
        headers: {
          Authorization: "Bearer " + accessToken,
          ...(!google && {
            Prefer: 'outlook.timezone="UTC", IdType="ImmutableId"',
          }),
        },
      },
      signal,
    );
    const items = google ? (result.items ?? []) : result.value;
    if (!Array.isArray(items) || items.length > maxEvents)
      throw new Error("Invalid calendar provider page");
    for (const raw of items) {
      const event = normalizeEvent(provider, raw, result.timeZone);
      if (!event) continue;
      const overlaps =
        event.start_day && event.end_day
          ? event.start_day < lastDay.toString() &&
            event.end_day >= firstDay.toString()
          : event.starts_at &&
            event.ends_at &&
            Temporal.Instant.compare(event.starts_at, through) < 0 &&
            Temporal.Instant.compare(event.ends_at, from) > 0;
      if (overlaps) events.set(event.id, event);
    }
    if (events.size > maxEvents)
      throw new Error("Calendar snapshot exceeds event limit");
    const next = google ? result.nextPageToken : result["@odata.nextLink"];
    if (next === undefined) return [...events.values()];
    if (typeof next !== "string" || !next.length || next.length > 8192)
      throw new Error("Invalid calendar provider cursor");
    url = new URL(google ? initial : next);
    if (
      url.origin !== initial.origin ||
      url.pathname.toLowerCase() !== initial.pathname.toLowerCase() ||
      url.username ||
      url.password ||
      url.hash
    )
      throw new Error("Calendar provider cursor leaves the configured route");
    if (google) url.searchParams.set("pageToken", next);
  }
  throw new Error("Calendar snapshot exceeds page limit");
}
