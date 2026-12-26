import { randomBytes, randomUUID } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  writeFile,
  copyFile,
} from "node:fs/promises";
import { join, resolve } from "node:path";
import { Secret } from "otpauth";

const [statePath, publicOrigin, image] = process.argv.slice(2);
const origin = URL.parse(publicOrigin ?? "");
if (
  !statePath ||
  origin?.protocol !== "https:" ||
  origin.origin !== publicOrigin ||
  !/^forma-staging:[a-f0-9]{7,40}$/.test(image ?? "")
)
  throw new Error(
    "Provide a private state directory, canonical HTTPS origin and revision-tagged forma-staging image.",
  );

const state = resolve(statePath);
const destination = join(state, "config");
await mkdir(state, { recursive: true, mode: 0o700 });
const existing = await readFile(
  join(destination, "manifest.json"),
  "utf8",
).catch((error) => {
  if (error.code !== "ENOENT") throw error;
  return null;
});
if (existing) {
  const manifest = JSON.parse(existing);
  if (manifest.origin !== publicOrigin || manifest.image !== image)
    throw new Error(
      "Existing staging configuration belongs to a different origin or image. Preserve its credentials and migrate the configuration explicitly.",
    );
  console.log("Existing isolated staging configuration is ready.");
  process.exit(0);
}

const directory = await mkdtemp(join(state, ".config-"));
const write = (name, data) =>
  writeFile(join(directory, name), data, { mode: 0o600 });
const secret = () => randomBytes(32).toString("hex");
const ownerPassword = secret();
const runtimePassword = secret();
const chatPassword = secret();
const keycloakPassword = secret();
const keycloakAdminPassword = secret();
const clientSecret = secret();
const storageKey = randomBytes(12).toString("hex");
const storageSecret = secret();
const realmName = "forma-staging";
const issuer = `${publicOrigin}/idp/realms/${realmName}`;

const accounts = [
  "staging-owner",
  "tester-alpha",
  "tester-beta",
  "uninvited",
].map((username) => ({
  id: randomUUID(),
  username,
  email: `${username}@example.invalid`,
  password: secret(),
}));
const owner = accounts[0];
owner.otp = new Secret({ size: 20 }).base32;
const workspaces = ["Alpha", "Beta"].map((name) => ({
  id: randomUUID(),
  name: `Collaudo ${name}`,
}));

const execution = (
  authenticator,
  priority,
  requirement = "REQUIRED",
  authenticatorConfig,
) => ({
  authenticator,
  priority,
  requirement,
  ...(authenticatorConfig && { authenticatorConfig }),
});
const subflow = (flowAlias, priority, requirement) => ({
  flowAlias,
  priority,
  requirement,
  authenticatorFlow: true,
});
const flow = (alias, topLevel, authenticationExecutions) => ({
  alias,
  providerId: "basic-flow",
  topLevel,
  builtIn: false,
  authenticationExecutions,
});
const realm = {
  realm: realmName,
  enabled: true,
  displayName: "Forma Staging",
  registrationAllowed: false,
  resetPasswordAllowed: false,
  bruteForceProtected: true,
  sslRequired: "external",
  browserFlow: "Forma staging browser",
  attributes: {
    "acr.loa.map": JSON.stringify({ "workspace-membership-mfa": 2 }),
  },
  authenticatorConfig: [
    {
      alias: "Forma password level",
      config: { "loa-condition-level": "1", "loa-max-age": "3600" },
    },
    {
      alias: "Forma MFA level",
      config: { "loa-condition-level": "2", "loa-max-age": "0" },
    },
  ],
  authenticationFlows: [
    flow("Forma staging browser", true, [
      execution("auth-cookie", 10, "ALTERNATIVE"),
      subflow("Forma staging authentication", 20, "ALTERNATIVE"),
    ]),
    flow("Forma staging authentication", false, [
      subflow("Forma staging password", 10, "CONDITIONAL"),
      subflow("Forma staging MFA", 20, "CONDITIONAL"),
    ]),
    flow("Forma staging password", false, [
      execution(
        "conditional-level-of-authentication",
        10,
        "REQUIRED",
        "Forma password level",
      ),
      execution("auth-username-password-form", 20),
    ]),
    flow("Forma staging MFA", false, [
      execution(
        "conditional-level-of-authentication",
        10,
        "REQUIRED",
        "Forma MFA level",
      ),
      execution("auth-otp-form", 20),
    ]),
  ],
  users: accounts.map((account) => ({
    id: account.id,
    username: account.username,
    firstName: "Synthetic",
    lastName: account.username,
    email: account.email,
    emailVerified: true,
    enabled: true,
    credentials: [
      { type: "password", value: account.password, temporary: false },
      ...(account.otp
        ? [
            {
              type: "otp",
              userLabel: "Staging authenticator",
              secretData: JSON.stringify({ value: account.otp }),
              credentialData: JSON.stringify({
                subType: "totp",
                digits: 6,
                period: 30,
                algorithm: "HmacSHA1",
                secretEncoding: "BASE32",
              }),
            },
          ]
        : []),
    ],
  })),
  clients: [
    {
      clientId: "dashboard",
      secret: clientSecret,
      publicClient: false,
      standardFlowEnabled: true,
      directAccessGrantsEnabled: false,
      baseUrl: `${publicOrigin}/`,
      redirectUris: [`${publicOrigin}/api/v1/auth/callback`],
      attributes: {
        "pkce.code.challenge.method": "S256",
        "backchannel.logout.url": `${publicOrigin}/api/v1/auth/backchannel-logout`,
        "backchannel.logout.session.required": "true",
        "post.logout.redirect.uris": `${publicOrigin}/`,
      },
    },
  ],
};

