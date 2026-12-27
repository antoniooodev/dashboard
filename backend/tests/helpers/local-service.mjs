// A service with its own database for one test, and people who can use it.
import { spawn } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { createServer as createSocketServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import pg from "pg";
import { startLocalDatabase } from "../../scripts/local-database.mjs";

/** Objects in memory. Every scan answers that the file is clean. */
async function startStorage(port, scannerPort) {
  const objects = new Map();
  const storage = createServer((request, response) => {
    const key = new URL(request.url, "http://127.0.0.1").pathname;
    const parts = [];
    request.on("data", (part) => parts.push(part));
    request.on("end", () => {
      if (request.method === "PUT") {
        objects.set(key, Buffer.concat(parts));
        return response.writeHead(200, { etag: '"synthetic"' }).end();
      }
      if (request.method === "DELETE") {
        objects.delete(key);
        return response.writeHead(204).end();
      }
      const bytes = objects.get(key);
      if (!bytes) return response.writeHead(404).end();
      response.writeHead(200, { "content-length": bytes.length }).end(bytes);
    });
  });
  const scanner = createSocketServer((socket) => {
    let tail = Buffer.alloc(0);
    socket.on("error", () => undefined);
    socket.on("data", (part) => {
      tail = Buffer.concat([tail, part]).subarray(-4);
      if (tail.equals(Buffer.alloc(4))) socket.end("stream: OK\0");
    });
  });
  storage.listen(port, "127.0.0.1");
  scanner.listen(scannerPort, "127.0.0.1");
  await Promise.all([once(storage, "listening"), once(scanner, "listening")]);
  return {
    objects,
    stop() {
      storage.closeAllConnections();
      storage.close();
      scanner.close();
    },
  };
}

/** Uses four ports from `port`. */
export async function startService(t, name, port, environment = {}) {
  const directory = await mkdtemp(join(tmpdir(), "forma-" + name + "-"));
  const origin = "http://127.0.0.1:" + (port + 1);
  let child, cluster, owner, storage;
  t.after(async () => {
    if (child?.exitCode === null && child.signalCode === null) {
      const exited = once(child, "exit");
      child.kill();
      await exited;
    }
    storage?.stop();
    await owner?.end();
    await cluster?.stop();
    await rm(directory, { recursive: true, force: true });
  });
  cluster = await startLocalDatabase(directory, port);
  storage = await startStorage(port + 2, port + 3);
  const keys = JSON.parse(
    await readFile(join(directory, "database.json"), "utf8"),
  );
  const database = new URL(cluster.url);
  database.username = "local_owner";
  database.password = keys.admin;
  owner = new pg.Client({ connectionString: database.href });
  await owner.connect();
  child = spawn(process.execPath, ["dist/main.js"], {
    env: {
      ...process.env,
      DATABASE_URL: cluster.url,
      NODE_ENV: "test",
      DASHBOARD_LOCAL: "1",
      API_PORT: String(port + 1),
      PUBLIC_ORIGIN: origin,
      S3_ENDPOINT: "http://127.0.0.1:" + (port + 2),
      S3_BUCKET: "synthetic",
      S3_ACCESS_KEY_ID: "synthetic",
      S3_SECRET_ACCESS_KEY: "synthetic",
      CLAMAV_HOST: "127.0.0.1",
      CLAMAV_PORT: String(port + 3),
      CALENDAR_FEED_KEY: cluster.calendarFeedKey,
      ...environment,
    },
    stdio: ["ignore", "ignore", "inherit"],
  });
  async function api(actor, method, path, body, headers = {}) {
    const response = await fetch(origin + "/api/v1/" + path, {
      method,
      headers: {
        Origin: origin,
        Cookie: actor?.cookie ?? "",
        "Content-Type": "application/json",
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const type = response.headers.get("content-type") ?? "";
    return {
      status: response.status,
      body: type.includes("json")
        ? await response.json()
        : Buffer.from(await response.arrayBuffer()),
    };
  }
  for (let attempt = 0; attempt < 150; attempt++) {
    if (
      await api(null, "GET", "auth/mode").then(
        ({ status }) => status === 200,
        () => false,
      )
    )
      break;
    await wait(100);
  }
  /** A person of the workspace, already signed in. */
  async function person(workspace, name) {
    const {
      rows: [{ id }],
    } = await owner.query(
      "INSERT INTO identities(issuer,subject,name) VALUES('local-development',$1,$2) RETURNING id",
      [randomUUID(), name],
    );
    if (workspace)
      await owner.query(
        "INSERT INTO memberships(workspace_id,user_id) VALUES($1,$2)",
        [workspace, id],
      );
    const token = randomBytes(32).toString("base64url");
    await owner.query(
      "INSERT INTO sessions(digest,user_id,expires_at,authenticated_at) VALUES($1,$2,now()+interval '1 hour',now())",
      [createHash("sha256").update(token).digest("hex"), id],
    );
    return { id, cookie: "forma_session=" + token };
  }
  async function workspace(modules) {
    const {
      rows: [{ id }],
    } = await owner.query(
      "INSERT INTO workspaces(name) VALUES('Synthetic') RETURNING id",
    );
    for (const module of modules)
      await owner.query("INSERT INTO workspace_modules VALUES($1,$2)", [
        id,
        module,
      ]);
    if (modules.includes("storage"))
      await owner.query(
        "INSERT INTO workspace_storage_policies(workspace_id,quota_bytes,retention_days) VALUES($1,104857600,30)",
        [id],
      );
    return id;
  }
  return { origin, owner, api, person, workspace, objects: storage.objects };
}
