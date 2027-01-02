// A simulated colleague who writes, answers and calls. It uses the same API as
// the interface. The database connection only finds the local accounts in use
// and opens their sessions. The local demonstration also fills the desk. In the
// desktop app the workspace belongs to its reader, so nothing else is added.
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { setTimeout as wait } from "node:timers/promises";
import pg from "../../backend/node_modules/pg/esm/index.mjs";
import { speakIn } from "./voice.mjs";
import { answerTo, words } from "./words.mjs";

const { DEMO_ORIGIN, DEMO_API, DEMO_CHAT, DEMO_DATABASE_PORT } = process.env;
/** The one workspace of the desktop app. */
const app = process.env.DEMO_WORKSPACE && {
  workspace: process.env.DEMO_WORKSPACE,
  owner: process.env.DEMO_OWNER,
  peer: process.env.DEMO_PEER,
};
if (!app && process.env.NODE_ENV === "production")
  throw new Error("The demonstration runs on local development data only.");
const local = async () => ({
  host: "127.0.0.1",
  port: Number(DEMO_DATABASE_PORT),
  user: "local_owner",
  password: JSON.parse(await readFile(".local/database.json", "utf8")).admin,
  database: "postgres",
});
const pool = new pg.Pool({
  ...(app
    ? { connectionString: process.env.DEMO_DATABASE_URL }
    : await local()),
  max: 2,
});
pool.on("error", () => undefined);
const desk = app ? null : await import("./desk.mjs");
const memory = process.env.DEMO_MEMORY ?? ".local/demo.json";
/** What each workspace has received, so that nothing comes twice. */
const given = await readFile(memory, "utf8").then(JSON.parse, () => ({}));
const remember = () =>
  writeFile(memory, JSON.stringify(given), { mode: 0o600 });
const name = "Giulia Rinaldi (demo)";
const quietLimit = 5;
const triesLimit = 6;

/** A person of the demonstration, with a session of their own. */
async function person(id, hours) {
  const token = randomBytes(32).toString("hex");
  const digest = createHash("sha256").update(token).digest("hex");
  await pool.query(
    `INSERT INTO sessions(digest,user_id,expires_at,browser_family,authenticated_at,membership_mfa)
     VALUES($1,$2,now()+make_interval(hours => $3),'Other',now(),true)`,
    [digest, id, hours],
  );
  const send = async (base, method, path, body, headers = {}) => {
    const response = await fetch(base + path, {
      method,
      headers: {
        Origin: DEMO_ORIGIN,
        Cookie: "forma_session=" + token,
        ...(app && { "X-Forma-Desktop-Key": process.env.FORMA_DESKTOP_KEY }),
        ...(body && { "Content-Type": "application/json" }),
        ...headers,
      },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(20_000),
    });
    const text = await response.text();
    if (!response.ok)
      throw new Error(
        `${method} ${path.replace(/[0-9a-f-]{36}/g, "…")} ${response.status}`,
      );
    return text ? JSON.parse(text) : null;
  };
  return {
    id,
    token,
    call: (method, path, body) =>
      send(DEMO_API + "/api/v1/", method, path, body),
    create: (path, body) =>
      send(DEMO_API + "/api/v1/", "POST", path, body, {
        "Idempotency-Key": randomUUID(),
      }),
    chat: (method, path, body) =>
      send(DEMO_CHAT + "/api/chat/v1/", method, path, body),
    leave: () => pool.query("DELETE FROM sessions WHERE digest=$1", [digest]),
  };
}

/** The local accounts that have a browser open, with their simulated colleague. */
async function accounts() {
  if (app) {
    const { rowCount } = await pool.query(
      "SELECT 1 FROM sessions WHERE user_id=$1 AND expires_at>now() LIMIT 1",
      [app.owner],
    );
    return rowCount ? [app] : [];
  }
  const { rows } = await pool.query(
    `SELECT g.workspace_id AS workspace,g.operator_id AS owner,g.member_id AS peer
     FROM workspace_membership_lifecycle_grants g
     JOIN workspaces w ON w.id=g.workspace_id AND w.name='Studio Atlas'
     JOIN identities o ON o.id=g.operator_id AND o.issuer='local-development'
     JOIN identities p ON p.id=g.member_id AND p.issuer='local-development'
     JOIN memberships m ON (m.workspace_id,m.user_id)=(g.workspace_id,p.id) AND m.active
     JOIN LATERAL (SELECT max(created_at) AS at FROM sessions s
       WHERE s.user_id=g.operator_id AND s.expires_at>now()) s ON s.at IS NOT NULL
     ORDER BY s.at DESC LIMIT 6`,
  );
  return rows;
}

