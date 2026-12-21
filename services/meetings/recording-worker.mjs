import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
} from "@aws-sdk/client-s3";
import {
  EgressClient,
  EgressStatus,
  EncodedFileOutput,
  EncodedFileType,
  S3Upload,
} from "livekit-server-sdk";
import pg from "pg";
import {
  liveKitConfiguration,
  meetingRoomName,
} from "../../apps/api/dist/livekit-service.js";
import {
  meetingRecordingStorage,
  meetingRecordingKey,
} from "../../apps/api/dist/meeting-recording-storage.js";
import { runWorker } from "../worker-runtime.mjs";

const storage = meetingRecordingStorage();
const livekit = liveKitConfiguration();
const connectionString = process.env.MEETINGS_WORKER_DATABASE_URL;
if (!storage || !livekit || !connectionString)
  throw new Error(
    "Configure the Meetings worker login, LiveKit Egress and recording storage.",
  );

const transcriptUrl = process.env.MEETINGS_TRANSCRIPTION_URL;
const transcriptModel = process.env.MEETINGS_TRANSCRIPTION_MODEL;
const transcriptToken = process.env.MEETINGS_TRANSCRIPTION_TOKEN;
if (transcriptUrl) {
  let url;
  try {
    url = new URL(transcriptUrl);
  } catch {
    throw new Error("Invalid meeting transcription endpoint.");
  }
  const local =
    process.env.NODE_ENV !== "production" &&
    url.protocol === "http:" &&
    url.hostname === "127.0.0.1";
  if (
    (url.protocol !== "https:" && !local) ||
    url.username ||
    url.password ||
    url.hash ||
    url.search ||
    !transcriptModel ||
    !transcriptToken
  )
    throw new Error(
      "Configure the approved transcription endpoint and credentials.",
    );
}
const egress = new EgressClient(
  livekit.upstream.origin,
  livekit.key,
  livekit.secret,
  {
    requestTimeout: 6,
    failover: false,
  },
);
const database = new pg.Pool({
  connectionString,
  max: 1,
  connectionTimeoutMillis: 2500,
  statement_timeout: 5000,
});
database.on("error", () =>
  console.warn("Meeting recording database unavailable"),
);

async function transcribe(Key) {
  if (!transcriptUrl) return null;
  const Bucket = storage.bucket;
  const maximum = 24 * 1024 * 1024;
  const size = (
    await storage.client.send(new HeadObjectCommand({ Bucket, Key }))
  ).ContentLength;
  if (!size || size > maximum) return null;
  const { Body } = await storage.client.send(
    new GetObjectCommand({ Bucket, Key }),
  );
  const bytes = await Body.transformToByteArray();
  if (bytes.length > maximum) return null;
  const form = new FormData();
  form.set("file", new Blob([bytes], { type: "video/mp4" }), "recording.mp4");
  form.set("model", transcriptModel);
  const response = await fetch(transcriptUrl, {
    method: "POST",
    body: form,
    headers: { Authorization: "Bearer " + transcriptToken },
    signal: AbortSignal.timeout(25000),
    redirect: "error",
  });
  if (!response.ok) return null;
  const { text } = await response.json();
  if (
    typeof text !== "string" ||
    !text.trim() ||
    text.length > 128000 ||
    text.includes("\0")
  )
    return null;
  return text;
}

async function processRecording(db, job) {
  const Key = meetingRecordingKey(job.workspace_id, job.meeting_id, job.id);
  const room = meetingRoomName(job.meeting_id);
  const finish = (
    state,
    provider = null,
    transcription = null,
    transcript = null,
  ) =>
    db.query("SELECT finish_meeting_capture($1,$2,$3,$4,$5)", [
      job.id,
      state,
      provider,
      transcription,
      transcript,
    ]);

  if (job.state === "purge") {
    await storage.client.send(
      new DeleteObjectCommand({ Bucket: storage.bucket, Key }),
    );
    await finish("expired", null, "expired");
    return;
  }
  if (job.state === "ready") {
    const text = await transcribe(Key).catch(() => null);
    await finish("ready", null, text ? "ready" : "failed", text);
    return;
  }

  const sessions = await egress.listEgress({
    roomName: room,
    ...(job.provider_id && { egressId: job.provider_id }),
  });
  let recording = sessions.find(
    (session) =>
      session.egressId === job.provider_id ||
      session.fileResults.some((file) => file.filename === Key) ||
      (session.request.case === "roomComposite" &&
        session.request.value.fileOutputs.some(
          (file) => file.filepath === Key,
        )),
  );

  if (!recording && job.state === "queued" && !job.provider_id) {
    recording = await egress.startRoomCompositeEgress(
      room,
      new EncodedFileOutput({
        fileType: EncodedFileType.MP4,
        // The retention worker owns only the MP4 object.
        disableManifest: true,
        filepath: Key,
        output: {
          case: "s3",
          value: new S3Upload({
            bucket: storage.bucket,
            region: storage.region,
            endpoint: storage.endpoint,
            accessKey: storage.accessKeyId,
            secret: storage.secretAccessKey,
            forcePathStyle: true,
          }),
        },
      }),
    );
  }
  if (!recording) {
    await finish(
      "failed",
      null,
      job.transcription_state === "queued" ? "failed" : null,
    );
    return;
  }
  const id = recording.egressId;
  if (recording.status === EgressStatus.EGRESS_COMPLETE) {
    const { ContentLength } = await storage.client.send(
      new HeadObjectCommand({ Bucket: storage.bucket, Key }),
    );
    if (!ContentLength) throw new Error("Meeting recording output unavailable");
    await finish("ready", id);
  } else if (
    recording.status === EgressStatus.EGRESS_ACTIVE ||
    recording.status === EgressStatus.EGRESS_STARTING ||
    recording.status === EgressStatus.EGRESS_ENDING
  ) {
    if (
      job.state === "stopping" &&
      recording.status !== EgressStatus.EGRESS_ENDING
    )
      await egress.stopEgress(id);
    await finish(
      job.state === "stopping"
        ? "stopping"
        : recording.status === EgressStatus.EGRESS_ACTIVE
          ? "recording"
          : "queued",
      id,
    );
  } else {
    await finish(
      "failed",
      id,
      job.transcription_state === "queued" ? "failed" : null,
    );
  }
}

await runWorker({
  name: "Meeting recording worker",
  port: Number(process.env.MEETINGS_RECORDING_WORKER_HEALTH_PORT || 4326),
  async close() {
    storage.client.destroy();
    await database.end();
  },
  async cycle() {
    const db = await database.connect();
    let job;
    try {
      await db.query("BEGIN");
      const result = await db.query(
        "SELECT * FROM lock_next_meeting_capture()",
      );
      job = result.rows[0];
      if (job) await processRecording(db, job);
      await db.query("COMMIT");
      return job ? 0 : 1500;
    } catch (error) {
      await db.query("ROLLBACK");
      if (job) await db.query("SELECT defer_meeting_capture($1)", [job.id]);
      throw error;
    } finally {
      db.release();
    }
  },
});
