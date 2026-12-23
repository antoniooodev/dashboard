import { RoomServiceClient } from "livekit-server-sdk";

export function liveKitConfiguration(env = process.env) {
  const { MEETINGS_SFU_URL, MEETINGS_API_KEY, MEETINGS_API_SECRET } = env;
  if (!MEETINGS_SFU_URL || !MEETINGS_API_KEY || !MEETINGS_API_SECRET)
    return null;
  const upstream = new URL(MEETINGS_SFU_URL);
  if (
    !["http:", "https:"].includes(upstream.protocol) ||
    upstream.username ||
    upstream.password ||
    upstream.pathname !== "/" ||
    upstream.search ||
    upstream.hash
  ) {
    throw new Error(
      "MEETINGS_SFU_URL must be the private LiveKit HTTP origin.",
    );
  }
  return {
    upstream,
    key: MEETINGS_API_KEY,
    secret: MEETINGS_API_SECRET,
    rooms: new RoomServiceClient(
      upstream.origin,
      MEETINGS_API_KEY,
      MEETINGS_API_SECRET,
      { requestTimeout: 4, failover: false },
    ),
  };
}

export const meetingRoomName = (meeting: string) => "forma-" + meeting;

export function missingLiveKitResource(error: unknown) {
  return (
    typeof error === "object" &&
    error !== null &&
    "status" in error &&
    error.status === 404
  );
}
