import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";

const output = join("output", "desktop", `${process.platform}-${process.arch}`);
const runtime =
  process.argv[2] ??
  join(
    output,
    (await readdir(output)).find(
      (name) =>
        name.endsWith("-unpacked") || name === "mac" || name.startsWith("mac-"),
    ),
    process.platform === "darwin"
      ? "Forma.app/Contents/Resources/runtime"
      : "resources/runtime",
  );
const node = resolve(
  runtime,
  process.platform === "win32" ? "node.exe" : "node",
);
assert.equal(
  execFileSync(node, ["--version"], { encoding: "utf8" }).trim(),
  "v24.24.0",
);
const directory = await mkdtemp(join(tmpdir(), "forma-runtime-test-"));
const key = randomBytes(32).toString("hex");
const environment = Object.fromEntries(
  Object.entries(process.env).filter(([name]) =>
    /^(PATH|HOME|USERPROFILE|USER|USERNAME|TMPDIR|TEMP|TMP|APPDATA|LOCALAPPDATA|SYSTEMROOT|WINDIR|COMSPEC|PROGRAMDATA|LANG|LC_ALL)$/i.test(
      name,
    ),
  ),
);
const child = spawn(node, ["scripts/desktop-standalone.mjs", directory], {
  cwd: runtime,
  env: { ...environment, FORMA_DESKTOP_KEY: key },
  stdio: ["ignore", "pipe", "pipe", "ipc"],
  windowsHide: true,
});
const exited = new Promise((resolve) => {
  child.once("exit", resolve);
  child.once("error", () => resolve(null));
});
try {
  const origin = await new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error("Bundled runtime did not start.")),
      240_000,
    );
    const lines = createInterface({ input: child.stdout });
    lines.on("line", (line) => {
      if (line.startsWith("FORMA_STAGE ")) console.log(line);
      const address = line.match(
        /^FORMA_READY (http:\/\/127\.0\.0\.1:\d+)$/,
      )?.[1];
      if (address) {
        clearTimeout(timer);
        resolve(address);
      }
    });
    child.stderr.on("data", (chunk) => {
      const diagnostic = chunk
        .toString()
        .replaceAll(key, "[redacted]")
        .replaceAll(/\b[a-f0-9]{64}\b/gi, "[redacted]");
      if (diagnostic.trim()) console.error(diagnostic.slice(0, 4000));
    });
    child.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`Bundled runtime exited (${code}).`));
    });
  });
  assert.equal((await fetch(origin + "/api/v1/auth/mode")).status, 403);
  const login = await fetch(origin + "/api/v1/auth/local", {
    method: "POST",
    headers: { Origin: origin, "X-Forma-Desktop-Key": key },
  });
  assert.equal(login.status, 201);
  const cookie = login.headers.get("set-cookie").split(";")[0];
  const profile = await fetch(origin + "/api/v1/me", {
    headers: { Cookie: cookie, "X-Forma-Desktop-Key": key },
  });
  assert.equal(profile.status, 200);
  assert.equal((await profile.json()).workspaces.length, 1);
  console.log(
    "PASS bundled Node runtime, private PostgreSQL and standalone account.",
  );
} finally {
  if (child.connected) child.send({ type: "stop" });
  await exited;
  await rm(directory, { recursive: true, force: true });
}
