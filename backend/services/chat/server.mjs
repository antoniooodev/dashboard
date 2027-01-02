import { createHash } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import express from "express";
import pg from "pg";
import {
  desktopRequestAllowed,
  desktopStandalone,
} from "../../dist/desktop-standalone.js";

const port = Number(process.env.CHAT_PORT ?? 4331);
const database = process.env.CHAT_DATABASE_URL;
const presenceEnabled = process.env.CHAT_PRESENCE_ENABLED === "1";
const origin = new URL(process.env.PUBLIC_ORIGIN);
const prefix = "/api/chat/v1/workspaces/:workspace";
// Matches the core API: HTTPS origins use the __Host- session cookie.
const sessionCookie =
  (origin.protocol === "https:" ? "__Host-" : "") + "forma_session";
if (
  !database ||
  !Number.isInteger(port) ||
  port < 1 ||
  port > 65535 ||
  origin.origin !== process.env.PUBLIC_ORIGIN ||
  (origin.protocol !== "https:" &&
    !desktopStandalone &&
    (process.env.NODE_ENV === "production" ||
      origin.hostname !== "127.0.0.1" ||
      origin.protocol !== "http:"))
)
  throw new Error(
    "Configure a restricted Chat database login, port and public origin.",
  );

const pool = new pg.Pool({
  connectionString: database,
  max: 8,
  statement_timeout: 4000,
  connectionTimeoutMillis: 2500,
});
pool.on("error", () =>
  console.warn("An idle Chat database connection closed."),
);
async function checkDatabase() {
  const {
    rows: [role],
  } = await pool.query(
    `
    SELECT NOT (rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb OR rolreplication)
      AND NOT pg_has_role(current_user,'dashboard_runtime','MEMBER')
      AND NOT has_table_privilege(current_user,'public.sessions','SELECT')
      AND NOT has_table_privilege(current_user,'public.chat_messages','SELECT,INSERT,UPDATE,DELETE')
      AND NOT has_table_privilege(current_user,'public.chat_reactions','SELECT,INSERT,UPDATE,DELETE')
      AND NOT has_table_privilege(current_user,'public.chat_message_mentions','SELECT,INSERT,UPDATE,DELETE')
      AND NOT has_table_privilege(current_user,'public.chat_channels','SELECT,INSERT,UPDATE,DELETE')
      AND NOT has_table_privilege(current_user,'public.chat_channel_membership_events','SELECT,INSERT,UPDATE,DELETE')
      AND NOT has_table_privilege(current_user,'public.chat_message_files','SELECT,INSERT,UPDATE,DELETE')
      AND NOT has_table_privilege(current_user,'public.chat_message_links','SELECT,INSERT,UPDATE,DELETE')
      AND NOT has_table_privilege(current_user,'public.chat_pins','SELECT,INSERT,UPDATE,DELETE')
      AND NOT has_table_privilege(current_user,'public.chat_contact_blocks','SELECT,INSERT,UPDATE,DELETE')
      AND NOT has_table_privilege(current_user,'public.chat_direct_presence','SELECT,INSERT,UPDATE,DELETE')
      AND (NOT $1::boolean OR (
        has_function_privilege(current_user,'public.read_chat_direct_presence(uuid,text,uuid)','EXECUTE')
        AND has_function_privilege(current_user,'public.change_chat_direct_presence(uuid,text,uuid,uuid,text)','EXECUTE')
        AND has_function_privilege(current_user,'public.prune_chat_direct_presence()','EXECUTE')))
      AND has_function_privilege(current_user,'public.list_chat_with_mentions(uuid,text,uuid)','EXECUTE')
      AND has_function_privilege(current_user,'public.read_chat_with_details(uuid,text,uuid,integer)','EXECUTE')
      AND has_function_privilege(current_user,'public.change_chat_contact_block(uuid,text,uuid,boolean,integer)','EXECUTE')
      AND has_function_privilege(current_user,'public.create_chat_channel(uuid,text,uuid,text,uuid[])','EXECUTE')
      AND has_function_privilege(current_user,'public.read_chat_channel_roster(uuid,text,uuid)','EXECUTE')
      AND has_function_privilege(current_user,'public.change_chat_channel_roster(uuid,text,uuid,uuid,boolean,integer)','EXECUTE')
      AND has_function_privilege(current_user,'public.moderate_chat_channel_message(uuid,text,uuid,integer)','EXECUTE')
      AND has_function_privilege(current_user,'public.chat_event_revision(uuid,text)','EXECUTE')
      AND has_function_privilege(current_user,'public.set_chat_reaction(uuid,text,uuid,integer,text,boolean)','EXECUTE')
      AND has_function_privilege(current_user,'public.search_chat_mentions(uuid,text,uuid,text)','EXECUTE')
      AND has_function_privilege(current_user,'public.chat_file_option(uuid,text,uuid,text)','EXECUTE')
      AND has_function_privilege(current_user,'public.search_chat_links(uuid,text,uuid,text)','EXECUTE')
      AND has_function_privilege(current_user,'public.read_chat_resources(uuid,text,uuid)','EXECUTE')
      AND has_function_privilege(current_user,'public.set_chat_message_link(uuid,text,uuid,integer,text,uuid,boolean)','EXECUTE')
      AND has_function_privilege(current_user,'public.send_chat_message_with_reply(uuid,text,uuid,uuid,text,uuid[],uuid[],text[],uuid[],integer)','EXECUTE')
      AND has_function_privilege(current_user,'public.edit_chat_message(uuid,text,uuid,integer,text)','EXECUTE')
      AND has_function_privilege(current_user,'public.withdraw_chat_message(uuid,text,uuid,integer)','EXECUTE')
      AND has_function_privilege(current_user,'public.set_chat_pin(uuid,text,uuid,integer,boolean)','EXECUTE')
      AND has_function_privilege(current_user,'public.search_chat_thread(uuid,text,uuid,text)','EXECUTE') AS allowed
    FROM pg_roles WHERE rolname=current_user`,
    [presenceEnabled],
  );
  if (!role?.allowed)
    throw new Error("A restricted Chat database role is required.");
}
await checkDatabase();

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const app = express();
const stop = new AbortController();
let activeStreams = 0;
const errors = {
  PT400: 400,
  PT401: 401,
  42501: 403,
  PT404: 404,
  PT409: 409,
  PT423: 423,
  PT428: 428,
  PT429: 429,
};
app.disable("x-powered-by");
app.use((req, res, next) =>
  desktopRequestAllowed(req) ? next() : res.sendStatus(403),
);
app.use((_req, res, next) => {
  res.set({
    "Cache-Control": "private, no-store",
    "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
    "Cross-Origin-Resource-Policy": "same-origin",
    "X-Content-Type-Options": "nosniff",
  });
  next();
});
app.get("/internal/health/live", (_req, res) => res.json({ status: "ok" }));
app.get("/internal/health/ready", async (_req, res) => {
  try {
    await checkDatabase();
    res.json({ status: "ok" });
  } catch {
    res.status(503).json({ status: "unavailable" });
  }
});

