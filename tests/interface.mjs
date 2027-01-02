// Runs every interface check against a running local service, a few at a time.
// Names after the command run only those checks.
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const checks = [
  "security",
  "documents",
  "desk",
  "tasks",
  "platform",
  "agenda",
  "administration",
  "project-edit",
  "messages",
  "chat-window",
  "meetings",
  "expenses",
  "expense-import",
  "profile",
  "guests",
  "board",
  "reader",
  "reader-office",
  "task-list",
  "project",
  "entry",
  "instant",
  "numbers",
  "search",
];
const chosen = process.argv.slice(2);
const unknown = chosen.filter((name) => !checks.includes(name));
if (unknown.length) throw new Error("Unknown check: " + unknown.join(", "));
const queue = chosen.length ? chosen : [...checks];
const failed = [];

function run(name) {
  return new Promise((resolve) => {
    const started = Date.now();
    const output = [];
    const child = spawn(
      process.execPath,
      [fileURLToPath(new URL(name + ".mjs", import.meta.url))],
      { stdio: ["ignore", "pipe", "pipe"] },
    );
    child.stdout.on("data", (part) => output.push(part));
    child.stderr.on("data", (part) => output.push(part));
    child.on("close", (code) => {
      const seconds = Math.round((Date.now() - started) / 1000);
      console.log(`${code === 0 ? "PASS" : "FAIL"} ${name} (${seconds} s)`);
      if (code !== 0) {
        failed.push(name);
        console.log(Buffer.concat(output).toString());
      }
      resolve();
    });
  });
}

await Promise.all(
  Array.from({ length: 3 }, async () => {
    while (queue.length) await run(queue.shift());
  }),
);
if (failed.length) {
  console.error("Failed: " + failed.join(", "));
  process.exitCode = 1;
}
