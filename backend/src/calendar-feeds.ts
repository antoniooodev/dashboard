import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Req,
  Res,
  ServiceUnavailableException,
} from "@nestjs/common";
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from "node:crypto";
import { lookup } from "node:dns";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { BlockList, isIP, type LookupFunction } from "node:net";
import { Worker } from "node:worker_threads";
import type { Request, Response } from "express";
import type { PoolClient } from "pg";
import { exportCalendar } from "./calendar-export.js";
import type { FeedEvent } from "./calendar-feed-events.js";
import { field } from "./creation.js";
import { digest, inWorkspace, transaction } from "./database.js";
import { origin, session } from "./identity.js";

const feedLimit = 12;
const sizeLimit = 5 * 1024 * 1024;
const requestTimeout = 12000;
/** A calendar is read again when its last reading is older than this. */
const freshMinutes = 10;
const pastDays = 60;
const nextDays = 400;
type Failure = "address" | "content" | "network" | "refused";
class FeedError extends Error {
  constructor(readonly failure: Failure) {
    super("Calendar feed: " + failure);
  }
}

/** Without a key of its own the service keeps no address. */
const key = /^[0-9a-f]{64}$/i.test(process.env.CALENDAR_FEED_KEY ?? "")
  ? Buffer.from(process.env.CALENDAR_FEED_KEY!, "hex")
  : null;
function seal(address: string, owner: string) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key!, nonce).setAAD(
    Buffer.from(owner),
  );
  const sealed = Buffer.concat([
    cipher.update(address, "utf8"),
    cipher.final(),
  ]);
  return Buffer.concat([nonce, cipher.getAuthTag(), sealed]);
}
function unseal(sealed: Buffer, owner: string) {
  const decipher = createDecipheriv(
    "aes-256-gcm",
    key!,
    sealed.subarray(0, 12),
  ).setAAD(Buffer.from(owner));
  decipher.setAuthTag(sealed.subarray(12, 28));
  return Buffer.concat([
    decipher.update(sealed.subarray(28)),
    decipher.final(),
  ]).toString("utf8");
}

// Addresses come from people, so the service must never reach its own network.
const reserved = new BlockList();
for (const [network, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 3],
] as const)
  reserved.addSubnet(network, prefix, "ipv4");
const publicV6 = new BlockList();
publicV6.addSubnet("2000::", 3, "ipv6");
for (const [network, prefix] of [
  ["2001::", 23],
  ["2001:db8::", 32],
  ["2002::", 16],
  ["3fff::", 20],
] as const)
  reserved.addSubnet(network, prefix, "ipv6");
export function publicAddress(address: string) {
  const family = isIP(address);
  if (family === 4) return !reserved.check(address, "ipv4");
  return (
    family === 6 &&
    publicV6.check(address, "ipv6") &&
    !reserved.check(address, "ipv6")
  );
}

/** Checks each address at the moment of the connection, so a name cannot change after the check. */
const publicLookup: LookupFunction = (host, options, done) =>
  lookup(host, { ...options, all: true }, (error, addresses) => {
    if (error) return done(error, "", 0);
    if (
      !addresses.length ||
      addresses.some(({ address }) => !publicAddress(address))
    )
      return done(new FeedError("address"), "", 0);
    if (options.all) return done(null, addresses);
    done(null, addresses[0].address, addresses[0].family);
  });

// Tests serve their calendars from this computer.
const fixture =
  process.env.NODE_ENV === "test" && process.env.CALENDAR_FEED_TEST_ORIGIN;

export function feedAddress(value: unknown) {
  if (typeof value !== "string" || value.length > 2000)
    throw new FeedError("address");
  let url: URL;
  try {
    url = new URL(value.trim().replace(/^webcals?:/i, "https:"));
  } catch {
    throw new FeedError("address");
  }
  if (fixture && url.origin === fixture) return url;
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    (url.port && url.port !== "443") ||
    !url.hostname.includes(".") ||
    // Certificates name hosts, so a bare number is never a calendar service.
    isIP(url.hostname.replace(/^\[|\]$/g, ""))
  )
    throw new FeedError("address");
  url.hash = "";
  return url;
}

