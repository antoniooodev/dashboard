"use client";

import {
  Camera,
  FlipHorizontal,
  LogOut,
  Mic,
  MonitorUp,
  SlidersHorizontal,
  Sparkles,
} from "./icons";
import { Media, useMeetingMedia, type RoomGrant } from "./meeting-media";
import { PopoverButton } from "./menu";

export type { RoomGrant };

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
  const {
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
    startAudio,
    activeDevice,
    selectDevice,
  } = useMeetingMedia({ grant, roomKey });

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
        <button className="secondary" type="button" onClick={startAudio}>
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
                          defaultValue={activeDevice(kind)}
                          onChange={(event) =>
                            selectDevice(kind, event.target.value)
                          }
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
