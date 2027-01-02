import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  access,
  cp,
  mkdir,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { prepareEngine } from "../backend/services/vault/engine.mjs";

// The packages keep their own checkout: a build would disturb the local copy.
const directory = path.resolve(".local/vault-release");
const checkout = path.join(directory, "engine");

function run(command, args, { cwd, env = process.env, quiet = false } = {}) {
  const child = spawn(command, args, {
    cwd,
    env,
    stdio: quiet ? ["ignore", "pipe", "ignore"] : "inherit",
  });
  let output = "";
  child.stdout?.setEncoding("utf8").on("data", (value) => (output += value));
  return new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code) =>
      code === 0
        ? resolve(output.trim())
        : reject(new Error(`${command} exited with status ${code}.`)),
    );
  });
}

/** The licenses of everything that the build of the vault contains. */
async function notices() {
  const lock = JSON.parse(
    await readFile(path.join(checkout, "package-lock.json"), "utf8"),
  );
  const parts = [];
  for (const [folder, { version, license, dev }] of Object.entries(
    lock.packages,
  )) {
    if (!folder || dev) continue;
    const files = await readdir(path.join(checkout, folder)).catch(() => []);
    const file = files.find((name) => /^(licen[cs]e|copying)/i.test(name));
    const text = file
      ? await readFile(path.join(checkout, folder, file), "utf8").catch(
          () => "",
        )
      : "";
    const name = folder.slice(folder.lastIndexOf("node_modules/") + 13);
    parts.push(
      `${name} ${version} (${license ?? "see below"})\n\n${text.trim()}`,
    );
  }
  return parts.join("\n\n" + "-".repeat(72) + "\n\n") + "\n";
}

/** Builds the vault for the app. The same files serve every system. */
export async function buildVault() {
  await mkdir(directory, { recursive: true });
  await prepareEngine({ directory, checkout, run });
  const bin = (name) => path.join("node_modules", ".bin", name);
  // The engine's own corrections to its packages.
  await run(bin("patch-package"), ["--error-on-fail"], { cwd: checkout });
  // Addresses and keys of a build are placeholders: each start sets its own.
  const env = {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    TMPDIR: process.env.TMPDIR,
    NODE_ENV: "production",
    NEXT_TELEMETRY_DISABLED: "1",
    FORMA_VAULT_PREVIEW: "1",
    FORMA_VAULT_OPEN_PREVIEW: "1",
    FORMA_VAULT_DESKTOP: "1",
    FORMA_DASHBOARD_ORIGIN: "http://127.0.0.1:3998",
    FORMA_DESKTOP_KEY: randomBytes(32).toString("hex"),
    AUTH_URL: "http://localhost:3999",
    DATABASE_URL: "postgresql://build@127.0.0.1:1/build",
  };
  await run(bin("prisma"), ["generate"], { cwd: checkout, env });
  await run(bin("next"), ["build"], { cwd: checkout, env });
  const built = path.join(checkout, ".next", "standalone");
  await access(path.join(built, "server.js"));
  return async (runtime) => {
    const target = path.join(runtime, "vault");
    const copies = [
      [built, "."],
      [path.join(checkout, ".next", "static"), ".next/static"],
      [path.join(checkout, "public"), "public"],
      [path.join(checkout, "prisma", "migrations"), "migrations"],
      [path.join(checkout, "LICENSE"), "LICENSE"],
    ];
    for (const [source, name] of copies)
      await cp(source, path.join(target, name), {
        recursive: true,
        verbatimSymlinks: true,
      });
    // Only pictures resized on a server need it, and it suits one system.
    for (const name of ["sharp", "@img"])
      await rm(path.join(target, "node_modules", name), {
        recursive: true,
        force: true,
      });
    await writeFile(
      path.join(target, "THIRD-PARTY-NOTICES.txt"),
      await notices(),
    );
  };
}
