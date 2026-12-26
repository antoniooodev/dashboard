import { useState } from "react";
import { Media, useMeetingMedia, type RoomGrant } from "../../meeting-media";
import { AreaObject } from "../art";
import { Problem } from "../sheet";
import { Elapsed, MediaTools, Options, RoomTiles } from "./stage";

/** The room for a guest: audio, video and screen, and nothing of the workspace. */
export function GuestRoom({
  grant,
  start,
  busy,
  reconnect,
  leave,
}: {
  grant: RoomGrant;
  start: { microphone: boolean; camera: boolean };
  busy: boolean;
  /** Asks for a new connection to the same room. */
  reconnect: () => void;
  leave: () => void;
}) {
  const media = useMeetingMedia({ grant, start });
  const { phase } = media;
  const [since] = useState(() => Date.now());
  const [options, setOptions] = useState(false);
  return (
    <main className="stage stage-guest night">
      {media.audioTracks.map((track) => (
        <Media key={track.mediaStreamTrack.id} track={track} audio />
      ))}
      <section className="stage-room" aria-label="Sala">
        <header className="stage-head">
          <AreaObject name="meetings" />
          <div>
            <h1>Riunione</h1>
            <p>
              Partecipi come ospite, in sala da <Elapsed since={since} />
            </p>
          </div>
        </header>
        {phase === "disconnected" ? (
          <div className="stage-status" role="status">
            <p>{media.error || "Audio e video non sono collegati."}</p>
            <button
              type="button"
              className="button"
              disabled={busy}
              onClick={reconnect}
            >
              Riprova
            </button>
          </div>
        ) : (
          phase !== "connected" && (
            <p className="stage-status" role="status">
              {phase === "connecting"
                ? "Collego la sala…"
                : "La connessione è caduta. Riprovo…"}
            </p>
          )
        )}
        <Problem>{phase === "disconnected" ? "" : media.error}</Problem>
        <RoomTiles media={media} />
        {options && <Options media={media} />}
        <footer className="stage-tools">
          <MediaTools
            media={media}
            options={options}
            toggleOptions={() => setOptions(!options)}
          />
          <button type="button" className="tool leave" onClick={leave}>
            Esci dalla sala
          </button>
        </footer>
      </section>
    </main>
  );
}
