import { createHash, randomBytes } from "node:crypto";
import { access, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";

/** The vault of the app, or nothing when this package does not carry it. */
export const vaultFolder = path.resolve("vault");
export const vaultPackaged = () =>
  access(path.join(vaultFolder, "server.js")).then(
    () => true,
    () => false,
  );

const names = [
  "runtime",
  "auth",
  "verifier",
  "applicationKey",
  "webauthnPrf",
  "session",
];

/**
 * Secrets of the vault's own service. They protect its sessions and its
 * checks. None of them opens the vault: only the master password does.
 */
export async function vaultSecrets(directory) {
  const file = path.join(directory, "vault.json");
  let secrets;
  try {
    secrets = JSON.parse(await readFile(file, "utf8"));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    secrets = Object.fromEntries(
      names.map((name) => [name, randomBytes(32).toString("hex")]),
    );
    await writeFile(file, JSON.stringify(secrets), { flag: "wx", mode: 0o600 });
  }
  if (!names.every((name) => /^[a-f0-9]{64}$/.test(secrets[name])))
    throw new Error("The configuration of the vault is invalid.");
  return secrets;
}

/**
 * The vault keeps its own database and its own role, so the dashboard cannot
 * read the vault and the vault cannot read the dashboard.
 */
export async function prepareVaultDatabase(connect, secrets, dashboardRoles) {
  const server = await connect("postgres");
  try {
    const has = async (sql) => Boolean((await server.query(sql)).rowCount);
    if (!(await has("SELECT 1 FROM pg_roles WHERE rolname='passwd_app'")))
      await server.query(
        `CREATE ROLE passwd_app LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD '${secrets.runtime}'`,
      );
    if (!(await has("SELECT 1 FROM pg_database WHERE datname='vault'")))
      await server.query("CREATE DATABASE vault");
    await server.query("ALTER DATABASE vault SET timezone='UTC'");
    await server.query(
      "REVOKE ALL ON DATABASE postgres, vault, template1 FROM PUBLIC",
    );
    await server.query(
      `GRANT CONNECT ON DATABASE postgres TO ${dashboardRoles.join(",")}`,
    );
    await server.query("GRANT CONNECT ON DATABASE vault TO passwd_app");
  } finally {
    await server.end();
  }
  const db = await connect("vault");
  try {
    await db.query(`GRANT USAGE ON SCHEMA public TO passwd_app;
      ALTER DEFAULT PRIVILEGES IN SCHEMA public
        GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO passwd_app;
      ALTER DEFAULT PRIVILEGES IN SCHEMA public
        GRANT USAGE, SELECT ON SEQUENCES TO passwd_app;
      CREATE SCHEMA IF NOT EXISTS forma;
      CREATE TABLE IF NOT EXISTS forma.vault_migrations(
        name text PRIMARY KEY,
        checksum text NOT NULL,
        applied_at timestamptz NOT NULL DEFAULT now()
      )`);
    const { rows } = await db.query(
      "SELECT name,checksum FROM forma.vault_migrations",
    );
    const applied = new Map(rows.map((row) => [row.name, row.checksum]));
    const folder = path.join(vaultFolder, "migrations");
    const entries = await readdir(folder, { withFileTypes: true });
    const migrations = entries
      .filter((entry) => entry.isDirectory() && /^\w+$/.test(entry.name))
      .map((entry) => entry.name)
      .sort();
    for (const name of migrations) {
      const sql = await readFile(path.join(folder, name, "migration.sql"));
      const checksum = createHash("sha256").update(sql).digest("hex");
      if (applied.has(name)) {
        if (applied.get(name) !== checksum)
          throw new Error(`The vault change ${name} is not the applied one.`);
        continue;
      }
      // One message is one transaction, unless the change opens its own. The
      // record travels with it, so a failed change runs again at the next start.
      await db
        .query(
          `${sql}\n;INSERT INTO forma.vault_migrations(name,checksum) VALUES('${name}','${checksum}')`,
        )
        .catch((error) => {
          throw new Error(`The vault change ${name} failed: ${error.message}`);
        });
    }
  } finally {
    await db.end();
  }
}

export const vaultEnvironment = ({
  secrets,
  key,
  origin,
  dashboard,
  port,
}) => ({
  DATABASE_URL: `postgresql://passwd_app:${secrets.runtime}@127.0.0.1:${port}/vault`,
  PORT: new URL(origin).port,
  HOSTNAME: "127.0.0.1",
  AUTH_URL: origin,
  APP_URL: origin,
  AUTH_TRUST_HOST: "true",
  AUTH_SECRET: secrets.auth,
  VERIFIER_PEPPER_KEY: secrets.verifier,
  SHARE_MASTER_KEY: secrets.applicationKey,
  SESSION_TOKEN_HMAC_KEY: secrets.session,
  WEBAUTHN_RP_ID: "localhost",
  WEBAUTHN_RP_NAME: "Forma",
  WEBAUTHN_RP_ORIGIN: origin,
  WEBAUTHN_PRF_SECRET: secrets.webauthnPrf,
  FORMA_VAULT_PREVIEW: "1",
  FORMA_VAULT_OPEN_PREVIEW: "1",
  FORMA_VAULT_DESKTOP: "1",
  FORMA_DASHBOARD_ORIGIN: dashboard,
  FORMA_DESKTOP_KEY: key,
});
