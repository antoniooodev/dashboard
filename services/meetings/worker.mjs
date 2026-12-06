import pg from "pg";
import {
  liveKitConfiguration,
  meetingRoomName,
  missingLiveKitResource,
} from "../../apps/api/dist/livekit-service.js";
import { runWorker } from "../worker-runtime.mjs";

const connectionString = process.env.MEETINGS_WORKER_DATABASE_URL;
const liveKit = liveKitConfiguration();
if (!connectionString || !liveKit)
  throw new Error("Configure the Meetings worker database login and LiveKit.");

const database = new pg.Pool({
  connectionString,
  max: 1,
  connectionTimeoutMillis: 2500,
  query_timeout: 5000,
  statement_timeout: 4000,
});
database.on("error", () =>
  console.warn("Meetings worker database unavailable"),
);
const { rooms } = liveKit;
let nextReconciliationAt = 0;

await runWorker({
  name: "Meetings worker",
  port: Number(process.env.MEETINGS_WORKER_HEALTH_PORT ?? 4321),
  close: () => database.end(),
  async cycle() {
    if (Date.now() >= nextReconciliationAt) {
      await database.query("SELECT reconcile_meeting_media_sessions()");
      nextReconciliationAt = Date.now() + 2500;
    }
    const {
      rows: [job],
    } = await database.query("SELECT * FROM claim_meeting_media_job()");
    if (!job) return 300;
    let completed = true;
    try {
      const room = meetingRoomName(job.meeting_id);
      if (job.participant_id)
        await rooms.removeParticipant(room, job.participant_id);
      else await rooms.deleteRoom(room);
    } catch (error) {
      completed = missingLiveKitResource(error);
    }
    await database.query("SELECT finish_meeting_media_job($1,$2,$3)", [
      job.id,
      job.lease_id,
      completed,
    ]);
    return 0;
  },
});
