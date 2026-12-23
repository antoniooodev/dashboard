import { createReadStream } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { parseArgs } from "node:util";

const required = [
  "requests",
  "database",
  "logs",
  "backups",
  "browser",
  "search",
  "notifications",
  "telemetry",
];
const optional = ["ai", "encrypted-export"];
const artifacts = [...required, ...optional];
const usage =
  "Usage: node scripts/vault-canary-check.mjs --canary-file FILE " +
  required.map((name) => `--${name} FILE`).join(" ") +
  " [--ai FILE] [--encrypted-export FILE]";

function configuration(args) {
  let values;
  try {
    ({ values } = parseArgs({
      args,
      options: {
        "canary-file": { type: "string" },
        help: { type: "boolean" },
        ...Object.fromEntries(
          artifacts.map((name) => [name, { type: "string", multiple: true }]),
        ),
      },
    }));
  } catch {
    throw new Error("Invalid command options.");
  }
  if (values.help) return null;
  for (const name of ["canary-file", ...required]) {
    if (!values[name]?.length) throw new Error(`Missing --${name}.`);
  }
  return values;
}

async function loadCanaries(path) {
  let input;
  try {
    const file = await stat(path);
    if (!file.isFile() || file.size > 2_048) throw new Error();
    input = await readFile(path, "utf8");
  } catch {
    throw new Error("Supply a readable synthetic canary file.");
  }
  const markers = new Set(input.trim().split(/\r?\n/));
  if (
    [...markers].some((value) => !/^forma-vault-qa-[a-f0-9]{32}$/.test(value))
  )
    throw new Error(
      "The canary file must contain only synthetic Vault markers.",
    );
  return [...markers].flatMap((marker) => [
    Buffer.from(marker),
    Buffer.from(marker, "utf16le"),
    Buffer.from(marker, "utf16le").swap16(),
  ]);
}

async function findCanary(path, canaries, overlap) {
  if (!(await stat(path)).isFile()) throw new Error();
  let tail = Buffer.alloc(0);
  for await (const chunk of createReadStream(path)) {
    const bytes = Buffer.concat([tail, chunk]);
    if (canaries.some((marker) => bytes.includes(marker))) return true;
    tail = bytes.subarray(Math.max(0, bytes.length - overlap));
  }
  return false;
}

async function inspect(name, paths, canaries, overlap) {
  let leaks = 0;
  let unreadable = 0;
  for (const path of paths) {
    try {
      if (await findCanary(path, canaries, overlap)) leaks++;
    } catch {
      unreadable++;
    }
  }
  return { artifact: name, files: paths.length, leaks, unreadable };
}

try {
  const config = configuration(process.argv.slice(2));
  if (!config) {
    console.log(usage);
  } else {
    const canaries = await loadCanaries(config["canary-file"]);
    const overlap = Math.max(...canaries.map((value) => value.length)) - 1;
    const checks = [];
    for (const name of artifacts) {
      if (config[name])
        checks.push(await inspect(name, config[name], canaries, overlap));
    }
    const incomplete = checks.some(({ unreadable }) => unreadable > 0);
    const leaked = checks.some(({ leaks }) => leaks > 0);
    const status = incomplete ? "incomplete" : leaked ? "failed" : "passed";
    console.log(JSON.stringify({ version: 1, status, checks }, null, 2));
    process.exitCode = incomplete ? 2 : leaked ? 1 : 0;
  }
} catch (error) {
  console.error(error.message);
  console.error(usage);
  process.exitCode = 2;
}
