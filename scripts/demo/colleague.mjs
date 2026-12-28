// Local demonstration: a simulated colleague who writes and answers, and a desk
// that is not empty. It uses the same API as the interface. The database
// connection only finds the local accounts in use and opens their sessions.
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { setTimeout as wait } from "node:timers/promises";
import pg from "pg";
import readXlsxFile from "../../frontend/node_modules/read-excel-file/universal-single-thread/index.js";
import { notePdf } from "../../frontend/app/(faldone)/pdf/note-pdf.ts";
import { readWorkbook } from "../../frontend/app/(faldone)/spese/workbook.ts";
import { speakIn } from "./voice.mjs";
import { workbook } from "./workbook.mjs";
import { answerTo, orderRows, words } from "./words.mjs";

const { DEMO_ORIGIN, DEMO_API, DEMO_CHAT, DEMO_DATABASE_PORT } = process.env;
if (process.env.NODE_ENV === "production")
  throw new Error("The demonstration runs on local development data only.");
const keys = JSON.parse(await readFile(".local/database.json", "utf8"));
const pool = new pg.Pool({
  host: "127.0.0.1",
  port: Number(DEMO_DATABASE_PORT),
  user: "local_owner",
  password: keys.admin,
  database: "postgres",
  max: 2,
});
pool.on("error", () => undefined);
const memory = ".local/demo.json";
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

const folder = (person, base, title, parent = null) => {
  const id = randomUUID();
  return person
    .call("PUT", `${base}/storage/folders/${id}`, {
      name: title,
      scope: "personal",
      access_mode: "read",
      revision: 0,
      ...(parent && { parent_id: parent }),
    })
    .then(() => id);
};
/** Keeps a file under an address of the API, and gives back its identifier. */
const upload = async (person, address, filename, bytes) => {
  const id = randomUUID();
  await person.call("PUT", `${address}/${id}`, {
    filename,
    data: Buffer.from(bytes).toString("base64"),
  });
  return id;
};
const filesOf = (base, where) => `${base}/storage/folders/${where}/files`;
/** An order as the import of Spese reads it, with the words of the reader. */
async function readOrder(bytes, language) {
  const sheets = await readXlsxFile(new Uint8Array(bytes).buffer);
  const { order } = readWorkbook(
    sheets.map(({ sheet, data }) => ({ name: sheet, rows: data })),
  );
  const phrases =
    language === "en"
      ? {}
      : JSON.parse(
          await readFile(`frontend/app/languages/${language}.json`, "utf8"),
        );
  const category = (key) => phrases[key] ?? key;
  return {
    description: `${order.title}, ${order.supplier}`,
    spent_on: order.day,
    amount: order.amount,
    currency: order.currency,
    category: category(order.lines[0].category),
    project_id: null,
    lines: order.lines.map((line) => ({
      ...line,
      category: category(line.category),
    })),
  };
}
const complexOrder = new URL("complex-order.xlsx", import.meta.url);
const instant = (time) => new Date(time).toISOString().replace(/\.\d+/, "");