app.use(
  prefix,
  (req, res, next) => {
    if (!uuid.test(req.params.workspace)) return res.sendStatus(400);
    if (
      (req.headers.origin && req.headers.origin !== origin.origin) ||
      (!["GET", "HEAD"].includes(req.method) &&
        req.headers.origin !== origin.origin)
    )
      return res.sendStatus(403);
    const cookie = (req.headers.cookie ?? "")
      .split(";")
      .map((part) => part.trim())
      .find((part) => part.startsWith(sessionCookie + "="))
      ?.slice(sessionCookie.length + 1);
    if (!cookie) return res.sendStatus(401);
    res.locals.digest = createHash("sha256").update(cookie).digest("hex");
    next();
  },
  express.json({ limit: "24kb" }),
);

async function chat(req, res, sql, values = []) {
  const {
    rows: [row],
  } = await pool.query(sql, [
    req.params.workspace,
    res.locals.digest,
    ...values,
  ]);
  return row.result;
}

app.get(prefix + "/threads", async (req, res) => {
  const before = req.query.before;
  if (
    before !== undefined &&
    (typeof before !== "string" || !uuid.test(before))
  )
    return res.sendStatus(400);
  const rows = await chat(
    req,
    res,
    "SELECT list_chat_with_mentions($1,$2,$3) AS result",
    [before ?? null],
  );
  res.json({
    items: rows.slice(0, 50),
    next: rows.length > 50 ? rows[49].id : null,
  });
});
app.get(prefix + "/members", async (req, res) => {
  const search = req.query.q ?? "";
  if (
    typeof search !== "string" ||
    search.length > 100 ||
    search.includes("\0")
  )
    return res.sendStatus(400);
  res.json({
    items: await chat(
      req,
      res,
      "SELECT list_chat_members($1,$2,$3) AS result",
      [search.trim()],
    ),
  });
});
app.post(prefix + "/threads", async (req, res) => {
  const { id, title = null, members, is_channel = false } = req.body ?? {};
  if (
    typeof id !== "string" ||
    !uuid.test(id) ||
    typeof is_channel !== "boolean" ||
    (is_channel && title === null) ||
    (title !== null &&
      (typeof title !== "string" ||
        title.length > 100 ||
        !title.trim() ||
        title.includes("\0"))) ||
    !Array.isArray(members) ||
    members.length < 1 ||
    members.length > 19 ||
    members.some((member) => typeof member !== "string" || !uuid.test(member))
  )
    return res.sendStatus(400);
  const thread = await chat(
    req,
    res,
    is_channel
      ? "SELECT create_chat_channel($1,$2,$3,$4,$5) AS result"
      : "SELECT create_chat_thread($1,$2,$3,$4,$5) AS result",
    [id, title, members],
  );
  res.status(201).json({ id: thread });
});

