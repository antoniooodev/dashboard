/**
 * Repeats the security and privacy checks that need no running service:
 * known problems in the packages, secrets in the files, addresses of other
 * computers, trackers and code that would weaken the pages or the app.
 */
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { promisify } from "node:util";

const exec = promisify(execFile);
const problems = [];

const { stdout } = await exec("git", [
  "ls-files",
  "-z",
  "--cached",
  "--others",
  "--exclude-standard",
]);
const files = stdout.split("\0").filter(Boolean);
const texts = new Map();
await Promise.all(
  files
    .filter((file) =>
      /\.(ts|tsx|js|mjs|cjs|json|ya?ml|sh|sql|css|html|patch|env\S*)$|Dockerfile/.test(
        file,
      ),
    )
    .map(async (file) => {
      const text = await readFile(file, "utf8").catch(() => null);
      if (text !== null) texts.set(file, text);
    }),
);
const lines = function* (wanted) {
  for (const [file, text] of texts)
    if (wanted(file))
      for (const [index, line] of text.split("\n").entries())
        yield [line, `${file}:${index + 1}`];
};

// Secrets. The reports name the place and never repeat the value.
const secrets = {
  "a private key":
    /-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----\s*$|-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----\\n[A-Za-z0-9+/]/,
  "a GitHub credential": /\bgh[opsur]_[A-Za-z0-9]{36}|\bgithub_pat_\w{50}/,
  "a cloud credential": /\bAKIA[A-Z0-9]{16}\b|\bAIza[\w-]{35}\b/,
  "a service credential": /\bsk_live_\w{16}|\bxox[abprs]-\w{10}/,
};
for (const [line, place] of lines((file) => !/pnpm-lock/.test(file)))
  for (const [name, pattern] of Object.entries(secrets))
    if (pattern.test(line)) problems.push(`${place} looks like ${name}.`);
for (const file of files)
  if (/(^|\/)\.env(?!\.example)[^/]*$|\.(pem|p12|pfx|key)$/.test(file))
    problems.push(`${file} must stay out of the repository.`);

/** Every other computer that the product can name, and the reason. */
const known = {
  "www.w3.org": "a name of a format, never visited",
  "schemas.openxmlformats.org": "a name of a format, never visited",
  "schemas.openid.net": "a name of a format, never visited",
  "github.com": "the updates of the desktop application",
  "storage.googleapis.com": "the background blur of a server's calls",
  "calendar.google.com": "a calendar that a person connects",
  "www.icloud.com": "a calendar that a person connects",
  "outlook.live.com": "a calendar that a person connects",
  "www.googleapis.com": "a calendar that a person connects",
  "oauth2.googleapis.com": "a calendar that a person connects",
  "accounts.google.com": "a calendar that a person connects",
  "graph.microsoft.com": "a calendar that a person connects",
  "login.microsoftonline.com": "a calendar that a person connects",
};
const product = (file) =>
  /^(frontend\/app|backend\/src|backend\/services\/chat|desktop)\//.test(
    file,
  ) && !/\/languages\/|\.(json|patch|ya?ml)$/.test(file);
for (const [line, place] of lines(product))
  for (const [, host] of line.matchAll(
    /\b(?:https?|wss?):\/\/([a-z0-9-]+(?:\.[a-z0-9-]+)+)/gi,
  ))
    if (
      !/^127\.|\.(example|test|localhost)$|^example\./.test(host) &&
      !known[host.toLowerCase()]
    )
      problems.push(`${place} names ${host}. Explain it in this check.`);

// Trackers never become part of the product, not even through a package.
const trackers =
  /^(@sentry\/|@datadog\/|@vercel\/(analytics|speed-insights)|posthog|mixpanel|@segment\/|analytics-node|@amplitude\/|amplitude|react-ga|gtag|@bugsnag\/|logrocket|@fullstory\/|hotjar|newrelic|dd-trace|applicationinsights|firebase$)/;
for (const file of [
  "package.json",
  "frontend/package.json",
  "backend/package.json",
]) {
  const { dependencies = {}, devDependencies = {} } = JSON.parse(
    texts.get(file),
  );
  for (const name of Object.keys({ ...dependencies, ...devDependencies }))
    if (trackers.test(name))
      problems.push(`${file} brings the tracker ${name}.`);
}

/** Code that would open a hole, and the files where it is known to be safe. */
const risky = [
  [
    /dangerouslySetInnerHTML/,
    "puts text into the page as code",
    ["frontend/app/(faldone)/layout.tsx"],
  ],
  [
    /\.(inner|outer)HTML\s*=(?!=)|insertAdjacentHTML|document\.write\(/,
    "puts text into the page as code",
    [],
  ],
  [/\beval\(|new Function\(/, "runs text as code", []],
  [
    /nodeIntegration: true|contextIsolation: false|sandbox: false|webSecurity: false|allowRunningInsecureContent/,
    "weakens the app's windows",
    [],
  ],
  [
    /rejectUnauthorized: false|NODE_TLS_REJECT_UNAUTHORIZED/,
    "accepts a false certificate",
    [],
  ],
  [/Access-Control-Allow-Origin/i, "opens the service to other sites", []],
  [/createHash\("(md5|sha1)"\)/, "uses a weak digest", []],
];
for (const [line, place] of lines(
  (file) => product(file) || /^scripts\/(?!security-check)/.test(file),
))
  for (const [pattern, reason, safe] of risky)
    if (pattern.test(line) && !safe.some((file) => place.startsWith(file)))
      problems.push(`${place} ${reason}.`);

// Known problems in the packages that people run.
const audits = await Promise.all(
  [".", "backend", "frontend"].map(async (folder) => {
    const { stdout: report } = await exec(
      "pnpm",
      ["-C", folder, "audit", "--prod", "--json"],
      { maxBuffer: 1 << 26 },
    ).catch((error) => error);
    try {
      return [folder, Object.values(JSON.parse(report).advisories)];
    } catch {
      problems.push(`The packages of ${folder} could not be checked.`);
      return [folder, []];
    }
  }),
);
for (const [folder, advisories] of audits)
  for (const { severity, module_name, title } of advisories)
    problems.push(`${folder}: ${module_name}, ${severity}: ${title}.`);

if (problems.length) {
  console.error(problems.map((problem) => "FAIL " + problem).join("\n"));
  process.exitCode = 1;
} else
  console.log(
    `PASS security: ${texts.size} files without secrets, trackers, unknown addresses or weakened code, and packages without known problems.`,
  );