/** Each step runs once for a workspace. */
const steps = {
  async colleague({ peer, base, owner }) {
    // Outside the demonstration the name of an account comes from its provider.
    await pool.query("UPDATE identities SET name=$2 WHERE id=$1", [
      peer.id,
      name,
    ]);
    const { projects } = await owner.call("GET", base + "/overview");
    const portal = projects.find(
      (project) => project.name === "Portale clienti",
    );
    if (portal)
      await owner.call(
        "PUT",
        `${base}/projects/${portal.id}/members/${peer.id}`,
        { role: "member", version: 0 },
      );
  },
  async desk({ owner, base, own, kept }) {
    const [clients, contracts, orders, ideas] = own.folders;
    const root = await folder(owner, base, clients);
    kept.contracts = await folder(owner, base, contracts, root);
    kept.orders = await folder(owner, base, orders, root);
    await folder(owner, base, ideas);
    const note = await owner.call("POST", base + "/notes/import", {
      title: own.note[0],
      markdown: own.note[1],
    });
    await owner.call("PUT", `${base}/desk/notes/${note.id}`, {
      folder_id: root,
    });
  },
  async guide({ owner, base, own }) {
    // A page with every format of the editor.
    const [title, markdown] = own.guide;
    await owner.call("POST", base + "/notes/import", { title, markdown });
  },
  async files({ owner, base, own, kept }) {
    if (!kept.contracts) throw new Error("The folders are missing.");
    const { bytes } = await notePdf(...own.contract);
    kept.contract = await upload(
      owner,
      filesOf(base, kept.contracts),
      own.contract[0] + ".pdf",
      bytes,
    );
  },
  async order({ owner, base, own, language, today }) {
    const bytes = workbook({ [own.order[0]]: orderRows(language, today) });
    await owner.create(
      base + "/finance/expenses",
      await readOrder(bytes, language),
    );
  },
  async complex({ owner, base, kept, language }) {
    // Four sheets with sections, discounts, two rates of VAT and formulas.
    const bytes = await readFile(complexOrder);
    kept.expense ??= (
      await owner.create(
        base + "/finance/expenses",
        await readOrder(bytes, language),
      )
    ).id;
    await upload(
      owner,
      `${base}/finance/expenses/${kept.expense}/receipts`,
      "Ordine 2026-118.xlsx",
      bytes,
    );
    if (kept.orders)
      await upload(
        owner,
        filesOf(base, kept.orders),
        "Ordine 2026-118.xlsx",
        bytes,
      );
  },
  async calendar({ owner, base, own, today }) {
    const at = (days, time) =>
      new Date(
        Date.parse(`${today}T${time}:00Z`) + days * 86400000,
      ).toISOString();
    const [lunch, review, focus] = own.events;
    for (const [title, start, end] of [
      [lunch, at(0, "12:00"), at(0, "13:00")],
      [focus, at(1, "08:00"), at(1, "10:00")],
      [review, at(2, "14:00"), at(2, "15:30")],
      [lunch, at(7, "12:00"), at(7, "13:00")],
    ])
      await owner.create(base + "/calendar/events", {
        title,
        kind: "timed",
        starts_at: instant(start),
        ends_at: instant(end),
        time_zone: "Europe/Rome",
        visibility: "personal",
      });
  },
  async meeting({ owner, peer, base, own }) {
    // The next half hour that leaves some time to look around.
    const half = 1800000;
    const start = Math.ceil((Date.now() + half) / half) * half;
    await owner.create(base + "/meetings", {
      title: own.meeting,
      agenda: "",
      project_id: null,
      starts_at: new Date(start).toISOString(),
      ends_at: new Date(start + half).toISOString(),
      time_zone: "Europe/Rome",
      participant_ids: [peer.id],
      e2ee: false,
    });
  },
  async tasks({ owner, base, own, kept, today }) {
    // The first look sets the moment after which a task is new.
    await owner.call("GET", base + "/signals");
    const { projects } = await owner.call("GET", base + "/overview");
    const project = (
      projects.find((one) => one.name === "Portale clienti") ?? projects[0]
    )?.id;
    if (!project) return;
    const add = async (title, days, more = {}) =>
      (
        await owner.create(base + "/tasks", {
          title,
          project_id: project,
          due: new Date(Date.parse(today) + days * 86400000)
            .toISOString()
            .slice(0, 10),
          priority: "Media",
          ...more,
        })
      ).id;
    const [sign] = [
      await add(own.tasks[0], 1, { priority: "Alta" }),
      await add(own.tasks[1], 2, { priority: "Alta" }),
    ];
    // A tree for the board: parts of a whole, and tasks that wait for others.
    const { plan } = own;
    const release = await add(plan.release, 18, {
      milestone: true,
      priority: "Alta",
    });
    const design = await add(plan.design, 3, {
      parent_id: release,
      checklist: plan.steps.map((text, at) => ({
        id: randomUUID(),
        text,
        checked: at < 2,
      })),
    });
    await add(plan.logos, -1, { parent_id: design });
    await add(plan.look, 1, { parent_id: design });
    const texts = await add(plan.texts, 5, { parent_id: release });
    const trial = await add(plan.trial, 9, {
      parent_id: release,
      priority: "Urgente",
    });
    for (const [task, first] of [
      [texts, design],
      [trial, texts],
    ])
      await owner.create(`${base}/tasks/${task}/relationships/dependencies`, {
        task_id: first,
      });
    kept.sign = sign;
  },
  async papers({ owner, base, kept }) {
    if (!kept.contract || !kept.sign) throw new Error("The files are missing.");
    await owner.create(`${base}/tasks/${kept.sign}/links`, {
      kind: "file",
      resource_id: kept.contract,
    });
  },
};