app.param("thread", (_req, res, next, value) =>
  uuid.test(value) ? next() : res.sendStatus(400),
);
app.get(prefix + "/threads/:thread", async (req, res) => {
  const before = req.query.before;
  if (
    before !== undefined &&
    (typeof before !== "string" ||
      !/^[1-9]\d{0,9}$/.test(before) ||
      Number(before) > 2147483647)
  )
    return res.sendStatus(400);
  const { thread, messages } = await chat(
    req,
    res,
    "SELECT read_chat_with_details($1,$2,$3,$4) AS result",
    [req.params.thread, before ?? null],
  );
  res.json({
    thread:
      presenceEnabled && thread.contact
        ? { ...thread, presence_available: true }
        : thread,
    messages: messages.slice(0, 50),
    next: messages.length > 50 ? messages[49].seq : null,
  });
});
if (presenceEnabled) {
  app.get(prefix + "/threads/:thread/presence", async (req, res) => {
    res.json(
      await chat(
        req,
        res,
        "SELECT read_chat_direct_presence($1,$2,$3) AS result",
        [req.params.thread],
      ),
    );
  });
  app.all(prefix + "/threads/:thread/presence/:lease", async (req, res) => {
    const action = { POST: "start", PUT: "refresh", DELETE: "stop" }[
      req.method
    ];
    if (!action) return res.sendStatus(405);
    if (!uuid.test(req.params.lease)) return res.sendStatus(400);
    const active = await chat(
      req,
      res,
      "SELECT change_chat_direct_presence($1,$2,$3,$4,$5) AS result",
      [req.params.thread, req.params.lease, action],
    );
    res.status(active ? 204 : 409).end();
  });
  const prune = setInterval(() => {
    void pool.query("SELECT prune_chat_direct_presence()").catch(() => {
      console.warn("Expired Chat presence could not be cleared.");
    });
  }, 30_000);
  stop.signal.addEventListener("abort", () => clearInterval(prune), {
    once: true,
  });
}
app.put(prefix + "/threads/:thread/contact-block", async (req, res) => {
  const { blocked, revision } = req.body ?? {};
  if (
    typeof blocked !== "boolean" ||
    !Number.isInteger(revision) ||
    revision < 0 ||
    revision > 2147483647
  )
    return res.sendStatus(400);
  res.json(
    await chat(
      req,
      res,
      "SELECT change_chat_contact_block($1,$2,$3,$4,$5) AS result",
      [req.params.thread, blocked, revision],
    ),
  );
});
app.get(prefix + "/threads/:thread/channel-members", async (req, res) => {
  res.json(
    await chat(
      req,
      res,
      "SELECT read_chat_channel_roster($1,$2,$3) AS result",
      [req.params.thread],
    ),
  );
});
app.put(
  prefix + "/threads/:thread/channel-members/:member",
  async (req, res) => {
    const { present, revision } = req.body ?? {};
    if (
      !uuid.test(req.params.member) ||
      typeof present !== "boolean" ||
      !Number.isInteger(revision) ||
      revision < 0 ||
      revision > 2147483647
    )
      return res.sendStatus(400);
    res.json(
      await chat(
        req,
        res,
        "SELECT change_chat_channel_roster($1,$2,$3,$4,$5,$6) AS result",
        [req.params.thread, req.params.member, present, revision],
      ),
    );
  },
);
app.get(prefix + "/threads/:thread/mention-options", async (req, res) => {
  const search = req.query.q;
  if (
    typeof search !== "string" ||
    !search.trim() ||
    search.length > 100 ||
    search.includes("\0")
  )
    return res.sendStatus(400);
  res.json({
    items: await chat(
      req,
      res,
      "SELECT search_chat_mentions($1,$2,$3,$4) AS result",
      [req.params.thread, search.trim()],
    ),
  });
});
app.get(prefix + "/threads/:thread/file-options", async (req, res) => {
  const search = req.query.q;
  if (
    typeof search !== "string" ||
    !search.trim() ||
    search.length > 100 ||
    search.includes("\0")
  )
    return res.sendStatus(400);
  res.json({
    items: await chat(
      req,
      res,
      "SELECT chat_file_option($1,$2,$3,$4) AS result",
      [req.params.thread, search.trim()],
    ),
  });
});
app.get(prefix + "/threads/:thread/link-options", async (req, res) => {
  const search = req.query.q;
  if (
    typeof search !== "string" ||
    !search.trim() ||
    search.length > 100 ||
    search.includes("\0")
  )
    return res.sendStatus(400);
  res.json({
    items: await chat(
      req,
      res,
      "SELECT search_chat_links($1,$2,$3,$4) AS result",
      [req.params.thread, search.trim()],
    ),
  });
});
app.get(prefix + "/threads/:thread/resources", async (req, res) => {
  res.json(
    await chat(req, res, "SELECT read_chat_resources($1,$2,$3) AS result", [
      req.params.thread,
    ]),
  );
});
const linkKinds = ["task", "note", "meeting"];
const validSequence = (value) =>
  Number.isInteger(value) && value > 0 && value <= 2147483647;
