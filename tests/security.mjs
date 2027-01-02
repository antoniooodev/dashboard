// Asks every route of the API as a stranger, with a false session and as
// another site, and reads the protections of the pages. The routes come from
// the source, so a new one is checked without being listed.
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";

const origin = process.env.TEST_ORIGIN || "http://127.0.0.1:3100";
if (!(await fetch(origin + "/api/v1/auth/mode").then((r) => r.json())).local)
  throw new Error("This check requires the isolated development service.");

// These answer before a sign-in, and each checks its own caller.
const open =
  /^(auth\/|meeting-guest(\/redeem)?$|storage\/shared-download$|calendar\/subscribed\/|workspace-entry\/|service\/workspaces\/:workspace\/status$)/;
// The API serves these to its own computer, outside the public address.
const inner = /^internal\//;

const text = (value) => value.match(/["'`]([^"'`]*)["'`]/)?.[1] ?? "";
const routes = [];
for (const file of (await readdir("backend/src")).filter((name) =>
  name.endsWith(".ts"),
)) {
  const source = await readFile("backend/src/" + file, "utf8");
  // Routes above the first address belong to a class that others extend.
  const shared = [];
  let base;
  const add = (kind, path) =>
    routes.push([kind, [base, path].filter(Boolean).join("/")]);
  for (const [, kind, value] of source.matchAll(
    /^\s*@(Controller|Get|Post|Put|Patch|Delete)\(([^)]*)\)/gm,
  ))
    if (kind === "Controller") {
      base = text(value);
      for (const route of shared) add(...route);
    } else if (base === undefined)
      shared.push([kind.toUpperCase(), text(value)]);
    else add(kind.toUpperCase(), text(value));
}
assert.ok(routes.length > 300, "The routes must be found in the source.");

const id = "00000000-0000-4000-8000-000000000000";
const ask = ([method, route], headers) =>
  fetch(origin + "/api/v1/" + route.replaceAll(/:\w+/g, id), {
    method,
    redirect: "manual",
    headers: { "Content-Type": "application/json", ...headers },
    body: method === "GET" ? undefined : "{}",
  });
const closed = routes.filter(([, route]) => !open.test(route));
const changing = routes.filter(
  ([method, route]) => method !== "GET" && !inner.test(route),
);
const wrong = [];
async function expect(list, headers, statuses, who) {
  for (let at = 0; at < list.length; at += 20)
    await Promise.all(
      list.slice(at, at + 20).map(async (route) => {
        const { status } = await ask(route, headers);
        if (!statuses.includes(status))
          wrong.push(`${route.join(" ")} answers ${status} to ${who}`);
      }),
    );
}
await expect(closed, { Origin: origin }, [401], "a stranger");
await expect(
  closed,
  { Origin: origin, Cookie: "forma_session=" + "0".repeat(64) },
  [401],
  "a false session",
);
await expect(
  changing,
  { Origin: "https://another-site.example" },
  [403],
  "another site",
);
// The same address in other letters is the same route.
await expect([["GET", "ME"]], {}, [401], "a stranger in capital letters");
assert.deepEqual(wrong, []);

// The pages accept only their own code and stay out of frames and searches.
for (const path of ["/", "/accesso", "/invito", "/settimana", "/profilo"]) {
  const { headers } = await fetch(origin + path, { redirect: "manual" });
  const policy = headers.get("content-security-policy") ?? "";
  for (const rule of [
    /default-src 'self'/,
    /script-src 'self' 'nonce-[\w+/=]+' 'strict-dynamic'/,
    /object-src 'none'/,
    /base-uri 'none'/,
    /frame-ancestors 'none'/,
  ])
    assert.match(policy, rule, path);
  assert.doesNotMatch(policy, /script-src[^;]*'unsafe-inline'|\*/, path);
  assert.equal(headers.get("x-frame-options"), "DENY", path);
  assert.equal(headers.get("x-content-type-options"), "nosniff", path);
  assert.match(headers.get("x-robots-tag") ?? "", /noindex/, path);
  assert.match(headers.get("referrer-policy") ?? "", /no-referrer|same-origin/);
  assert.equal(headers.get("x-powered-by"), null, path);
}
const { headers } = await fetch(origin + "/api/v1/auth/mode");
assert.match(headers.get("cache-control"), /no-store/);
assert.match(headers.get("content-security-policy"), /default-src 'none'/);
assert.equal(headers.get("access-control-allow-origin"), null);
assert.equal(headers.get("x-powered-by"), null);
console.log(
  `PASS security: ${closed.length} routes refuse strangers and false sessions, ${changing.length} refuse other sites, and the pages keep their protections.`,
);