/** Two files in one archive, which the reader accepts or refuses. */
async function sendParcel(peer, base, reader, own) {
  const { name: title, text, questions, note } = own.parcel;
  const from = await folder(peer, base, title);
  const { bytes } = await notePdf(...text);
  const files = [
    await upload(peer, filesOf(base, from), text[0] + ".pdf", bytes),
    await upload(
      peer,
      filesOf(base, from),
      questions[0] + ".txt",
      Buffer.from(questions[1]),
    ),
  ];
  await peer.call("POST", base + "/storage/transfers", {
    id: randomUUID(),
    recipient_id: reader,
    message: note,
    archive: title + ".zip",
    files,
  });
}
/** Files for the simulated colleague are welcome. */
async function acceptFiles(peer, base) {
  const { items } = await peer.call("GET", base + "/storage/transfers");
  const waiting = items.filter(({ own, status }) => !own && status === "sent");
  for (const { id, items: files } of waiting)
    await peer.call("POST", `${base}/storage/transfers/${id}/accept`, {
      name: files[0].name.slice(0, 100),
    });
  return waiting.length > 0;
}
const ringing = 14_000;

/** Prepares a workspace, then writes and answers until the account goes away. */
async function accompany({ workspace, owner: ownerId, peer: peerId }, alive) {
  const base = "workspaces/" + workspace;
  const kept = (given[workspace] ??= { steps: [] });
  const speech = async () => {
    const { rows } = await pool.query(
      "SELECT language FROM profile_preferences WHERE user_id=$1",
      [ownerId],
    );
    return rows[0] && (words[rows[0].language] ? rows[0].language : "en");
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
    const owner = await person(ownerId, 1);
    const language = (await speech()) ?? "en";
    const today = new Date().toISOString().slice(0, 10);
    try {
      for (const [step, run] of missing())
        try {
          const own = words[language];
          await run({ owner, peer, base, own, kept, language, today });
          kept.steps.push(step);
        } catch (error) {
          if (tries === triesLimit - 1)
            console.warn(
              `Demonstration: "${step}" was left out. ${error.message}`,
            );
        }
    } finally {
      await owner.leave();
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
      if (await acceptFiles(peer, base).catch(() => false))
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
    if (turn >= 2 && !kept.parcel && Date.now() >= parcelTime) {
      // The storage starts late, so a parcel that stays here tries again.
      parcelTime = Date.now() + 30_000;
      kept.parcel = await sendParcel(peer, base, ownerId, await speak()).then(
        () => true,
        () => false,
      );
      await remember();
    }
    if (turn >= 3 && !kept.called) {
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
      );
      await say(thread.id, answer, { reply: seq }).catch(() =>
        say(thread.id, answer),
      );
      unanswered = 0;
      next = Math.max(next, Date.now() + 60_000);
    }
    if (Date.now() >= next && unanswered < quietLimit) {
      const own = words[(await speech()) ?? "en"];
      const room = items.find(({ project_id }) => project_id)?.id;
      const first = own.first[turn];
      if (first) await say(kept.thread, first);
      else if (turn === own.first.length && room) await call(room, own.project);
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