/** In an address only plain digits count: the database refuses "1e3". */
const sequenceInPath = (text) =>
  /^[1-9]\d{0,9}$/.test(text) && validSequence(Number(text));
app.post(prefix + "/threads/:thread/messages", async (req, res) => {
  const {
    id,
    body,
    mentions = [],
    files = [],
    links = [],
    reply = null,
  } = req.body ?? {};
  if (
    typeof id !== "string" ||
    !uuid.test(id) ||
    typeof body !== "string" ||
    !body.trim() ||
    body.length > 4000 ||
    body.includes("\0") ||
    !Array.isArray(mentions) ||
    mentions.length > 10 ||
    mentions.some(
      (recipient) => typeof recipient !== "string" || !uuid.test(recipient),
    ) ||
    !Array.isArray(files) ||
    files.length > 5 ||
    files.some((file) => typeof file !== "string" || !uuid.test(file)) ||
    !Array.isArray(links) ||
    links.length > 5 ||
    links.some(
      (link) =>
        !linkKinds.includes(link?.kind) ||
        typeof link.id !== "string" ||
        !uuid.test(link.id),
    ) ||
    (reply !== null && !validSequence(reply))
  )
    return res.sendStatus(400);
  const seq = await chat(
    req,
    res,
    "SELECT send_chat_message_with_reply($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) AS result",
    [
      req.params.thread,
      id,
      body.trim(),
      mentions,
      files,
      links.map(({ kind }) => kind),
      links.map((link) => link.id),
      reply,
    ],
  );
  res.status(201).json({ seq });
});
app.all(
  prefix + "/threads/:thread/messages/:sequence/links/:kind/:resource",
  async (req, res) => {
    const { thread, sequence, kind, resource } = req.params;
    if (!["PUT", "DELETE"].includes(req.method)) return res.sendStatus(405);
    if (
      !sequenceInPath(sequence) ||
      !linkKinds.includes(kind) ||
      !uuid.test(resource)
    )
      return res.sendStatus(400);
    await chat(
      req,
      res,
      "SELECT set_chat_message_link($1,$2,$3,$4,$5,$6,$7) AS result",
      [thread, sequence, kind, resource, req.method === "PUT"],
    );
    res.status(204).end();
  },
);
app.all(prefix + "/threads/:thread/messages/:sequence", async (req, res) => {
  const { thread, sequence } = req.params;
  if (!["PUT", "DELETE"].includes(req.method)) return res.sendStatus(405);
  if (!sequenceInPath(sequence)) return res.sendStatus(400);
  if (req.method === "DELETE")
    await chat(
      req,
      res,
      "SELECT withdraw_chat_message($1,$2,$3,$4) AS result",
      [thread, sequence],
    );
  else {
    const body = req.body?.body;
    if (
      typeof body !== "string" ||
      !body.trim() ||
      body.length > 4000 ||
      body.includes("\0")
    )
      return res.sendStatus(400);
    await chat(req, res, "SELECT edit_chat_message($1,$2,$3,$4,$5) AS result", [
      thread,
      sequence,
      body.trim(),
    ]);
  }
  res.status(204).end();
});
app.all(
  prefix + "/threads/:thread/messages/:sequence/pin",
  async (req, res) => {
    const { thread, sequence } = req.params;
    if (!["PUT", "DELETE"].includes(req.method)) return res.sendStatus(405);
    if (!sequenceInPath(sequence)) return res.sendStatus(400);
    await chat(req, res, "SELECT set_chat_pin($1,$2,$3,$4,$5) AS result", [
      thread,
      sequence,
      req.method === "PUT",
    ]);
    res.status(204).end();
  },
);
app.get(prefix + "/threads/:thread/search", async (req, res) => {
  const query = req.query.q;
  if (
    typeof query !== "string" ||
    !query.trim() ||
    query.length > 100 ||
    query.includes("\0")
  )
    return res.sendStatus(400);
  res.json({
    items: await chat(
      req,
      res,
      "SELECT search_chat_thread($1,$2,$3,$4) AS result",
      [req.params.thread, query],
    ),
  });
});
app.put(prefix + "/threads/:thread/read", async (req, res) => {
  const seq = req.body?.seq;
  if (!Number.isInteger(seq) || seq < 1 || seq > 2147483647)
    return res.sendStatus(400);
  await chat(req, res, "SELECT mark_chat_read($1,$2,$3,$4) AS result", [
    req.params.thread,
    seq,
  ]);
  res.status(204).end();
});
const reactionCodes = [
  "like",
  "heart",
  "celebrate",
  "laugh",
  "wow",
  "sad",
  "thanks",
  "eyes",
  "done",
];
app.put(prefix + "/threads/:thread/reactions", async (req, res) => {
  const { seq, code, enabled } = req.body ?? {};
  if (
    !Number.isInteger(seq) ||
    seq < 1 ||
    seq > 2147483647 ||
    !reactionCodes.includes(code) ||
    typeof enabled !== "boolean"
  )
    return res.sendStatus(400);
  const reactions = await chat(
    req,
    res,
    "SELECT set_chat_reaction($1,$2,$3,$4,$5,$6) AS result",
    [req.params.thread, seq, code, enabled],
  );
  res.json({ reactions });
});
app.put(
  prefix + "/threads/:thread/messages/:sequence/moderation",
  async (req, res) => {
    const { sequence } = req.params;
    if (!sequenceInPath(sequence)) return res.sendStatus(400);
    await chat(
      req,
      res,
      "SELECT moderate_chat_channel_message($1,$2,$3,$4) AS result",
      [req.params.thread, sequence],
    );
    res.status(204).end();
  },
);
app.delete(prefix + "/threads/:thread/membership", async (req, res) => {
  await chat(req, res, "SELECT leave_chat_group($1,$2,$3) AS result", [
    req.params.thread,
  ]);
  res.status(204).end();
});

