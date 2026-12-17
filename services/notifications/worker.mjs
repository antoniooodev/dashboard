import { deliverNotificationBatch } from "../../apps/api/dist/notification-delivery.js";
import {
  notificationEmailConfigured,
  notificationPushKey,
  notificationTransports,
} from "../../apps/api/dist/notification-providers.js";
import { pool } from "../../apps/api/dist/database.js";
import { runWorker } from "../worker-runtime.mjs";

const origin = new URL(process.env.PUBLIC_ORIGIN);
if (
  !process.env.DATABASE_URL ||
  (!notificationEmailConfigured && !notificationPushKey) ||
  origin.origin !== process.env.PUBLIC_ORIGIN ||
  (origin.protocol !== "https:" &&
    !(
      process.env.NODE_ENV !== "production" &&
      origin.protocol === "http:" &&
      origin.hostname === "127.0.0.1"
    ))
) {
  throw new Error(
    "Configure the Core database and an approved notification provider.",
  );
}
const {
  rows: [role],
} = await pool.query(
  "SELECT current_user AS name,rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user",
);
if (role.name !== "dashboard_runtime" || role.rolsuper || role.rolbypassrls)
  throw new Error("Use the restricted dashboard_runtime database role.");
const transports = notificationTransports(origin.href);
await runWorker({
  name: "Notifications worker",
  port: Number(process.env.NOTIFICATION_WORKER_HEALTH_PORT || 4325),
  close: () => pool.end(),
  async cycle() {
    return (await deliverNotificationBatch(transports)) >= 20 ? 0 : 15000;
  },
});
