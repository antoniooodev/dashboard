import { useState } from "react";
import { Media, useMeetingMedia, type RoomGrant } from "../../meeting-media";
import { rich, t } from "../../text";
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
      <section className="stage-room" aria-label={t("Room")}>
        <header className="stage-head">
          <AreaObject name="meetings" />
          <div>
            <h1>{t("Meeting")}</h1>
            <p>
              {rich("You’re a guest, in the room for {elapsed}", {
                elapsed: <Elapsed since={since} />,
              })}
            </p>
          </div>
        </header>
        {phase === "disconnected" ? (
          <div className="stage-status" role="status">
            <p>{media.error || t("Audio and video aren’t connected.")}</p>
            <button
              type="button"
              className="button"
              disabled={busy}
              onClick={reconnect}
            >
              {t("Try again")}
            </button>
          </div>
        ) : (
          phase !== "connected" && (
            <p className="stage-status" role="status">
              {phase === "connecting"
                ? t("Connecting to the room…")
                : t("The connection dropped. Trying again…")}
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
            {t("Leave the room")}
          </button>
        </footer>
      </section>
    </main>
  );
}