// DEMO-2026, as the entry page reads it.
const invitationCode = createHash("sha256").update("DEM02026").digest("hex");
let invited = null;
/**
 * Keeps one invitation open with a fixed code, so that a second person can join
 * the workspace in use. A new window that signs in by itself does not take the
 * invitation away from somebody who is at work.
 */
async function keepInvitation() {
  const { rows } = await pool.query(
    `SELECT g.workspace_id AS workspace,g.operator_id AS owner,
       max(s.last_active_at)>now()-interval '3 minutes' AS busy
     FROM workspace_membership_lifecycle_grants g
     JOIN workspaces w ON w.id=g.workspace_id AND w.name='Studio Atlas' AND w.active
     JOIN identities o ON o.id=g.operator_id AND o.issuer='local-development'
     JOIN sessions s ON s.user_id=o.id AND s.expires_at>now()
       AND s.browser_family NOT IN ('Other','Unknown')
     GROUP BY 1,2 ORDER BY max(s.last_active_at) DESC LIMIT 50`,
  );
  const place =
    rows.find(({ workspace, busy }) => busy && workspace === invited) ??
    rows[0];
  if (!place) return;
  invited = place.workspace;
  await pool.query(
    `UPDATE workspace_invitations SET cancelled_at=now()
     WHERE code_digest=$1 AND accepted_at IS NULL AND cancelled_at IS NULL
       AND (workspace_id<>$2 OR expires_at<now()+interval '1 hour')`,
    [invitationCode, place.workspace],
  );
  await pool.query(
    `INSERT INTO workspace_invitations(workspace_id,issuer_id,recipient_email,token_digest,code_digest)
     SELECT $2,$3,'guest.demo@example.test',$4,$1
     WHERE NOT EXISTS (SELECT FROM workspace_invitations
       WHERE code_digest=$1 AND accepted_at IS NULL AND cancelled_at IS NULL)`,
    [
      invitationCode,
      place.workspace,
      place.owner,
      createHash("sha256").update(randomBytes(32)).digest("hex"),
    ],
  );
  const { rows: guests } = await pool.query(
    `SELECT i.accepted_by AS id,p.id AS project FROM workspace_invitations i
     JOIN projects p ON p.workspace_id=i.workspace_id AND p.name='Portale clienti'
     WHERE i.workspace_id=$1 AND i.code_digest=$2 AND i.accepted_by IS NOT NULL
       AND NOT EXISTS (SELECT FROM project_members m
         WHERE m.workspace_id=p.workspace_id AND m.project_id=p.id AND m.user_id=i.accepted_by)`,
    [place.workspace, invitationCode],
  );
  if (!guests.length) return;
  const owner = await person(place.owner, 1);
  try {
    for (const { id, project } of guests) {
      const path = `workspaces/${place.workspace}/projects/${project}`;
      const { version } = await owner.call("GET", path + "/team");
      await owner.call("PUT", `${path}/members/${id}`, {
        role: "member",
        version,
      });
    }
  } finally {
    await owner.leave();
  }
}

/** Each step runs once for a workspace. */
const steps = {
  async name({ peer }) {
    // Outside the demonstration the name of an account comes from its provider.
    await pool.query("UPDATE identities SET name=$2 WHERE id=$1", [
      peer.id,
      name,
    ]);
  },
  async meeting({ owner, ownerId, peer, base, own }) {
    // The next half hour that leaves some time to look around.
    const half = 1800000;
    const start = Math.ceil((Date.now() + half) / half) * half;
    await (owner ?? peer).create(base + "/meetings", {
      title: own.meeting,
      agenda: "",
      project_id: null,
      starts_at: new Date(start).toISOString(),
      ends_at: new Date(start + half).toISOString(),
      time_zone: "Europe/Rome",
      participant_ids: [owner ? peer.id : ownerId],
      e2ee: false,
    });
  },
  ...desk?.steps,
};
const ringing = 14_000;

