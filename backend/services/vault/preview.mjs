import EmbeddedPostgres from "embedded-postgres";
import { spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { access, cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const revision = "7be267f57bcf570e14909de09e130711ac61a547";
const directory = resolve(".local/vault-preview");
const checkout = resolve(
  process.env.VAULT_PREVIEW_ENGINE ?? join(directory, "engine"),
);
const patch = fileURLToPath(
  new URL("./passwd-sso-preview.patch", import.meta.url),
);
const keycloak = resolve(
  process.env.KEYCLOAK_HOME ?? ".local/oidc-tools/keycloak",
);
const java = resolve(
  process.env.JAVA_HOME ?? ".local/oidc-tools/jdk/Contents/Home",
);
// Four ports in a row: identity provider, Vault, database and Redis.
const port = Number(process.env.VAULT_PREVIEW_PORT ?? 55336);
const ports = { identity: port - 1, database: port + 1, redis: port + 2 };
const issuer = `http://127.0.0.1:${ports.identity}/realms/forma-vault-preview`;
const origin = `http://localhost:${port}`;
const requireLogin = process.env.VAULT_PREVIEW_REQUIRE_LOGIN === "1";
const coreAccessUrl = process.env.VAULT_CORE_ACCESS_URL;
const coreBridgeToken = process.env.VAULT_CORE_BRIDGE_TOKEN;
if (coreAccessUrl || coreBridgeToken) {
  const url = coreAccessUrl ? new URL(coreAccessUrl) : null;
  if (
    !requireLogin ||
    !/^[a-f0-9]{64}$/.test(coreBridgeToken ?? "") ||
    url?.origin !== `http://127.0.0.1:${url?.port}` ||
    url.href !== `${url.origin}/internal/vault/v1/identity`
  ) {
    throw new Error(
      "Configure the Core bridge for named Vault preview with a loopback endpoint and dedicated token.",
    );
  }
}
const env = {
  PATH: process.env.PATH,
  HOME: process.env.HOME,
  TMPDIR: process.env.TMPDIR,
  JAVA_HOME: java,
  TZ: "UTC",
  NODE_ENV: "development",
  NEXT_TELEMETRY_DISABLED: "1",
};
const children = new Set();
let cluster;
let stopping = false;

if (process.env.NODE_ENV === "production") {
  throw new Error(
    "This launcher provisions disposable Personal Vault identities.",
  );
}
process.umask(0o077);

function launch(command, args, { cwd, environment = env, quiet = false } = {}) {
  const child = spawn(command, args, {
    // Its own group lets stop() reach what a wrapper script starts.
    detached: true,
    cwd,
    env: environment,
    stdio: quiet ? ["ignore", "pipe", "ignore"] : "inherit",
  });
  children.add(child);
  child.once("close", () => children.delete(child));
  return child;
}

async function run(command, args, options) {
  const child = launch(command, args, options);
  let output = "";
  child.stdout?.setEncoding("utf8").on("data", (value) => (output += value));
  return new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code) => {
      if (code === 0) resolve(output.trim());
      else reject(new Error(`${command} exited with status ${code}.`));
    });
  });
}

async function ready(url, child) {
  for (let attempt = 0; attempt < 120; attempt++) {
    if (child.exitCode !== null || child.signalCode !== null) break;
    const available = await fetch(url, {
      signal: AbortSignal.timeout(2_000),
    }).then(
      (response) => response.ok,
      () => false,
    );
    if (available) return;
    await wait(500);
  }
  throw new Error(`Preview service did not become ready at ${url}.`);
}

async function stop() {
  if (stopping) return;
  stopping = true;
  const exits = [...children].map(
    (child) =>
      new Promise((resolve) => {
        child.once("close", resolve);
        try {
          process.kill(-child.pid);
        } catch {
          resolve();
        }
      }),
  );
  await Promise.race([Promise.all(exits), wait(4_000)]);
  await cluster?.stop();
}

process.once("SIGINT", () => void stop());
process.once("SIGTERM", () => void stop());

const secret = () => randomBytes(32).toString("hex");