const env = (values) =>
  Object.entries(values)
    .map(([name, value]) => `${name}=${JSON.stringify(String(value))}`)
    .join("\n") + "\n";
const sql = (value) => `'${value.replaceAll("'", "''")}'`;
try {
  await write(
    "compose.env",
    env({
      FORMA_STAGING_STATE: destination,
      PUBLIC_HOST: origin.host,
      FORMA_RELEASE_IMAGE: image,
    }),
  );
  await write(
    "database.env",
    env({
      POSTGRES_USER: "release_owner",
      POSTGRES_PASSWORD: ownerPassword,
      POSTGRES_DB: "forma",
    }),
  );
  await write(
    "migration.env",
    `MIGRATIONS_DATABASE_URL=postgresql://release_owner:${ownerPassword}@database:5432/forma\n`,
  );
  await write(
    "identity.env",
    env({
      KC_BOOTSTRAP_ADMIN_USERNAME: "staging-keycloak-admin",
      KC_BOOTSTRAP_ADMIN_PASSWORD: keycloakAdminPassword,
      KC_DB: "postgres",
      KC_DB_URL: "jdbc:postgresql://database:5432/keycloak",
      KC_DB_USERNAME: "keycloak_staging",
      KC_DB_PASSWORD: keycloakPassword,
      KC_HOSTNAME: `${publicOrigin}/idp`,
      KC_HTTP_RELATIVE_PATH: "/idp",
      KC_HTTP_ENABLED: "true",
      KC_PROXY_HEADERS: "xforwarded",
      KC_HEALTH_ENABLED: "true",
      JAVA_OPTS_KC_HEAP: "-Xms256m -Xmx768m",
    }),
  );
  await write(
    "storage.env",
    env({
      AWS_ACCESS_KEY_ID: storageKey,
      AWS_SECRET_ACCESS_KEY: storageSecret,
      S3_BUCKET: "forma-staging-attachments",
    }),
  );
  await write(
    "application.env",
    env({
      PUBLIC_ORIGIN: publicOrigin,
      AUTH_TRUSTED_CLIENT_IP_KEY: secret(),
      DATABASE_URL: `postgresql://dashboard_runtime:${runtimePassword}@database:5432/forma`,
      CHAT_DATABASE_URL: `postgresql://dashboard_chat_runtime:${chatPassword}@database:5432/forma`,
      CHAT_SERVICE_ENABLED: "1",
      OIDC_ISSUER: issuer,
      OIDC_CLIENT_ID: "dashboard",
      OIDC_CLIENT_SECRET: clientSecret,
      OIDC_MEMBERSHIP_MFA_ACR: "workspace-membership-mfa",
      OIDC_ACCOUNT_ACTIONS: "keycloak",
      OIDC_BACKCHANNEL_LOGOUT: "keycloak",
      OIDC_RP_LOGOUT: "keycloak",
      S3_ENDPOINT: "http://storage:8333",
      S3_BUCKET: "forma-staging-attachments",
      S3_ACCESS_KEY_ID: storageKey,
      S3_SECRET_ACCESS_KEY: storageSecret,
      CLAMAV_HOST: "scanner",
      CLAMAV_PORT: "3310",
    }),
  );
  await write(
    "database-bootstrap.sql",
    `
SELECT 'CREATE ROLE dashboard_runtime LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD ${sql(runtimePassword).replaceAll("'", "''")}' WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname='dashboard_runtime')\\gexec
SELECT 'CREATE ROLE dashboard_chat_runtime LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD ${sql(chatPassword).replaceAll("'", "''")}' WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname='dashboard_chat_runtime')\\gexec
SELECT 'CREATE ROLE keycloak_staging LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD ${sql(keycloakPassword).replaceAll("'", "''")}' WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname='keycloak_staging')\\gexec
SELECT 'CREATE DATABASE keycloak OWNER keycloak_staging' WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname='keycloak')\\gexec
REVOKE CONNECT ON DATABASE keycloak FROM PUBLIC;
GRANT CONNECT ON DATABASE keycloak TO keycloak_staging;
REVOKE CONNECT ON DATABASE forma FROM PUBLIC;
GRANT CONNECT ON DATABASE forma TO dashboard_runtime, dashboard_chat_runtime;
`,
  );
  await write("realm.json", JSON.stringify(realm, null, 2));
  await write(
    "accounts.json",
    JSON.stringify(
      {
        origin: publicOrigin,
        issuer,
        accounts,
        workspaces,
        startDate: new Date().toISOString().slice(0, 10),
      },
      null,
      2,
    ),
  );
  await write(
    "fixture-bootstrap.sql",
    `
BEGIN;
INSERT INTO identities(issuer,subject,name) VALUES(${sql(issuer)},${sql(owner.id)},'Staging coordinator') ON CONFLICT(issuer,subject) DO NOTHING;
SELECT bootstrap_platform_owner((SELECT id FROM identities WHERE issuer=${sql(issuer)} AND subject=${sql(owner.id)})) WHERE NOT EXISTS(SELECT FROM platform_owner_seat WHERE owner_id IS NOT NULL);
${workspaces
  .map(
    (
      workspace,
    ) => `INSERT INTO workspaces(id,name) VALUES('${workspace.id}',${sql(workspace.name)}) ON CONFLICT(id) DO NOTHING;
INSERT INTO memberships(workspace_id,user_id) SELECT '${workspace.id}',id FROM identities WHERE issuer=${sql(issuer)} AND subject=${sql(owner.id)} ON CONFLICT DO NOTHING;
INSERT INTO workspace_invitation_managers(workspace_id,user_id) SELECT '${workspace.id}',id FROM identities WHERE issuer=${sql(issuer)} AND subject=${sql(owner.id)} ON CONFLICT DO NOTHING;
INSERT INTO workspace_storage_policies(workspace_id,quota_bytes,retention_days) VALUES('${workspace.id}',104857600,30) ON CONFLICT DO NOTHING;
INSERT INTO workspace_modules(workspace_id,module) SELECT '${workspace.id}',module FROM unnest(ARRAY['projects','tasks','calendar','notes','chat','storage','finance','warehouse']) AS module ON CONFLICT DO NOTHING;`,
  )
  .join("\n")}
COMMIT;
`,
  );
  await copyFile(
    new URL("../infrastructure/staging/gateway.conf.template", import.meta.url),
    join(directory, "gateway.conf.template"),
  );
  await write(
    "manifest.json",
    JSON.stringify(
      { origin: publicOrigin, image, realm: realmName, synthetic: true },
      null,
      2,
    ),
  );
  await rename(directory, destination);
  console.log(
    "Isolated staging configuration created. Credentials remain in the private state directory.",
  );
} catch (error) {
  await rm(directory, { recursive: true, force: true });
  throw error;
}
