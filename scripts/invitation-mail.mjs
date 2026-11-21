import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
import nodemailer from "nodemailer";
import pg from "pg";
import { invitationEmail } from "../apps/api/dist/invitation-email.js";
import {
  invitationMailKey,
  invitationMailSecret,
} from "../apps/api/dist/invitation-link.js";

function endpoint(value) {
  try {
    return new URL(value);
  } catch {
    throw new Error("Configure valid invitation mail endpoint URLs.");
  }
}

function configuration(env) {
  const key = invitationMailKey(env.INVITATION_MAIL_TOKEN_KEY);
  const from = invitationEmail(env.INVITATION_MAIL_FROM);
  if (!env.INVITATION_MAIL_DATABASE_URL || !key || !from)
    throw new Error(
      "Configure the dedicated invitation mail login, token key and sender.",
    );
  const smtp = endpoint(env.INVITATION_SMTP_URL);
  const publicUrl = endpoint(env.PUBLIC_ORIGIN);
  const loopback = env.NODE_ENV !== "production";
  if (
    (publicUrl.protocol !== "https:" &&
      !(
        loopback &&
        publicUrl.protocol === "http:" &&
        publicUrl.hostname === "127.0.0.1"
      )) ||
    publicUrl.origin !== env.PUBLIC_ORIGIN
  )
    throw new Error("Configure PUBLIC_ORIGIN as a canonical origin.");
  if (
    !["smtp:", "smtps:"].includes(smtp.protocol) ||
    !smtp.hostname ||
    (smtp.pathname && smtp.pathname !== "/") ||
    smtp.search ||
    smtp.hash ||
    Boolean(smtp.username) !== Boolean(smtp.password)
  )
    throw new Error(
      "Configure an SMTP endpoint and optional username and password.",
    );
  const secure = smtp.protocol === "smtps:";
  const ignoreTLS = !secure && loopback && smtp.hostname === "127.0.0.1";
  return {
    key,
    from,
    publicUrl,
    databaseUrl: env.INVITATION_MAIL_DATABASE_URL,
    smtp: {
      host: smtp.hostname,
      port: Number(smtp.port || (secure ? 465 : ignoreTLS ? 25 : 587)),
      secure,
      ignoreTLS,
      requireTLS: !secure && !ignoreTLS,
      auth: smtp.username
        ? {
            user: decodeURIComponent(smtp.username),
            pass: decodeURIComponent(smtp.password),
          }
        : undefined,
      connectionTimeout: 8_000,
      greetingTimeout: 8_000,
      socketTimeout: 8_000,
      disableFileAccess: true,
      disableUrlAccess: true,
    },
  };
}

async function send(transport, settings, candidate, job) {
  const recipient = invitationEmail(job.email);
  const secret = invitationMailSecret(
    settings.key,
    candidate.workspace_id,
    job.nonce,
  );
  if (
    !recipient ||
    createHash("sha256").update(secret).digest("hex") !== job.secret_digest
  )
    return "failed";

  const url = new URL("/invito", settings.publicUrl);
  url.hash = secret;
  try {
    const info = await transport.sendMail({
      from: { name: "Forma", address: settings.from },
      to: { address: recipient },
      envelope: { from: settings.from, to: [recipient] },
      messageId:
        "<invitation-" + candidate.id + "@" + settings.from.split("@")[1] + ">",
      subject: "Invito a Forma",
      text:
        "Sei stato invitato a un workspace su Forma. Apri il link e accedi con questo indirizzo email.\n\n" +
        url.href +
        "\n\nIl link è valido per 24 ore dalla creazione dell’invito. " +
        "Se devi ancora configurare il tuo account, segui prima le istruzioni ricevute dal servizio di accesso.",
      textEncoding: "base64",
      signal: AbortSignal.timeout(10_000),
    });
    return info.accepted.length === 1 ? "sent" : "failed";
  } catch (error) {
    return Number(error.responseCode) >= 500 ? "failed" : "retry";
  }
}

export async function deliverInvitationMail(env = process.env, batchSize = 10) {
  if (!Number.isSafeInteger(batchSize) || batchSize < 1 || batchSize > 25)
    throw new Error("Use a batch size between 1 and 25.");
  const settings = configuration(env);
  const db = new pg.Client({
    connectionString: settings.databaseUrl,
    connectionTimeoutMillis: 5_000,
    statement_timeout: 5_000,
    idle_in_transaction_session_timeout: 15_000,
  });
  const transport = nodemailer.createTransport(settings.smtp);
  const counts = { sent: 0, queued: 0, failed: 0 };
  try {
    await db.connect();
    const {
      rows: [role],
    } = await db.query(`
      SELECT current_user AS name, rolsuper, rolbypassrls, rolcreaterole, rolcreatedb, rolreplication,
        has_table_privilege(current_user,'workspace_invitations','SELECT,INSERT,UPDATE,DELETE') AS table_access,
        has_table_privilege(current_user,'workspace_invitation_mail_delegations','SELECT,INSERT,UPDATE,DELETE') AS delegation_access
      FROM pg_roles WHERE rolname=current_user
    `);
    if (
      !role ||
      role.name === "dashboard_runtime" ||
      role.rolsuper ||
      role.rolbypassrls ||
      role.rolcreaterole ||
      role.rolcreatedb ||
      role.rolreplication ||
      role.table_access ||
      role.delegation_access
    )
      throw new Error("Use a restricted invitation mail database role.");

    const { rows: candidates } = await db.query(
      "SELECT * FROM pending_workspace_invitation_mail($1)",
      [batchSize],
    );
    for (const candidate of candidates) {
      const scope = [candidate.workspace_id, candidate.id];
      await db.query("BEGIN");
      try {
        const {
          rows: [job],
        } = await db.query(
          "SELECT * FROM lock_workspace_invitation_mail($1,$2)",
          scope,
        );
        if (!job) {
          await db.query("COMMIT");
          continue;
        }
        const outcome = await send(transport, settings, candidate, job);
        const {
          rows: [{ state }],
        } = await db.query(
          "SELECT settle_workspace_invitation_mail($1,$2,$3) AS state",
          [...scope, outcome],
        );
        if (!state) throw new Error("Invitation mail could not be settled.");
        await db.query("COMMIT");
        counts[state]++;
      } catch (error) {
        await db.query("ROLLBACK");
        throw error;
      }
    }
    return counts;
  } finally {
    transport.close();
    await db.end();
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    console.log(
      await deliverInvitationMail(process.env, Number(process.argv[2] ?? 10)),
    );
  } catch {
    console.error(
      "Invitation mail worker failed. Check its configuration and database access.",
    );
    process.exitCode = 1;
  }
}