function download(
  url: URL,
  etag: string | null,
  redirects = 3,
): Promise<{ body: string; etag: string | null } | null> {
  return new Promise((resolve, reject) => {
    const local = url.protocol === "http:";
    const request = (local ? httpRequest : httpsRequest)(
      url,
      {
        ...(!local && { lookup: publicLookup }),
        agent: false,
        signal: AbortSignal.timeout(requestTimeout),
        headers: {
          Accept: "text/calendar, text/plain;q=0.5",
          // The other service learns what it needs, not which product asks.
          "User-Agent": "Calendar/1.0",
          ...(etag && { "If-None-Match": etag }),
        },
      },
      (response) => {
        const status = response.statusCode ?? 0;
        if (status === 304) {
          response.resume();
          return resolve(null);
        }
        if ([301, 302, 303, 307, 308].includes(status)) {
          response.resume();
          if (!redirects || !response.headers.location)
            return reject(new FeedError("refused"));
          try {
            const next = feedAddress(
              new URL(response.headers.location, url).href,
            );
            return resolve(download(next, etag, redirects - 1));
          } catch (error) {
            return reject(error);
          }
        }
        if (status !== 200) {
          response.resume();
          return reject(new FeedError(status >= 500 ? "network" : "refused"));
        }
        const parts: Buffer[] = [];
        let size = 0;
        response.on("data", (part: Buffer) => {
          size += part.length;
          if (size > sizeLimit) request.destroy(new FeedError("content"));
          else parts.push(part);
        });
        response.on("error", reject);
        response.on("end", () =>
          resolve({
            body: Buffer.concat(parts).toString("utf8"),
            etag: response.headers.etag?.slice(0, 500) ?? null,
          }),
        );
      },
    );
    request.on("error", (error) =>
      reject(error instanceof FeedError ? error : new FeedError("network")),
    );
    request.end();
  });
}

function parse(
  source: string,
  feed: string,
  zone: string,
): Promise<FeedEvent[] | null> {
  const day = (offset: number) =>
    new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);
  return new Promise((resolve) => {
    const worker = new Worker(
      new URL("./calendar-feed-worker.js", import.meta.url),
      {
        workerData: {
          source,
          feed,
          zone,
          from: day(-pastDays),
          through: day(nextDays),
        },
        resourceLimits: { maxOldGenerationSizeMb: 192 },
        stdout: true,
        stderr: true,
      },
    );
    const finish = (events: FeedEvent[] | null) => {
      clearTimeout(timer);
      resolve(events);
      void worker.terminate();
    };
    const timer = setTimeout(finish, 8000, null);
    worker.once("message", finish);
    worker.once("error", () => finish(null));
    worker.once("exit", () => finish(null));
  });
}

interface Reading {
  failure: Failure | null;
  etag?: string | null;
  digest?: string;
  events?: FeedEvent[];
}
async function readFeed(
  id: string,
  url: URL,
  zone: string,
  known: { etag: string | null; digest: string | null },
): Promise<Reading> {
  try {
    const answer = await download(url, known.etag);
    if (!answer) return { failure: null };
    const content = createHash("sha256").update(answer.body).digest("hex");
    const events = await parse(answer.body, id, zone);
    if (!events) return { failure: "content" };
    return { failure: null, etag: answer.etag, digest: content, events };
  } catch (error) {
    return { failure: error instanceof FeedError ? error.failure : "network" };
  }
}

export async function visibleFeedEvents(
  db: PoolClient,
  workspace: string,
  start: string,
  end: string,
) {
  const { rows } = await db.query(
    `WITH displayed AS (
       SELECT e.id,e.title,e.description,
         coalesce(e.start_day,e.starts_at::date)::text AS event_day,
         coalesce(e.end_day,(e.ends_at-interval '1 microsecond')::date)::text AS last_day,
         e.starts_at,e.ends_at,e.time_zone,f.provider AS external_provider,f.id AS feed_id,f.name AS feed_name
       FROM calendar_feeds f CROSS JOIN LATERAL jsonb_to_recordset(f.events) AS e(
         id text,title text,description text,start_day date,end_day date,starts_at timestamptz,ends_at timestamptz,time_zone text
       ) WHERE f.workspace_id=$1 AND f.user_id=app_user_id() AND f.access_epoch=calendar_provider_epoch($1)
     ) SELECT * FROM displayed WHERE event_day<=$3 AND last_day>=$2`,
    [workspace, start, end],
  );
  return rows.map((row) => ({
    ...row,
    title: row.title || row.feed_name,
    cancelled: false,
    can_edit: false,
    can_manage_participants: false,
    event_version: 0,
    visibility: "personal",
    project_id: null,
    response: null,
    version: null,
  }));
}

const columns = "id,provider,name,host,created_at,checked_at,synced_at,failure";

