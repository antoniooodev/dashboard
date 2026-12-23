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
      setError(
        "La crittografia end-to-end non è disponibile in questo browser.",
      );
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
            ? (person.name ?? "Tu") + " (tu)"
            : (person.name ?? "Partecipante");
        const name = person.name ?? (person === local ? "Tu" : "Partecipante");
        const screenTrack = track(
          person.getTrackPublication(Track.Source.ScreenShare),
        );
        if (screenTrack)
          video.push({
            id: person.identity + "-screen",
            label: "Schermo di " + label,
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
        setError("Verifica che i partecipanti usino la stessa chiave.");
    });
    async function connect() {
      if (keyProvider && roomKey) {
        await keyProvider.setKey(roomKey);
        if (disposed) return;
        await room.setE2EEEnabled(true);
      }
      if (!disposed) await room.connect(grant.url, grant.token);
    }
    void connect()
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
            setError("Verifica i permessi del dispositivo nel browser.");
        });
      })
      .catch(() => {
        if (!disposed) {
          setError("Connessione audio e video non riuscita.");
          setPhase("disconnected");
        }
      });
    return () => {
      disposed = true;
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
      setError("Lo sfondo sfocato non è disponibile su questo dispositivo.");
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
          ? "La condivisione dello schermo non è disponibile o è stata annullata."
          : "Verifica i permessi del dispositivo nel browser.",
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
        .catch(() =>
          setError("Riproduzione audio del browser non disponibile."),
        ),
    activeDevice: (kind: MediaDeviceKind) =>
      roomRef.current?.getActiveDevice(kind) ?? "",
    selectDevice: (kind: MediaDeviceKind, id: string) => {
      setError("");
      void roomRef.current
        ?.switchActiveDevice(kind, id)
        .catch(() => setError("Impossibile selezionare questo dispositivo."));
    },
  };
}