async function previewConfiguration() {
  const path = join(directory, "identities.json");
  try {
    const configuration = JSON.parse(await readFile(path, "utf8"));
    let updated = false;
    for (const key of ["applicationKey", "webauthnPrf"]) {
      if (configuration[key]) continue;
      configuration[key] = secret();
      updated = true;
    }
    if (updated) {
      await writeFile(path, JSON.stringify(configuration, null, 2));
    }
    return configuration;
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  const configuration = {
    postgres: secret(),
    runtime: secret(),
    auth: secret(),
    verifier: secret(),
    applicationKey: secret(),
    webauthnPrf: secret(),
    session: secret(),
    client: secret(),
    users: ["vault-demo", "vault-peer", "vault-outsider"].map((username) => ({
      id: randomUUID(),
      username,
      password: secret(),
    })),
  };
  await writeFile(path, JSON.stringify(configuration, null, 2), { flag: "wx" });
  return configuration;
}

async function prepareEngine() {
  const git = { cwd: checkout };
  if (
    !(await access(join(checkout, ".git")).then(
      () => true,
      () => false,
    ))
  ) {
    await run("git", ["init", checkout]);
    await run(
      "git",
      [
        "fetch",
        "--depth",
        "1",
        "https://github.com/ngc-shj/passwd-sso.git",
        revision,
      ],
      git,
    );
    await run("git", ["checkout", "--detach", "FETCH_HEAD"], git);
  }
  if (
    (await run("git", ["rev-parse", "HEAD"], { ...git, quiet: true })) !==
    revision
  ) {
    throw new Error(
      "The Vault preview requires the reviewed upstream revision.",
    );
  }
  const installedPatch = join(directory, "applied-engine.patch");
  const nextPatch = await readFile(patch, "utf8");
  const changes = () =>
    run("git", ["diff", "--binary", "HEAD"], { ...git, quiet: true });
  // A blank unified-diff context line can be stored without its trailing space.
  const comparable = (value) => value.replace(/^ $/gm, "").trim();
  const current = comparable(await changes());
  if (current !== comparable(nextPatch)) {
    // Pages compiled from the earlier files would reload without end.
    await rm(join(checkout, ".next"), { recursive: true, force: true });
    if (current) {
      const installed = await readFile(installedPatch, "utf8").catch(
        (error) => {
          if (error.code === "ENOENT") return "";
          throw error;
        },
      );
      if (current !== comparable(installed)) {
        throw new Error("The Vault preview checkout has unrecognized changes.");
      }
      await run("git", ["apply", "--reverse", installedPatch], git);
      await run("git", ["read-tree", "HEAD"], git);
      await run("git", ["update-index", "--refresh"], git);
    }
    try {
      await run("git", ["apply", "--index", patch], git);
    } catch (error) {
      if (current) {
        await run("git", ["apply", "--index", installedPatch], git);
      }
      throw error;
    }
  }
  if (comparable(await changes()) !== comparable(nextPatch)) {
    throw new Error("The Vault preview patch could not be verified.");
  }
  await writeFile(installedPatch, nextPatch, { mode: 0o600 });
  if (
    await access(join(checkout, "node_modules/.bin/next")).then(
      () => true,
      () => false,
    )
  )
    return;
  await run(
    "npm",
    [
      "ci",
      "--ignore-scripts",
      "--no-audit",
      "--no-fund",
      "--cache",
      join(directory, "npm-cache"),
    ],
    git,
  );
}

async function startDatabase(config) {
  const data = join(directory, "postgres");
  cluster = new EmbeddedPostgres({
    databaseDir: data,
    port: ports.database,
    user: "vault_owner",
    password: config.postgres,
    authMethod: "scram-sha-256",
    persistent: true,
    autoRehydrateSymlinks: true,
    postgresFlags: ["-h", "127.0.0.1", "-k", directory, "-c", "timezone=UTC"],
    onLog: () => {},
  });
  if (
    !(await access(join(data, "PG_VERSION")).then(
      () => true,
      () => false,
    ))
  ) {
    await cluster.initialise();
  }
  await cluster.start();
  const db = cluster.getPgClient("postgres", "127.0.0.1");
  try {
    await db.connect();
    if (
      !(await db.query("SELECT 1 FROM pg_roles WHERE rolname='passwd_app'"))
        .rowCount
    ) {
      if (!/^[0-9a-f]{64}$/.test(config.runtime))
        throw new Error("Invalid preview database secret.");
      await db.query(
        `CREATE ROLE passwd_app LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD '${config.runtime}'`,
      );
      await db.query("GRANT CONNECT ON DATABASE postgres TO passwd_app");
      await db.query("GRANT USAGE ON SCHEMA public TO passwd_app");
      await db.query(
        "ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO passwd_app",
      );
      await db.query(
        "ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO passwd_app",
      );
    }
  } finally {
    await db.end();
  }
}

async function startIdentityProvider(config) {
  const distribution = join(directory, "keycloak");
  if (
    !(await access(join(distribution, "bin/kc.sh")).then(
      () => true,
      () => false,
    ))
  ) {
    await mkdir(distribution, { recursive: true });
    for (const component of ["bin", "lib", "themes"]) {
      await cp(join(keycloak, component), join(distribution, component), {
        recursive: true,
      });
    }
    await mkdir(join(distribution, "conf"), { recursive: true });
    await mkdir(join(distribution, "providers"), { recursive: true });
  }
  const imports = join(distribution, "data/import");
  await mkdir(imports, { recursive: true });
  await writeFile(
    join(imports, "forma-vault-preview-realm.json"),
    JSON.stringify({
      realm: "forma-vault-preview",
      enabled: true,
      registrationAllowed: false,
      loginWithEmailAllowed: false,
      sslRequired: "none",
      clients: [
        {
          clientId: "forma-vault-preview",
          protocol: "openid-connect",
          publicClient: false,
          standardFlowEnabled: true,
          directAccessGrantsEnabled: false,
          secret: config.client,
          redirectUris: [origin + "/api/auth/callback/forma-vault"],
          attributes: { "pkce.code.challenge.method": "S256" },
        },
      ],
      users: config.users.map(({ id, username, password }) => ({
        id,
        username,
        enabled: true,
        emailVerified: true,
        firstName: "Synthetic",
        lastName: username,
        email: username + "@forma.test",
        credentials: [{ type: "password", value: password, temporary: false }],
      })),
    }),
  );
  return launch(join(distribution, "bin/kc.sh"), [
    "start-dev",
    "--http-host=127.0.0.1",
    `--http-port=${ports.identity}`,
    "--import-realm",
  ]);
}

try {
  await mkdir(directory, { recursive: true });
  const config = await previewConfiguration();
  await prepareEngine();
  await startDatabase(config);
  const runtime = {
    ...env,
    DATABASE_URL: `postgresql://passwd_app:${config.runtime}@127.0.0.1:${ports.database}/postgres`,
    AUTH_URL: origin,
    APP_URL: origin,
    AUTH_TRUST_HOST: "true",
    NEXT_DEV_ALLOWED_ORIGINS: "localhost",
    AUTH_SECRET: config.auth,
    VERIFIER_PEPPER_KEY: config.verifier,
    SHARE_MASTER_KEY: config.applicationKey,
    SESSION_TOKEN_HMAC_KEY: config.session,
    REDIS_URL: `redis://127.0.0.1:${ports.redis}`,
    FORMA_VAULT_PREVIEW: "1",
    // The only page that may show the Vault in a frame.
    FORMA_DASHBOARD_ORIGIN:
      process.env.PUBLIC_ORIGIN ?? "http://127.0.0.1:3100",
    FORMA_VAULT_OPEN_PREVIEW: requireLogin ? "0" : "1",
    ...(coreAccessUrl && {
      FORMA_VAULT_CORE_ACCESS_URL: coreAccessUrl,
      FORMA_VAULT_CORE_BRIDGE_TOKEN: coreBridgeToken,
    }),
    WEBAUTHN_RP_ID: "localhost",
    WEBAUTHN_RP_NAME: "Forma Personal Vault Preview",
    WEBAUTHN_RP_ORIGIN: origin,
    WEBAUTHN_PRF_SECRET: config.webauthnPrf,
    FORMA_VAULT_ISSUER: issuer,
    FORMA_VAULT_CLIENT_ID: "forma-vault-preview",
    FORMA_VAULT_CLIENT_SECRET: config.client,
    FORMA_VAULT_SUBJECTS: config.users
      .slice(0, 2)
      .map(({ id }) => id)
      .join(","),
  };
  const migration = {
    cwd: checkout,
    environment: {
      ...runtime,
      MIGRATION_DATABASE_URL: `postgresql://vault_owner:${config.postgres}@127.0.0.1:${ports.database}/postgres`,
    },
  };
  const identity = await startIdentityProvider(config);
  const redis = launch("redis-server", [
    "--bind",
    "127.0.0.1",
    "--port",
    String(ports.redis),
    "--save",
    "",
    "--appendonly",
    "no",
  ]);
  await run("./node_modules/.bin/prisma", ["generate"], migration);
  await run("./node_modules/.bin/prisma", ["migrate", "deploy"], migration);
  await ready(issuer + "/.well-known/openid-configuration", identity);
  const web = launch(
    "./node_modules/.bin/next",
    ["dev", "--hostname", "127.0.0.1", "--port", String(port)],
    {
      cwd: checkout,
      environment: runtime,
    },
  );
  await ready(origin + "/api/health/ready", web);
  // The first request compiles a page. Do it before a person has to wait. The
  // screens of the vault answer only to a session, which the open preview gives.
  const visit = (path, options) =>
    fetch(origin + path, { signal: AbortSignal.timeout(30_000), ...options });
  await Promise.allSettled(
    ["/en/auth/signin", "/api/auth/session"].map((path) => visit(path)),
  );
  const session = await visit("/api/auth/local-vault", {
    method: "POST",
    headers: { Origin: origin },
  }).catch(() => null);
  const cookie = session?.headers
    .getSetCookie()
    .map((value) => value.split(";")[0])
    .join("; ");
  if (cookie)
    await Promise.allSettled(
      [
        "/en/dashboard/cassaforte",
        "/api/vault/status",
        "/api/vault/unlock/data",
        "/api/webauthn/credentials",
        "/api/passwords",
        "/api/folders",
      ].map((path) => visit(path, { headers: { Cookie: cookie } })),
    );
  await writeFile(
    resolve(".local/vault-preview.env"),
    `PERSONAL_VAULT_PREVIEW_ORIGIN=${origin}\n`,
    { mode: 0o600 },
  );
  console.log(`Personal Vault preview: ${origin}`);
  console.log(`Synthetic sign-ins: ${join(directory, "identities.json")}`);
  await Promise.race(
    [web, identity, redis].map(
      (child) => new Promise((resolve) => child.once("close", resolve)),
    ),
  );
} catch (error) {
  if (!stopping) {
    console.error(error.message);
    process.exitCode = 1;
  }
} finally {
  await stop();
}
