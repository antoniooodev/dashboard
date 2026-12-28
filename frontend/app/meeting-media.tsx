"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  ExternalE2EEKeyProvider,
  isE2EESupported,
  Room,
  RoomEvent,
  Track,
  type LocalVideoTrack,
  type Participant,
  type TrackPublication,
} from "livekit-client";
import { t } from "./text";

export type RoomGrant = {
  status: "admitted";
  url: string;
  token: string;
  e2ee?: boolean;
};

export type Tile = {
  id: string;
  label: string;
  name: string;
  track: Track | undefined;
  local: boolean;
  screen?: boolean;
  /** Set on people, not on shared screens. */
  silent?: boolean;
  speaking?: boolean;
};

export function Media({
  track,
  audio,
  local,
  mirrored,
}: {
  track: Track;
  audio?: boolean;
  local?: boolean;
  mirrored?: boolean;
}) {
  const element = useRef<HTMLMediaElement>(null);
  useEffect(() => {
    const current = element.current;
    if (!current) return;
    track.attach(current);
    return () => {
      track.detach(current);
    };
  }, [track]);
  return audio ? (
    <audio
      ref={(node) => {
        element.current = node;
      }}
      autoPlay
    />
  ) : (
    <video
      ref={(node) => {
        element.current = node;
      }}
      autoPlay
      playsInline
      muted={local}
      className={mirrored ? "meeting-preview-mirrored" : undefined}
      aria-hidden="true"
    />
  );
}

const nothing = { microphone: false, camera: false };

