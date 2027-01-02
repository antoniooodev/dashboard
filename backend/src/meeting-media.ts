import { ServiceUnavailableException } from "@nestjs/common";
import type { Request, Response, NextFunction } from "express";
import type { IncomingMessage, Server } from "node:http";
import type { Duplex } from "node:stream";
import { AccessToken } from "livekit-server-sdk";
import { jwtVerify } from "jose";
import WebSocket, { WebSocketServer } from "ws";
import { uuid } from "./creation.js";
import { digest, pool } from "./database.js";
import { meetingGuestSession } from "./meeting-guest-cookie.js";
import { origin, session } from "./identity.js";
import {
  liveKitConfiguration,
  meetingRoomName,
  missingLiveKitResource,
} from "./livekit-service.js";

const { upstream, key, secret, rooms } = liveKitConfiguration() ?? {};
const secretBytes = new TextEncoder().encode(secret ?? "");
export const meetingsConfigured = Boolean(rooms);
export const meetingsWorkerEnabled =
  process.env.MEETINGS_DURABLE_WORKER === "1";
const root = "/api/v1/media";
/** Checks a participant or a guest by the room, not by the session. */
export const meetingSignalPath = root + "/rtc/validate";
const verifyInterval = 2_500;
/**
 * People whose access ends are asked to leave, and are removed after this time.
 * Cutting the connection at once looks like a fault, and the browser reconnects.
 */
const goodbye = 1_500;
/** `SignalResponse { leave { reason: PARTICIPANT_REMOVED } }` of the LiveKit protocol. */
const leave = Uint8Array.of(0x42, 0x02, 0x10, 0x04);
const pause = (time: number) =>
  new Promise((resolve) => setTimeout(resolve, time));
const active = new Map<string, () => Promise<void>>();

export async function provisionMeetingRoom(meeting: string) {
  try {
    if (!rooms) throw new Error("SFU unavailable");
    await rooms.createRoom({
      name: meetingRoomName(meeting),
      maxParticipants: 50,
      emptyTimeout: 300,
      departureTimeout: 15,
    });
  } catch {
    throw new ServiceUnavailableException("Meeting media unavailable");
  }
}

export async function meetingRoomGrant(
  meeting: string,
  media: string,
  name: string,
) {
  const grant = new AccessToken(key, secret, {
    identity: media,
    name,
    ttl: "90s",
  });
  grant.addGrant({
    roomJoin: true,
    room: meetingRoomName(meeting),
    canPublish: true,
    canSubscribe: true,
    canPublishData: false,
  });
  return { status: "admitted", token: await grant.toJwt(), url: origin + root };
}

type MediaAccess = {
  meeting: string;
  media: string;
  cookieDigest: string;
  guest: boolean;
  url: URL;
};

async function permitted({ meeting, media, cookieDigest, guest }: MediaAccess) {
  const query = {
    text: guest
      ? "SELECT meeting_guest_media_allowed($1,$2,$3) AS allowed"
      : "SELECT meeting_media_allowed($1,$2,$3) OR call_media_allowed($1,$2,$3) AS allowed",
    values: [meeting, media, cookieDigest],
    query_timeout: 2_000,
  };
  const { rows } = await pool.query<{ allowed: boolean }>(query);
  return rows[0]?.allowed === true;
}

async function authorize(
  req: IncomingMessage,
  path: string,
): Promise<MediaAccess | null> {
  if (!upstream || (req.headers.origin && req.headers.origin !== origin))
    return null;
  try {
    const input = new URL(req.url ?? "", origin);
    if (input.pathname !== root + path || input.search.length > 12_000)
      return null;
    const token = input.searchParams.get("access_token");
    const cookie = session(req as Request);
    const guestCookie = meetingGuestSession(req as Request);
    if (
      !token ||
      (!cookie && !guestCookie) ||
      input.searchParams.getAll("access_token").length !== 1
    )
      return null;
    const { payload } = await jwtVerify(token, secretBytes, {
      issuer: key,
      algorithms: ["HS256"],
      requiredClaims: ["exp", "sub"],
    });
    const video = payload.video as
      { room?: unknown; roomJoin?: unknown } | undefined;
    if (
      video?.roomJoin !== true ||
      typeof video.room !== "string" ||
      !video.room.startsWith("forma-") ||
      !uuid.test(video.room.slice(6)) ||
      typeof payload.sub !== "string" ||
      !uuid.test(payload.sub)
    )
      return null;
    if (input.searchParams.get("reconnect") !== "1")
      input.searchParams.delete("sid");
    const url = new URL(path + input.search, upstream);
    const access = {
      meeting: video.room.slice(6),
      media: payload.sub,
      cookieDigest: digest(cookie),
      guest: false,
      url,
    };
    if (cookie && (await permitted(access))) return access;
    if (!guestCookie) return null;
    const guestAccess = {
      ...access,
      cookieDigest: digest(guestCookie),
      guest: true,
    };
    return (await permitted(guestAccess)) ? guestAccess : null;
  } catch {
    return null;
  }
}