app.get(prefix + "/events", async (req, res) => {
  if (activeStreams >= 100) return res.sendStatus(503);
  activeStreams++;
  const closed = new AbortController();
  const signal = AbortSignal.any([
    stop.signal,
    closed.signal,
    AbortSignal.timeout(55_000),
  ]);
  res.once("close", () => closed.abort());
  const snapshot = () =>
    chat(req, res, "SELECT chat_event_revision($1,$2) AS result");
  try {
    let previous = await snapshot();
    if (signal.aborted) return;
    res.set({
      "Content-Type": "text/event-stream",
      // The front end compresses proxied responses, which holds events back.
      "Cache-Control": "private, no-store, no-transform",
      "X-Accel-Buffering": "no",
    });
    res.write("retry: 1500\nevent: update\ndata: {}\n\n");
    while (!signal.aborted) {
      await wait(1000, undefined, { signal });
      const current = await snapshot();
      if (current !== previous) {
        previous = current;
        if (!res.write("event: update\ndata: {}\n\n")) break;
      } else if (!res.write(": connected\n\n")) break;
    }
  } catch (error) {
    if (!res.headersSent && !signal.aborted) throw error;
    if (
      !signal.aborted &&
      (errors[error.code] === 401 || errors[error.code] === 403)
    )
      res.write("event: revoked\ndata: {}\n\n");
  } finally {
    activeStreams--;
    if (res.headersSent && !res.writableEnded) res.end();
  }
});

app.use((error, _req, res, _next) => {
  const status =
    errors[error.code] ??
    (error.status === 413 ? 413 : error.status === 400 ? 400 : 503);
  if (status === 503) console.warn("Chat request could not be completed.");
  if (status === 429 && !res.headersSent) res.set("Retry-After", "30");
  if (!res.headersSent) res.status(status).json({ status });
});
const server = app.listen(port, "127.0.0.1");
for (const name of ["SIGINT", "SIGTERM"]) {
  process.once(name, () => {
    if (stop.signal.aborted) return;
    stop.abort();
    server.close(() => void pool.end());
  });
}
