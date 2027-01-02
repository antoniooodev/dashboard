import type { PoolClient } from "pg";
import type { PushSubscription } from "web-push";
import {
  chatConfigured,
  defaultTimeZone,
  digest,
  pool,
  transaction,
} from "./database.js";
import {
  notificationEmailConfigured,
  notificationPushKey,
  notificationTransports,
} from "./notification-providers.js";
import { pendingCalendarReminders } from "./calendar-reminders.js";
import type { Language } from "./languages.js";
import { visibleNotificationRows } from "./visible-notifications.js";

type Transports = ReturnType<typeof notificationTransports>;
type Recipient = { workspace_id: string; user_id: string };
type DeliveryPreference = {
  email_mode: "off" | "instant" | "digest";
  email_since: Date;
  quiet_start: number | null;
  quiet_end: number | null;
  minute: number;
  digest_day: string | null;
  language: Language;
};

function isQuiet({
  quiet_start: start,
  quiet_end: end,
  minute,
}: DeliveryPreference) {
  if (start === null || end === null) return false;
  return start < end
    ? minute >= start && minute < end
    : minute >= start || minute < end;
}

async function unreadKeys(
  db: PoolClient,
  workspace: string,
  user: string,
  channel: string,
  since: Date,
  digestDay: string | null = null,
) {
  const { rows } = await db.query<{ key: string }>(
    `WITH visible AS NOT MATERIALIZED (
       SELECT source||':'||id AS key,occurred_at,is_read FROM (${visibleNotificationRows("$6")}) inbox
       UNION ALL
       SELECT 'reminder:'||id||':'||extract(epoch FROM starts_at),remind_at,false
       FROM (${pendingCalendarReminders}) reminders
     )
     SELECT v.key FROM visible v
     WHERE NOT v.is_read AND v.occurred_at>=greatest($4::timestamptz,now()-interval '7 days')
       AND NOT EXISTS (SELECT FROM notification_delivery_receipts r WHERE
         r.workspace_id=$1 AND r.user_id=$2 AND r.channel=$3
         AND (r.notice=v.key OR r.notice='digest:'||$5::text))
     ORDER BY v.occurred_at,v.key LIMIT 250`,
    [workspace, user, channel, since, digestDay, chatConfigured],
  );
  return rows.map(({ key }) => key);
}

async function recordReceipts(
  db: PoolClient,
  workspace: string,
  user: string,
  channel: string,
  keys: string[],
) {
  await db.query(
    `INSERT INTO notification_delivery_receipts(workspace_id,user_id,channel,notice)
     SELECT $1,$2,$3,unnest($4::text[]) ON CONFLICT DO NOTHING`,
    [workspace, user, channel, keys],
  );
}

async function emailRecipient(
  db: PoolClient,
  transports: Transports,
  workspace: string,
  user: string,
  preference: DeliveryPreference,
) {
  if (preference.email_mode === "off") return false;
  const daily = preference.email_mode === "digest";
  if (daily && !preference.digest_day) return false;
  const {
    rows: [contact],
  } = await db.query<{ address: string }>(
    "SELECT address FROM notification_verified_addresses WHERE user_id=$1 FOR SHARE",
    [user],
  );
  if (!contact) return false;
  const keys = await unreadKeys(
    db,
    workspace,
    user,
    "email",
    preference.email_since,
    daily ? preference.digest_day : null,
  );
  if (!keys.length) return false;
  const dayKey = daily ? "digest:" + preference.digest_day : null;
  const messageId = digest(
    JSON.stringify([workspace, user, dayKey ?? keys[0]]),
  );
  let sent;
  try {
    sent = await transports.email(
      contact.address,
      messageId,
      daily ? keys.length : null,
      preference.language,
    );
  } catch {
    return true;
  }
  if (!sent) return true;
  if (dayKey) keys.push(dayKey);
  await recordReceipts(db, workspace, user, "email", keys);
  return false;
}

