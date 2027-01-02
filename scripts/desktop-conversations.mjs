import { execFile } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { chatGrants } from "../backend/scripts/chat-access.mjs";

/** The media server of the calls, or nothing when this package has none. */
const mediaServer = path.resolve(
  process.platform === "win32" ? "livekit-server.exe" : "livekit-server",
);
/** It can also be too recent for the system of this computer. */
export const callsAvailable = () =>
  promisify(execFile)(mediaServer, ["--version"], {
    timeout: 10_000,
    windowsHide: true,
  }).then(
    () => true,
    () => false,
  );
export const chatRole = "chat_service";

/** Secrets of the chat and of the calls, and the identity of the colleague. */
export async function conversationSecrets(directory) {
  const file = path.join(directory, "conversations.json");
  let secrets;
  try {
    secrets = JSON.parse(await readFile(file, "utf8"));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    secrets = {
      chat: randomBytes(32).toString("hex"),
      colleague: randomUUID(),
    };
    await writeFile(file, JSON.stringify(secrets), { flag: "wx", mode: 0o600 });
  }
  if (
    !/^[a-f0-9]{64}$/.test(secrets.chat) ||
    !/^[a-f0-9-]{36}$/.test(secrets.colleague)
  )
    throw new Error("The configuration of the messages is invalid.");
  return {
    ...secrets,
    // The media server keeps nothing, so its keys last for one visit.
    mediaKey: "forma",
    mediaSecret: randomBytes(32).toString("hex"),
  };
}

/**
 * Gives the chat its own role and adds both areas to the workspace, unless
 * somebody has already switched them off there.
 */
export async function prepareConversations(db, { chat }, workspace) {
  const { rowCount } = await db.query(
    "SELECT 1 FROM pg_roles WHERE rolname=$1",
    [chatRole],
  );
  if (!rowCount)
    await db.query(
      `CREATE ROLE ${chatRole} LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD '${chat}'`,
    );
  await db.query(`GRANT CONNECT ON DATABASE postgres TO ${chatRole}`);
  await db.query(chatGrants(chatRole));
  await db.query(
    `INSERT INTO workspace_modules(workspace_id,module)
     SELECT $1,module FROM unnest(ARRAY['chat','meetings']) AS module
     WHERE NOT EXISTS (SELECT FROM workspace_module_changes c
       WHERE c.workspace_id=$1 AND c.module=module.module)
     ON CONFLICT DO NOTHING`,
    [workspace],
  );
}

/** The simulated colleague joins the workspace, or leaves it with its chats kept. */
export async function setColleague(db, { colleague }, workspace, on) {
  if (on)
    await db.query(
      `INSERT INTO identities(id,issuer,subject,name)
       VALUES($1::uuid,'forma-desktop-demo',$1::uuid::text,'Giulia Rinaldi (demo)')
       ON CONFLICT(id) DO NOTHING`,
      [colleague],
    );
  await db.query(
    on
      ? `INSERT INTO memberships(workspace_id,user_id) VALUES($1,$2)
         ON CONFLICT(workspace_id,user_id) DO UPDATE SET active=true WHERE NOT memberships.active`
      : "UPDATE memberships SET active=false WHERE workspace_id=$1 AND user_id=$2 AND active",
    [workspace, colleague],
  );
  // What a member needs to invite somebody to a meeting, while Giulia is here.
  for (const table of [
    "workspace_calendar_publishers",
    "workspace_member_directory_readers",
  ])
    await db.query(
      on
        ? `INSERT INTO ${table}(workspace_id,user_id) VALUES($1,$2) ON CONFLICT DO NOTHING`
        : `DELETE FROM ${table} WHERE workspace_id=$1 AND user_id=$2`,
      [workspace, colleague],
    );
  if (!on) await db.query("DELETE FROM sessions WHERE user_id=$1", [colleague]);
}

/** Calls stay on this computer: every address of the server is the loopback. */
export const mediaServerCommand = (
  { mediaKey, mediaSecret },
  port,
  udpPort,
) => ({
  command: mediaServer,
  args: [
    "--bind=127.0.0.1",
    "--node-ip=127.0.0.1",
    "--config-body=" +
      JSON.stringify({
        port,
        rtc: {
          udp_port: udpPort,
          // The listener for TCP would answer on every network.
          tcp_port: 0,
          enable_loopback_candidate: true,
          interfaces: { includes: ["lo0", "lo"] },
          // Otherwise browsers would ask public servers for their address.
          // Nobody answers here. The server's own port would silence it.
          stun_servers: ["127.0.0.1:9"],
        },
        logging: { level: "warn" },
      }),
  ],
  // Keys stay out of the process list.
  env: { LIVEKIT_KEYS: `${mediaKey}: ${mediaSecret}` },
});