/** What to write. In the app, only what does not speak of the sample desk. */
function linesOf(language) {
  const { first, project, idle } = words[language];
  if (desk) return { first, project, idle };
  return { first: [first[0], idle[1]], idle: [idle[3]] };
}

/** Prepares a workspace, then writes and answers until the account goes away. */
async function accompany({ workspace, owner: ownerId, peer: peerId }, alive) {
  const base = "workspaces/" + workspace;
  const kept = (given[workspace] ??= { steps: [] });
  const speech = async () => {
    const { rows } = await pool.query(
      "SELECT language FROM profile_preferences WHERE user_id=$1",
      [ownerId],
    );
    const chosen = rows[0]?.language ?? process.env.DEMO_LANGUAGE;
    return chosen && (words[chosen] ? chosen : "en");
  };
  // A new account chooses its language first. Then the texts can follow it.
  for (let tries = 0; tries < 20 && alive() && !(await speech()); tries++)
    await wait(1000);
  const peer = await person(peerId, 24);
  const missing = () =>
    Object.entries(steps).filter(([step]) => !kept.steps.includes(step));
  // The storage of files takes a minute to start, so what fails is tried again.
  let tries = 0;
  let again = 0;
  const prepare = async () => {
    const owner = desk && (await person(ownerId, 1));
    const language = (await speech()) ?? "en";
    const today = new Date().toISOString().slice(0, 10);
    try {
      for (const [step, run] of missing())
        try {
          const own = words[language];
          await run({
            owner,
            ownerId,
            peer,
            base,
            own,
            kept,
            language,
            today,
          });
          kept.steps.push(step);
        } catch (error) {
          if (tries === triesLimit - 1)
            console.warn(
              `Demonstration: "${step}" was left out. ${error.message}`,
            );
        }
    } finally {
      await owner?.leave();
    }
    await remember();
    tries++;
    again = Date.now() + 30_000;
  };
  await prepare();
  if (!kept.thread) {
    kept.thread = (
      await peer.chat("POST", base + "/threads", {
        id: randomUUID(),
        members: [ownerId],
      })
    ).id;
    await remember();
  }
  const say = (thread, body, more = {}) =>
    peer.chat("POST", `${base}/threads/${thread}/messages`, {
      id: randomUUID(),
      body,
      ...more,
    });
  /** Calls the reader by name, so that the message stands out in the list. */
  const call = async (thread, body) => {
    const { rows } = await pool.query(
      "SELECT name FROM identities WHERE id=$1",
      [ownerId],
    );
    await say(thread, `@${rows[0].name} ${body}`, { mentions: [ownerId] });
  };
  const speak = async () => words[(await speech()) ?? "en"];
  const leaveCall = (id) =>
    peer.call("POST", `${base}/calls/${id}/leave`).catch(() => null);
  const speakOn = async (grant, video) =>
    speakIn(grant, {
      origin: DEMO_ORIGIN,
      token: peer.token,
      video,
      text: (await speak()).greeting,
      language: (await speech()) ?? "en",
    });
  /** Answers after a few rings. Without a browser it declines and says why. */
  const takeCall = async ({ id, thread_id, video }) => {
    await wait(1000);
    const grant = await peer
      .call("POST", `${base}/calls/${id}/join`)
      .catch(() => null);
    // The reader has hung up meanwhile.
    if (!grant) return;
    try {
      await speakOn(grant, video);
      await leaveCall(id);
    } catch (error) {
      console.warn("Demonstration: no voice. " + error.message);
      await leaveCall(id);
      if (thread_id === kept.thread)
        await say(kept.thread, (await speak()).busy).catch(() => null);
    }
  };
  /** Rings once, talks to who answers and gives up after a while. */
  const callReader = async () => {
    const id = randomUUID();
    const grant = await peer
      .call("POST", base + "/calls", {
        id,
        thread_id: kept.thread,
        video: false,
      })
      .catch(() => null);
    if (!grant) return;
    const talk = speakOn(grant, false).catch(() => null);
    await wait(ringing);
    const { items } = await peer
      .call("GET", base + "/calls")
      .catch(() => ({ items: [] }));
    if (items.some((one) => one.id === id && one.answered_at)) await talk;
    await leaveCall(id);
    await say(kept.thread, (await speak()).called).catch(() => null);
  };
  /** Messages in a row that got no answer. Somebody busy is left alone. */
  let unanswered = 0;
  let turn = kept.said ?? 0;
  let next = Date.now() + (turn ? 60_000 : 6_000);
  let look = 0;
  let parcelTime = 0;
  while (alive()) {
    if (Date.now() >= look) {
      look = Date.now() + 4_000;
      // The storage and the calls can be off. The messages go on without them.
      if (await desk?.acceptFiles(peer, base).catch(() => false))
        await say(kept.thread, (await speak()).taken);
      const { items: calls } = await peer
        .call("GET", base + "/calls")
        .catch(() => ({ items: [] }));
      for (const { id, thread_id, caller, video } of calls) {
        if (caller.id === peerId || kept.refused === id) continue;
        kept.refused = id;
        // A call lasts for a while, and the messages go on meanwhile.
        void takeCall({ id, thread_id, video });
      }
    }
    if (desk && turn >= 2 && !kept.parcel && Date.now() >= parcelTime) {
      // The storage starts late, so a parcel that stays here tries again.
      parcelTime = Date.now() + 30_000;
      kept.parcel = await desk
        .sendParcel(peer, base, ownerId, await speak())
        .then(
          () => true,
          () => false,
        );
      await remember();
    }
    if (turn >= (app ? 2 : 3) && !kept.called) {
      kept.called = true;
      await remember();
      void callReader();
    }
    if (missing().length && tries < triesLimit && Date.now() >= again)
      await prepare();
    const { items } = await peer.chat("GET", base + "/threads");
    for (const thread of items) {
      const direct = thread.id === kept.thread;
      if (
        !thread.last ||
        thread.last.own ||
        thread.last_seq <= (kept[thread.id] ?? 0)
      )
        continue;
      kept[thread.id] = thread.last_seq;
      await peer.chat("PUT", `${base}/threads/${thread.id}/read`, {
        seq: thread.last_seq,
      });
      await remember();
      if (!direct && !/giulia/i.test(thread.last.body ?? "")) continue;
      const seq = thread.last_seq;
      await wait(1500 + Math.random() * 2000);
      // The message may be gone meanwhile, and the answer still arrives.
      await peer
        .chat("PUT", `${base}/threads/${thread.id}/reactions`, {
          seq,
          code: "like",
          enabled: true,
        })
        .catch(() => undefined);
      const answer = answerTo(
        thread.last.body ?? "",
        (await speech()) ?? "en",
        seq,
        Boolean(desk),
      );
      await say(thread.id, answer, { reply: seq }).catch(() =>
        say(thread.id, answer),
      );
      unanswered = 0;
      next = Math.max(next, Date.now() + 60_000);
    }
    const own = linesOf((await speech()) ?? "en");
    // In the app everything is said once.
    const silent = app && turn >= own.first.length + own.idle.length;
    if (Date.now() >= next && unanswered < quietLimit && !silent) {
      const room = items.find(({ project_id }) => project_id)?.id;
      const first = own.first[turn];
      if (first) await say(kept.thread, first);
      else if (turn === own.first.length && room && own.project)
        await call(room, own.project);
      else await say(kept.thread, own.idle[turn % own.idle.length]);
      turn++;
      unanswered++;
      kept.said = turn;
      await remember();
      next = Date.now() + (turn < 3 ? 25_000 : 240_000);
    }
    await wait(1500);
  }
}

const present = new Map();
for (;;) {
  if (!app)
    await keepInvitation().catch((error) => {
      if (present.size) console.warn("Demonstration: " + error.message);
    });
  try {
    const active = new Set();
    for (const account of await accounts()) {
      active.add(account.workspace);
      if (present.has(account.workspace)) continue;
      const state = { on: true };
      present.set(account.workspace, state);
      void accompany(account, () => state.on)
        .catch((error) => console.warn("Demonstration: " + error.message))
        .finally(() => {
          // A service that restarts gets another try a little later.
          setTimeout(() => present.delete(account.workspace), 15_000);
        });
    }
    for (const [workspace, state] of present)
      if (!active.has(workspace)) state.on = false;
  } catch {
    // The database closes before this process when the application stops.
  }
  await wait(4000);
}