export async function validateMeetingSignal(
  req: Request,
  res: Response,
  next: NextFunction,
) {
  if (req.path !== meetingSignalPath) return next();
  res.setHeader("Cache-Control", "private, no-store");
  if (req.method !== "GET") return res.sendStatus(405);
  const access = await authorize(req, "/rtc/validate");
  if (!access) return res.sendStatus(403);
  try {
    const result = await fetch(access.url, {
      signal: AbortSignal.timeout(4_000),
      redirect: "error",
    });
    return res.sendStatus(result.ok ? 200 : 503);
  } catch {
    return res.sendStatus(503);
  }
}

export function attachMeetingSignal(server: Server) {
  if (!rooms) return;
  const gateway = new WebSocketServer({
    noServer: true,
    maxPayload: 2 * 1024 * 1024,
    perMessageDeflate: false,
  });
  server.on("upgrade", (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    socket.on("error", () => socket.destroy());
    if (!req.url?.startsWith(root + "/")) {
      socket.end(
        "HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n",
      );
      return;
    }
    void authorize(req, "/rtc")
      .then((access) => {
        if (!access || socket.destroyed) {
          socket.end(
            "HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n",
          );
          return;
        }
        access.url.protocol = access.url.protocol === "https:" ? "wss:" : "ws:";
        const peer = new WebSocket(access.url, {
          handshakeTimeout: 5_000,
          maxPayload: 2 * 1024 * 1024,
          perMessageDeflate: false,
        });
        peer.on("error", () => socket.destroy());
        socket.once("close", () => peer.terminate());
        peer.once("open", () => {
          if (socket.destroyed) return peer.terminate();
          gateway.handleUpgrade(req, socket, head, (client) => {
            let checking = false;
            let revoked = false;
            let lastSeen = performance.now();
            const forward = (
              to: WebSocket,
              data: WebSocket.RawData,
              binary: boolean,
            ) => {
              if (
                to.readyState !== WebSocket.OPEN ||
                to.bufferedAmount > 2 * 1024 * 1024
              )
                return to.terminate();
              to.send(data, { binary }, (failure) => {
                if (failure) to.terminate();
              });
            };
            const verify = async () => {
              if (checking || revoked) return;
              checking = true;
              try {
                if (await permitted(access)) return;
              } catch {
                // Without an answer nobody keeps their access.
              } finally {
                checking = false;
              }
              revoked = true;
              if (client.readyState === WebSocket.OPEN) client.send(leave);
              await Promise.race([
                evictMeetingParticipant(access.meeting, access.media),
                pause(goodbye * 2),
              ]);
              client.close(4003, "Meeting access revoked");
              peer.terminate();
            };
            const interval = setInterval(() => {
              if (performance.now() - lastSeen > 30_000)
                return client.terminate();
              client.ping();
              void verify();
            }, verifyInterval);
            active.set(access.media, verify);
            client.on("pong", () => {
              lastSeen = performance.now();
            });
            client.on("message", (data, binary) => forward(peer, data, binary));
            peer.on("message", (data, binary) => forward(client, data, binary));
            client.on("error", () => client.terminate());
            client.once("close", () => {
              clearInterval(interval);
              if (active.get(access.media) === verify)
                active.delete(access.media);
              peer.terminate();
            });
            peer.once("close", (code) =>
              client.close(
                code >= 1000 && code !== 1006 && code !== 1005 ? code : 1011,
              ),
            );
            if (!access.guest)
              void pool
                .query("SELECT mark_meeting_joined($1,$2,$3)", [
                  access.meeting,
                  access.media,
                  access.cookieDigest,
                ])
                .catch(() => client.terminate());
            void verify();
          });
        });
      })
      .catch(() => socket.destroy());
  });
}

export function refreshMeetingSignals() {
  for (const verify of active.values()) void verify();
}

async function retryRoomChange(operation: () => Promise<unknown>) {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      await operation();
      return true;
    } catch (error) {
      if (missingLiveKitResource(error)) return true;
      if (attempt < 2) await pause(1_000);
    }
  }
  return false;
}

export async function evictMeetingParticipant(meeting: string, media: string) {
  const service = rooms;
  await pause(goodbye);
  if (
    service &&
    !(await retryRoomChange(() =>
      service.removeParticipant(meetingRoomName(meeting), media),
    ))
  )
    console.warn("LiveKit participant eviction failed after retries.");
}

export async function closeMeetingRoom(meeting: string) {
  const service = rooms;
  await pause(goodbye);
  if (
    service &&
    !(await retryRoomChange(() => service.deleteRoom(meetingRoomName(meeting))))
  )
    console.warn("LiveKit room close requires reconciliation.");
}