async function pushRecipient(
  db: PoolClient,
  transports: Transports,
  workspace: string,
  user: string,
  language: Language,
) {
  const { rows } = await db.query<{
    subscription: PushSubscription;
    session_digest: string;
    subscribed_at: Date;
  }>(
    `SELECT b.subscription,b.session_digest,b.subscribed_at
     FROM notification_push_subscriptions b
     WHERE (b.workspace_id,b.user_id)=($1,$2) AND lock_notification_push_session($1,b.session_digest)
     ORDER BY b.subscribed_at DESC`,
    [workspace, user],
  );
  let retry = false;
  for (const browser of rows) {
    const channel = "push:" + digest(browser.session_digest);
    const keys = await unreadKeys(
      db,
      workspace,
      user,
      channel,
      browser.subscribed_at,
    );
    if (!keys.length) continue;
    const delivery = await transports
      .push(browser.subscription, language)
      .catch(() => "retry");
    if (delivery === "sent") {
      await recordReceipts(db, workspace, user, channel, keys);
    } else if (delivery === "expired") {
      await db.query(
        "DELETE FROM notification_push_subscriptions WHERE workspace_id=$1 AND user_id=$2 AND session_digest=$3",
        [workspace, user, browser.session_digest],
      );
    } else {
      retry = true;
    }
  }
  return retry;
}

async function deliverRecipient(
  { workspace_id: workspace, user_id: user }: Recipient,
  transports: Transports,
  emailEnabled: boolean,
  pushEnabled: boolean,
) {
  await transaction(async (db) => {
    await db.query(
      `SELECT set_config('app.user_id',$2,true),set_config('app.workspace_id',$1,true),
        pg_advisory_xact_lock_shared(hashtextextended($1::uuid::text,5321))`,
      [workspace, user],
    );
    const member = await db.query(
      "SELECT 1 WHERE permitted_workspace($1) AND active_workspace_member($2,$1)",
      [workspace, user],
    );
    if (!member.rowCount) return;
    await db.query(
      "SELECT set_config('TimeZone',coalesce((SELECT timezone FROM profile_preferences WHERE user_id=$1),$2),true)",
      [user, defaultTimeZone],
    );
    const {
      rows: [preference],
    } = await db.query<DeliveryPreference>(
      `SELECT p.email_mode,p.email_since,p.quiet_start,p.quiet_end,
        extract(hour FROM localtime)::integer*60+extract(minute FROM localtime)::integer AS minute,
        CASE WHEN p.email_since<=due.local_day+make_interval(mins=>p.digest_at)
          THEN due.local_day::date::text END AS digest_day,
        coalesce((SELECT language FROM profile_preferences WHERE user_id=$2),'en') AS language
      FROM notification_delivery_preferences p
      CROSS JOIN LATERAL (
        SELECT current_date-(CASE WHEN localtime<make_time(p.digest_at/60,p.digest_at%60,0) THEN 1 ELSE 0 END) AS local_day
      ) due
      WHERE p.workspace_id=$1 AND p.user_id=$2 AND p.next_check<=now()
      FOR UPDATE OF p SKIP LOCKED`,
      [workspace, user],
    );
    if (!preference) return;
    const {
      rows: [allowed],
    } = await db.query<{ email: boolean; push: boolean }>(
      "SELECT * FROM lock_notification_channels($1)",
      [workspace],
    );
    let retry = false;
    if (allowed && !isQuiet(preference)) {
      if (emailEnabled && allowed.email)
        retry = await emailRecipient(
          db,
          transports,
          workspace,
          user,
          preference,
        );
      if (pushEnabled && allowed.push)
        retry =
          (await pushRecipient(
            db,
            transports,
            workspace,
            user,
            preference.language,
          )) || retry;
    }
    await db.query(
      `UPDATE notification_delivery_preferences SET
         next_check=now()+make_interval(secs=>CASE WHEN $3::boolean THEN least(3600,60*(2^failures)::integer) ELSE 60 END),
         failures=CASE WHEN $3::boolean THEN least(failures+1,10) ELSE 0 END
       WHERE workspace_id=$1 AND user_id=$2`,
      [workspace, user, retry],
    );
    await db.query(
      "DELETE FROM notification_delivery_receipts WHERE workspace_id=$1 AND user_id=$2 AND sent_at<now()-interval '14 days'",
      [workspace, user],
    );
  });
}

export async function deliverNotificationBatch(
  transports: Transports,
  emailEnabled = notificationEmailConfigured,
  pushEnabled = Boolean(notificationPushKey),
) {
  const { rows } = await pool.query<Recipient>(
    "SELECT * FROM due_notification_recipients($1,$2)",
    [emailEnabled, pushEnabled],
  );
  for (const recipient of rows) {
    await deliverRecipient(recipient, transports, emailEnabled, pushEnabled);
  }
  return rows.length;
}
