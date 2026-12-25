import { S3Client } from "@aws-sdk/client-s3";

export function meetingRecordingStorage(env = process.env) {
  const {
    MEETINGS_RECORDING_S3_BUCKET: bucket,
    MEETINGS_RECORDING_S3_ENDPOINT: endpoint,
    MEETINGS_RECORDING_S3_ACCESS_KEY_ID: accessKeyId,
    MEETINGS_RECORDING_S3_SECRET_ACCESS_KEY: secretAccessKey,
    MEETINGS_RECORDING_S3_REGION: region = "us-east-1",
  } = env;
  if (!bucket || !endpoint || !accessKeyId || !secretAccessKey) return null;
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    throw new Error("Invalid meeting recording storage endpoint.");
  }
  if (
    url.username ||
    url.password ||
    url.origin !== endpoint ||
    (url.protocol !== "https:" &&
      !(
        env.NODE_ENV !== "production" &&
        url.protocol === "http:" &&
        url.hostname === "127.0.0.1"
      ))
  )
    throw new Error("Configure an approved private recording storage origin.");
  return {
    bucket,
    region,
    endpoint,
    accessKeyId,
    secretAccessKey,
    client: new S3Client({
      endpoint,
      region,
      forcePathStyle: true,
      credentials: { accessKeyId, secretAccessKey },
    }),
  };
}

export const meetingRecordingKey = (
  workspace: string,
  meeting: string,
  recording: string,
) => [workspace, "meeting-recordings", meeting, recording + ".mp4"].join("/");
