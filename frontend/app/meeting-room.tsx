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
import {
  Camera,
  FlipHorizontal,
  LogOut,
  Mic,
  MonitorUp,
  SlidersHorizontal,
  Sparkles,
} from "./icons";
import { PopoverButton } from "./menu";

export type RoomGrant = {
  status: "admitted";
  url: string;
  token: string;
  e2ee?: boolean;
};

type Tile = {
  id: string;
  label: string;
  track: Track | undefined;
  local: boolean;
  screen?: boolean;
};

function Media({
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

export function MeetingRoom({
  grant,
  roomKey,
  captureActive,
  leave,
}: {
  grant: RoomGrant;
  roomKey?: string;
  captureActive?: boolean;
  leave: () => void;
}) {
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
        const screenTrack = track(
          person.getTrackPublication(Track.Source.ScreenShare),
        );
        if (screenTrack)
          video.push({
            id: person.identity + "-screen",
            label: "Schermo di " + label,
            track: screenTrack,
            local: person === local,
            screen: true,
          });
        video.push({
          id: person.identity,
          label,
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

  return (
    <section className="card meeting-room" aria-label="Sala audio e video">
      {captureActive && (
        <p role="status" className="badge">
          Registrazione della riunione
        </p>
      )}

      {phase !== "connected" && (
        <p role="status">
          {phase === "connecting"
            ? "Connessione alla sala…"
            : phase === "reconnecting"
              ? "Riconnessione alla sala…"
              : "Connessione alla sala terminata."}
        </p>
      )}
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {phase !== "disconnected" && tiles.length > 0 && (
        <div className="meeting-video-grid">
          {tiles.map((tile) => (
            <figure
              className={
                tile.screen ? "meeting-video meeting-screen" : "meeting-video"
              }
              key={tile.id}
            >
              {tile.track ? (
                <Media
                  track={tile.track}
                  local={tile.local}
                  mirrored={mirrorPreview && tile.local && !tile.screen}
                />
              ) : (
                <span aria-hidden="true">
                  {Array.from(tile.label)[0]?.toUpperCase()}
                </span>
              )}
              <figcaption>{tile.label}</figcaption>
            </figure>
          ))}
        </div>
      )}
      {audioTracks.map((track) => (
        <Media key={track.mediaStreamTrack.id} track={track} audio />
      ))}
      {!audioReady && phase === "connected" && (
        <button
          className="secondary"
          type="button"
          onClick={() =>
            void roomRef.current
              ?.startAudio()
              .catch(() =>
                setError("Riproduzione audio del browser non disponibile."),
              )
          }
        >
          Attiva riproduzione audio
        </button>
      )}
      <div className="toolbar">
        {phase !== "disconnected" && (
          <>
            <button
              type="button"
              className="secondary"
              disabled={phase !== "connected" || changingMedia}
              aria-pressed={controls.microphone}
              onClick={() => void toggle("microphone")}
            >
              <Mic aria-hidden="true" />
              Microfono
            </button>
            <button
              type="button"
              className="secondary"
              disabled={phase !== "connected" || changingMedia}
              aria-pressed={controls.camera}
              onClick={() => void toggle("camera")}
            >
              <Camera aria-hidden="true" />
              Videocamera
            </button>
            {controls.camera && (
              <button
                type="button"
                className="secondary"
                disabled={phase !== "connected"}
                aria-pressed={mirrorPreview}
                onClick={() => setMirrorPreview((current) => !current)}
              >
                <FlipHorizontal aria-hidden="true" />
                Specchia anteprima
              </button>
            )}
            {controls.camera && blurSupported && (
              <button
                type="button"
                className="secondary"
                disabled={phase !== "connected" || changingMedia}
                aria-pressed={blur}
                onClick={() => void toggleBlur()}
              >
                <Sparkles aria-hidden="true" />
                Sfoca sfondo
              </button>
            )}
            <button
              type="button"
              className="secondary"
              disabled={phase !== "connected" || changingMedia}
              aria-pressed={controls.screen}
              onClick={() => void toggle("screen")}
            >
              <MonitorUp aria-hidden="true" />
              Condividi schermo
            </button>
          </>
        )}
        {phase === "connected" && devices.length > 0 && (
          <PopoverButton
            label="Dispositivi"
            className="secondary"
            placement="top-start"
            panelClassName="device-panel"
            content={() => (
              <div className="form-pair">
                {(["audioinput", "videoinput"] as const).map((kind) => {
                  const options = devices.filter(
                    (device) => device.kind === kind,
                  );
                  return (
                    options.length > 0 && (
                      <label key={kind}>
                        {kind === "audioinput"
                          ? "Ingresso audio"
                          : "Ingresso video"}
                        <select
                          defaultValue={
                            roomRef.current?.getActiveDevice(kind) ?? ""
                          }
                          onChange={(event) => {
                            setError("");
                            void roomRef.current
                              ?.switchActiveDevice(kind, event.target.value)
                              .catch(() =>
                                setError(
                                  "Impossibile selezionare questo dispositivo.",
                                ),
                              );
                          }}
                        >
                          <option value="" disabled>
                            Dispositivo predefinito
                          </option>
                          {options.map((device, index) => (
                            <option
                              value={device.deviceId}
                              key={device.deviceId}
                            >
                              {device.label || "Dispositivo " + (index + 1)}
                            </option>
                          ))}
                        </select>
                      </label>
                    )
                  );
                })}
              </div>
            )}
          >
            <SlidersHorizontal aria-hidden="true" />
            Dispositivi
          </PopoverButton>
        )}
        <button type="button" className="secondary" onClick={leave}>
          <LogOut aria-hidden="true" />
          {phase === "disconnected" ? "Torna ai dettagli" : "Esci dalla sala"}
        </button>
      </div>
    </section>
  );
}