/** Connects to a meeting room while the calling component is mounted. */
export function useMeetingMedia({
  grant,
  roomKey,
  start = nothing,
}: {
  grant: RoomGrant;
  roomKey?: string;
  /** Devices to turn on as soon as the room connects. */
  start?: { microphone: boolean; camera: boolean };
}) {
  const initial = useRef(start);
  const roomRef = useRef<Room | null>(null);
  const [phase, setPhase] = useState<
    "connecting" | "connected" | "reconnecting" | "disconnected"
  >("connecting");
  const [tiles, setTiles] = useState<Tile[]>([]);
  const [audioTracks, setAudioTracks] = useState<Track[]>([]);
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [audioReady, setAudioReady] = useState(true);
  const [error, setError] = useState("");
  const [controls, setControls] = useState({
    microphone: false,
    camera: false,
    screen: false,
  });
  const [mirrorPreview, setMirrorPreview] = useState(false);
  const [changingMedia, setChangingMedia] = useState(false);
  const refreshDevices = useCallback(async () => {
    const room = roomRef.current;
    try {
      const result = await navigator.mediaDevices.enumerateDevices();
      if (roomRef.current === room)
        setDevices(
          result.filter(
            ({ kind, deviceId }) => kind !== "audiooutput" && deviceId,
          ),
        );
    } catch {
      if (roomRef.current === room) setDevices([]);
    }
  }, []);

  useEffect(() => {
    if (grant.e2ee && (!roomKey || !isE2EESupported())) {
      setError(t("End-to-end encryption isn’t available in this browser."));
      setPhase("disconnected");
      return;
    }
    const keyProvider = grant.e2ee ? new ExternalE2EEKeyProvider() : null;
    const worker = keyProvider
      ? new Worker(new URL("livekit-client/e2ee-worker", import.meta.url))
      : null;
    const room = new Room({
      adaptiveStream: true,
      dynacast: true,
      // The service forwards the address of two connections, so the library
      // must not try the one of a single connection first.
      singlePeerConnection: false,
      ...(keyProvider && worker && { encryption: { keyProvider, worker } }),
    });
    roomRef.current = room;
    let disposed = false;
    const update = () => {
      if (disposed) return;
      const local = room.localParticipant;
      const remote = [...room.remoteParticipants.values()];
      const participants: Participant[] = [local, ...remote];
      const video: Tile[] = [];
      const audio: Track[] = [];
      const track = (publication: TrackPublication | undefined) =>
        publication?.isMuted || (grant.e2ee && !publication?.isEncrypted)
          ? undefined
          : publication?.track;
      for (const person of participants) {
        const label =
          person === local
            ? t("{name} (you)", { name: person.name ?? t("You") })
            : (person.name ?? t("Participant"));
        const name =
          person.name ?? (person === local ? t("You") : t("Participant"));
        const screenTrack = track(
          person.getTrackPublication(Track.Source.ScreenShare),
        );
        if (screenTrack)
          video.push({
            id: person.identity + "-screen",
            label: t("Screen of {label}", { label }),
            name,
            track: screenTrack,
            local: person === local,
            screen: true,
          });
        video.push({
          id: person.identity,
          label,
          name,
          silent: !person.isMicrophoneEnabled,
          speaking: person.isSpeaking,
          track: track(person.getTrackPublication(Track.Source.Camera)),
          local: person === local,
        });
        if (person === local) continue;
        for (const source of [
          Track.Source.Microphone,
          Track.Source.ScreenShareAudio,
        ]) {
          const sound = track(person.getTrackPublication(source));
          if (sound) audio.push(sound);
        }
      }
      setTiles(
        video.sort(
          (a, b) => Number(Boolean(b.screen)) - Number(Boolean(a.screen)),
        ),
      );
      setAudioTracks(audio);
      setControls({
        microphone: local.isMicrophoneEnabled,
        camera: local.isCameraEnabled,
        screen: local.isScreenShareEnabled,
      });
      setAudioReady(room.canPlaybackAudio);
    };
    const events = [
      RoomEvent.ParticipantConnected,
      RoomEvent.ParticipantDisconnected,
      RoomEvent.TrackPublished,
      RoomEvent.TrackUnpublished,
      RoomEvent.TrackSubscribed,
      RoomEvent.TrackUnsubscribed,
      RoomEvent.TrackMuted,
      RoomEvent.TrackUnmuted,
      RoomEvent.LocalTrackPublished,
      RoomEvent.LocalTrackUnpublished,
      RoomEvent.AudioPlaybackStatusChanged,
      RoomEvent.ParticipantEncryptionStatusChanged,
      RoomEvent.ActiveSpeakersChanged,
    ] as const;
    for (const event of events) room.on(event, update);
    room.on(RoomEvent.Reconnecting, () => {
      if (!disposed) setPhase("reconnecting");
    });
    room.on(RoomEvent.Reconnected, () => {
      if (!disposed) setPhase("connected");
      update();
    });
    room.on(RoomEvent.Disconnected, () => {
      if (!disposed) setPhase("disconnected");
    });
    navigator.mediaDevices?.addEventListener("devicechange", refreshDevices);
    room.on(RoomEvent.EncryptionError, () => {
      if (!disposed)
        setError(t("Check that the participants use the same key."));
    });
    async function connect() {
      if (keyProvider && roomKey) {
        await keyProvider.setKey(roomKey);
        if (disposed) return;
        await room.setE2EEEnabled(true);
      }
      if (!disposed) await room.connect(grant.url, grant.token);
    }
    const open = () =>
      connect()
        .then(() => {
          if (disposed) return void room.disconnect();
          setPhase("connected");
          update();
          void refreshDevices();
          const { microphone, camera } = initial.current;
          const local = room.localParticipant;
          void Promise.all([
            microphone && local.setMicrophoneEnabled(true),
            camera && local.setCameraEnabled(true),
          ]).then(refreshDevices, () => {
            if (!disposed)
              setError(t("Check the device permissions in the browser."));
          });
        })
        .catch(() => {
          if (!disposed) {
            setError(t("Audio and video connection failed."));
            setPhase("disconnected");
          }
        });
    // Effects run twice in development. Waiting for a moment keeps the first
    // run from opening a connection that it drops at once.
    const opening = setTimeout(() => void open());
    return () => {
      disposed = true;
      clearTimeout(opening);
      roomRef.current = null;
      navigator.mediaDevices?.removeEventListener(
        "devicechange",
        refreshDevices,
      );
      void room.disconnect().finally(() => worker?.terminate());
    };
  }, [grant, refreshDevices, roomKey]);

  const [blur, setBlur] = useState(false);
  const [blurSupported, setBlurSupported] = useState(false);
  useEffect(() => {
    let active = true;
    void import("@livekit/track-processors").then(
      ({ supportsBackgroundProcessors }) =>
        active && setBlurSupported(supportsBackgroundProcessors()),
      () => active && setBlurSupported(false),
    );
    return () => {
      active = false;
    };
  }, []);
  /**
   * Blurs the background of the local camera. Segmentation runs in the
   * browser with assets served by this app (/mediapipe); no frame leaves the
   * device except the processed video that the room already receives.
   */
  async function toggleBlur() {
    const room = roomRef.current;
    const camera = room?.localParticipant.getTrackPublication(
      Track.Source.Camera,
    )?.track as LocalVideoTrack | undefined;
    if (!camera || changingMedia) return;
    setChangingMedia(true);
    setError("");
    try {
      if (blur) await camera.stopProcessor();
      else {
        const { BackgroundProcessor } =
          await import("@livekit/track-processors");
        await camera.setProcessor(
          BackgroundProcessor({
            mode: "background-blur",
            blurRadius: 12,
            assetPaths: {
              tasksVisionFileSet: "/mediapipe",
              modelAssetPath: "/mediapipe/selfie_segmenter.tflite",
            },
          }),
        );
      }
      setBlur(!blur);
    } catch {
      setError(t("The blurred background isn’t available on this device."));
    } finally {
      setChangingMedia(false);
    }
  }
  async function toggle(kind: keyof typeof controls) {
    const room = roomRef.current;
    if (!room || changingMedia) return;
    setChangingMedia(true);
    setError("");
    try {
      if (kind === "microphone")
        await room.localParticipant.setMicrophoneEnabled(!controls.microphone);
      if (kind === "camera") {
        // Turning the camera off also clears the blur, so state and video
        // never disagree when the camera comes back.
        if (controls.camera && blur) {
          const camera = room.localParticipant.getTrackPublication(
            Track.Source.Camera,
          )?.track as LocalVideoTrack | undefined;
          await camera?.stopProcessor();
          setBlur(false);
        }
        await room.localParticipant.setCameraEnabled(!controls.camera);
      }
      if (kind === "screen")
        await room.localParticipant.setScreenShareEnabled(!controls.screen);
      if (kind !== "screen" && roomRef.current === room) void refreshDevices();
    } catch {
      setError(
        kind === "screen"
          ? t("Screen sharing isn’t available or was cancelled.")
          : t("Check the device permissions in the browser."),
      );
    } finally {
      setChangingMedia(false);
    }
  }

  return {
    phase,
    tiles,
    audioTracks,
    devices,
    audioReady,
    error,
    controls,
    changingMedia,
    mirrorPreview,
    setMirrorPreview,
    blur,
    blurSupported,
    toggle,
    toggleBlur,
    startAudio: () =>
      void roomRef.current
        ?.startAudio()
        .catch(() => setError(t("Browser audio playback isn’t available."))),
    activeDevice: (kind: MediaDeviceKind) =>
      roomRef.current?.getActiveDevice(kind) ?? "",
    selectDevice: (kind: MediaDeviceKind, id: string) => {
      setError("");
      void roomRef.current
        ?.switchActiveDevice(kind, id)
        .catch(() => setError(t("This device can’t be selected.")));
    },
  };
}