/** Calendars of Google, Apple, Outlook and others, kept up to date by their address. */
@Controller("workspaces/:workspace/calendar/feeds")
export class CalendarFeedsController {
  @Get() list(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) w: string,
  ) {
    return inWorkspace(session(req), w, "calendar", async (db, user) => {
      const { rows: feeds } = await db.query(
        `SELECT ${columns},jsonb_array_length(events) AS events FROM calendar_feeds
         WHERE workspace_id=$1 AND user_id=$2 AND access_epoch=calendar_provider_epoch($1) ORDER BY created_at,id`,
        [w, user],
      );
      const {
        rows: [subscription],
      } = await db.query(
        `SELECT created_at,read_at FROM calendar_subscriptions
         WHERE workspace_id=$1 AND user_id=$2 AND access_epoch=calendar_provider_epoch($1)`,
        [w, user],
      );
      return {
        available: key !== null,
        fresh_minutes: freshMinutes,
        feeds,
        subscription: subscription ?? null,
        // Other services can only reach an address on the public network.
        reachable: origin.startsWith("https://"),
      };
    });
  }

  @Put(":id") async add(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) w: string,
    @Param("id", ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    if (!key) throw new ServiceUnavailableException();
    const provider = field(body, "provider", 10);
    const name = field(body, "name", 80);
    if (!["google", "apple", "microsoft", "other"].includes(provider))
      throw new BadRequestException();
    let url: URL;
    try {
      url = feedAddress(field(body, "address", 2000));
    } catch {
      throw new BadRequestException({ failure: "address" });
    }
    const token = session(req);
    const { user, zone } = await inWorkspace(
      token,
      w,
      "calendar",
      async (db, user) => {
        const { rows } = await db.query<{ count: number; zone: string }>(
          `SELECT count(*)::integer AS count,current_setting('TimeZone') AS zone FROM calendar_feeds
           WHERE workspace_id=$1 AND user_id=$2 AND id<>$3`,
          [w, user, id],
        );
        if (rows[0].count >= feedLimit) throw new ConflictException();
        return { user, zone: rows[0].zone };
      },
    );
    // The address is only kept when it holds a calendar.
    const reading = await readFeed(id, url, zone, { etag: null, digest: null });
    if (reading.failure)
      throw new BadRequestException({ failure: reading.failure });
    return inWorkspace(token, w, "calendar", async (db) => {
      const { rows } = await db.query(
        `INSERT INTO calendar_feeds(workspace_id,user_id,id,provider,name,address,host,access_epoch,checked_at,synced_at,etag,digest,events)
         VALUES($1,$2,$3,$4,$5,$6,$7,calendar_provider_epoch($1),clock_timestamp(),clock_timestamp(),$8,$9,$10)
         ON CONFLICT(workspace_id,user_id,id) DO UPDATE SET provider=excluded.provider,name=excluded.name,address=excluded.address,
           host=excluded.host,access_epoch=excluded.access_epoch,checked_at=excluded.checked_at,synced_at=excluded.synced_at,
           failure=NULL,etag=excluded.etag,digest=excluded.digest,events=excluded.events
         RETURNING ${columns},jsonb_array_length(events) AS events`,
        [
          w,
          user,
          id,
          provider,
          name,
          seal(url.href, w.toLowerCase() + user + id.toLowerCase()),
          url.host,
          reading.etag,
          reading.digest,
          JSON.stringify(reading.events),
        ],
      );
      return rows[0];
    });
  }

  @Delete(":id")
  @HttpCode(204)
  async remove(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) w: string,
    @Param("id", ParseUUIDPipe) id: string,
  ) {
    await inWorkspace(session(req), w, "calendar", (db, user) =>
      db.query(
        "DELETE FROM calendar_feeds WHERE workspace_id=$1 AND user_id=$2 AND id=$3",
        [w, user, id],
      ),
    );
  }

  /**
   * Reads again the calendars of this person that are not fresh. An open
   * dashboard asks for it regularly, so nothing runs for people who are away.
   */
  @Post("refresh")
  @HttpCode(200)
  async refresh(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) w: string,
    @Body() body: { now?: unknown } | null,
  ) {
    if (!key) return { changed: false };
    const token = session(req);
    // `now` still leaves half a minute between two readings.
    const seconds = body?.now === true ? 30 : freshMinutes * 60;
    const due = await inWorkspace(
      token,
      w,
      "calendar",
      async (db, user) =>
        (
          await db.query<{
            id: string;
            user_id: string;
            address: Buffer;
            etag: string | null;
            digest: string | null;
            zone: string;
            day: string;
          }>(
            `UPDATE calendar_feeds SET checked_at=clock_timestamp()
             WHERE workspace_id=$1 AND user_id=$2 AND access_epoch=calendar_provider_epoch($1)
               AND (checked_at IS NULL OR checked_at<clock_timestamp()-$3*interval '1 second')
             RETURNING id,user_id,address,digest,current_setting('TimeZone') AS zone,
               -- The window of days moves on, so once a day the whole file is read.
               CASE WHEN synced_at::date=current_date THEN etag END AS etag`,
            [w, user, seconds],
          )
        ).rows,
      { recordActivity: false },
    );
    const readings = await Promise.all(
      due.map(async ({ id, user_id, address, etag, digest, zone }) => {
        let url: URL;
        try {
          url = feedAddress(
            unseal(address, w.toLowerCase() + user_id + id.toLowerCase()),
          );
        } catch {
          return { id, failure: "address" as const };
        }
        return { id, ...(await readFeed(id, url, zone, { etag, digest })) };
      }),
    );
    if (!readings.length) return { changed: false };
    return inWorkspace(
      token,
      w,
      "calendar",
      async (db, user) => {
        let changed = false;
        for (const reading of readings as (Reading & { id: string })[]) {
          const { rows } = await db.query<{ changed: boolean }>(
            `UPDATE calendar_feeds f SET failure=$4,synced_at=CASE WHEN $4::text IS NULL THEN clock_timestamp() ELSE f.synced_at END,
               etag=coalesce($5,f.etag),digest=coalesce($6,f.digest),events=coalesce($7::jsonb,f.events)
             FROM calendar_feeds old
             WHERE (f.workspace_id,f.user_id,f.id)=($1,$2,$3) AND (old.workspace_id,old.user_id,old.id)=($1,$2,$3)
             RETURNING old.events IS DISTINCT FROM f.events OR old.failure IS DISTINCT FROM f.failure AS changed`,
            [
              w,
              user,
              reading.id,
              reading.failure,
              reading.etag ?? null,
              reading.digest ?? null,
              reading.events ? JSON.stringify(reading.events) : null,
            ],
          );
          changed ||= rows[0]?.changed ?? false;
        }
        return { changed };
      },
      { recordActivity: false },
    );
  }

  /** A new private address for other services. The one before stops working. */
  @Put("subscription/address") subscribe(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) w: string,
  ) {
    const secret = randomBytes(32).toString("base64url");
    return inWorkspace(session(req), w, "calendar", async (db, user) => {
      await db.query(
        `INSERT INTO calendar_subscriptions(workspace_id,user_id,token_digest,access_epoch)
         VALUES($1,$2,$3,calendar_provider_epoch($1))
         ON CONFLICT(workspace_id,user_id) DO UPDATE SET token_digest=excluded.token_digest,access_epoch=excluded.access_epoch,
           created_at=clock_timestamp(),read_at=NULL`,
        [w, user, digest(secret)],
      );
      return { address: `${origin}/api/v1/calendar/subscribed/${secret}.ics` };
    });
  }

  @Delete("subscription/address")
  @HttpCode(204)
  async unsubscribe(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) w: string,
  ) {
    await inWorkspace(session(req), w, "calendar", (db, user) =>
      db.query(
        "DELETE FROM calendar_subscriptions WHERE workspace_id=$1 AND user_id=$2",
        [w, user],
      ),
    );
  }
}

/** What Google, Apple or Outlook read. The address itself is the permission. */
@Controller("calendar/subscribed")
export class CalendarSubscriptionController {
  @Get(":file") async read(@Param("file") file: string, @Res() res: Response) {
    const secret = /^([A-Za-z0-9_-]{43})\.ics$/.exec(file)?.[1];
    if (!secret) throw new NotFoundException();
    const calendar = await transaction(async (db) => {
      const {
        rows: [{ workspace }],
      } = await db.query<{ workspace: string | null }>(
        "SELECT open_calendar_subscription($1) AS workspace",
        [digest(secret)],
      );
      if (!workspace) throw new NotFoundException();
      const { rows } = await db.query(
        `SELECT id,title,description,event_version,changed_at,event_day,last_day,starts_at,ends_at FROM calendar_entries
         WHERE workspace_id=$1 AND event_day<=current_date+$3::integer AND last_day>=current_date-$2::integer
           AND NOT cancelled AND response IS DISTINCT FROM 'declined'
         ORDER BY event_day,starts_at NULLS FIRST,title,id LIMIT 5000`,
        [workspace, pastDays, nextDays],
      );
      return exportCalendar(rows);
    });
    res.set("Content-Type", "text/calendar; charset=utf-8").send(calendar);
  }
}
