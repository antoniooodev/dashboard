"use client";

import { useEffect, useRef, useState } from "react";
import { Media, useMeetingMedia } from "../../meeting-media";
import { t } from "../../text";
import { IconButton } from "../form-parts";
import { Icon } from "../icons";
import { Face } from "../person";
import { Problem } from "../sheet";
import {
  DeviceButton,
  Elapsed,
  MediaTools,
  Options,
  RoomTiles,
} from "../room/stage";
import { usePulse } from "../room/meeting";
import { useResource } from "../workspace";
import {
  callOutcome,
  type ActiveCall,
  type CallItem,
  type CallList,
  type CallPerson,
} from "./calls";
import { useRingtone } from "./ringtone";
import { useChatSignals } from "./signals";

type Size = "small" | "window" | "full";
const personStates: Partial<Record<CallPerson["state"], () => string>> = {
  ringing: () => t("ringing"),
  declined: () => t("declined"),
  missed: () => t("didn’t answer"),
  left: () => t("left"),
};

/** The window can be dragged by its head, and stays inside the page. */
function useDrag() {
  const box = useRef<HTMLElement>(null);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  // A page that changes size could leave it outside, so it goes back.
  useEffect(() => {
    const back = () => setOffset({ x: 0, y: 0 });
    addEventListener("resize", back);
    return () => removeEventListener("resize", back);
  }, []);
  function onPointerDown(event: React.PointerEvent<HTMLElement>) {
    const node = box.current;
    if (!node || event.button || (event.target as Element).closest("button"))
      return;
    // Dragging the window must not select the text below it.
    event.preventDefault();
    const from = { x: event.clientX, y: event.clientY };
    const { left, top, right, bottom } = node.getBoundingClientRect();
    const within = (value: number, low: number, high: number) =>
      Math.min(Math.max(value, low), high);
    const move = ({ clientX, clientY }: PointerEvent) =>
      setOffset({
        x:
          offset.x + within(clientX - from.x, 8 - left, innerWidth - 8 - right),
        y:
          offset.y +
          within(clientY - from.y, 8 - top, innerHeight - 8 - bottom),
      });
    const end = () => {
      removeEventListener("pointermove", move);
      removeEventListener("pointerup", end);
      removeEventListener("pointercancel", end);
    };
    addEventListener("pointermove", move);
    addEventListener("pointerup", end);
    addEventListener("pointercancel", end);
  }
  return { box, offset, onPointerDown };
}

/** The call that goes on: a window over the screen, a small bar or the page. */
export function CallWindow({
  call,
  hangUp,
  reconnect,
}: {
  call: ActiveCall;
  hangUp: (reason?: string) => void;
  reconnect: () => Promise<void>;
}) {
  const { workspace, grant, title, own } = call;
  const media = useMeetingMedia({
    grant,
    start: { microphone: true, camera: call.video },
  });
  const { revision } = useChatSignals(workspace);
  const pulse = usePulse(5000);
  const list = useResource<CallList>(
    `workspaces/${workspace}/calls`,
    revision + pulse,
  ).data;
  const [item, setItem] = useState<CallItem | null>(null);
  const now = list?.items.find(({ id }) => id === grant.id);
  if (now && now !== item) setItem(now);

  // The answer that ends it comes from the service: the others hung up, nobody
  // answered, or the reader answered from another device.
  const [seen, setSeen] = useState(false);
  if (now && !seen) setSeen(true);
  const gone = seen && list !== undefined && !now;
  const past = useResource<CallList>(
    gone ? `workspaces/${workspace}/calls?thread=${call.thread}` : null,
    0,
  );
  const last = past.data?.items.find(({ id }) => id === grant.id);
  const over = gone
    ? last && !last.answered_at
      ? callOutcome(last) + "."
      : last || past.error !== undefined
        ? t("The call is over.")
        : ""
    : now && now.state !== "joined"
      ? t("The call goes on elsewhere.")
      : "";
  const finish = useRef(hangUp);
  useEffect(() => {
    finish.current = hangUp;
  });
  useEffect(() => {
    if (over) finish.current(over);
  }, [over]);

  const [size, setSize] = useState<Size>("window");
  const [options, setOptions] = useState(false);
  const { box, offset, onPointerDown } = useDrag();
  const head = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (size === "full") head.current?.focus();
  }, [size]);

  const others = media.tiles.filter(({ local, screen }) => !local && !screen);
  const [since, setSince] = useState<number | null>(null);
  if (others.length && since === null) setSince(Date.now());
  const calling = own && since === null;
  useRingtone(calling, true);

  const known = item?.people ?? [];
  const absent = known.filter(
    ({ media: connected, state, id }) =>
      !connected &&
      state !== "joined" &&
      !(item?.own && id === item.caller.id) &&
      personStates[state],
  );
  const status =
    media.phase === "disconnected"
      ? media.error || t("Audio and video aren’t connected.")
      : media.phase === "reconnecting"
        ? t("The connection dropped. Trying again…")
        : media.phase === "connecting"
          ? t("Connecting…")
          : calling
            ? t("Calling…")
            : null;
  const sound = media.audioTracks.map((track) => (
    <Media key={track.mediaStreamTrack.id} track={track} audio />
  ));
  const hang = (
    <button
      type="button"
      className="tool hang-up"
      aria-label={t("Hang up")}
      title={t("Hang up")}
      onClick={() => hangUp()}
    >
      <Icon name="phone" size={22} />
    </button>
  );
  const time = status ?? (since === null ? "" : <Elapsed since={since} />);

  return (
    <>
      {sound}
      <section
        ref={box}
        className="phone night"
        data-size={size}
        aria-label={t("Call with {title}", { title })}
        style={
          size === "full"
            ? undefined
            : { translate: `${offset.x}px ${offset.y}px` }
        }
      >
        <header onPointerDown={size === "full" ? undefined : onPointerDown}>
          <div>
            <h2 ref={head} tabIndex={-1}>
              {title}
            </h2>
            <p role="status">{time}</p>
          </div>
          {size === "small" ? (
            <>
              <DeviceButton kind="microphone" media={media} bare />
              {hang}
              <IconButton
                icon="expand"
                label={t("Open the call")}
                onClick={() => setSize("window")}
              />
            </>
          ) : (
            <>
              <IconButton
                icon="minus"
                label={t("Minimize")}
                onClick={() => setSize("small")}
              />
              <IconButton
                icon="expand"
                label={
                  size === "full" ? t("Back to the window") : t("Fill the page")
                }
                onClick={() => setSize(size === "full" ? "window" : "full")}
              />
            </>
          )}
        </header>
        {size !== "small" && (
          <>
            <div
              className="phone-stage"
              data-pair={
                (others.length === 1 && media.tiles.length === 2) || undefined
              }
            >
              {others.length ? (
                <RoomTiles
                  media={media}
                  people={known.map((person) => ({ ...person, host: false }))}
                  workspace={workspace}
                />
              ) : (
                <Waiting
                  people={known.filter(
                    ({ id }) => id !== item?.caller.id || !own,
                  )}
                  title={title}
                  calling={calling}
                  workspace={workspace}
                >
                  {media.tiles.some(({ track }) => track) && (
                    <RoomTiles media={media} workspace={workspace} />
                  )}
                </Waiting>
              )}
            </div>
            {others.length > 0 && absent.length > 0 && (
              <p className="phone-absent">
                {absent
                  .map(
                    ({ name, state }) => `${name}, ${personStates[state]!()}`,
                  )
                  .join(" · ")}
              </p>
            )}
            {media.phase === "disconnected" ? (
              <button
                type="button"
                className="button primary"
                onClick={() => void reconnect()}
              >
                {t("Try again")}
              </button>
            ) : (
              <Problem>{media.error}</Problem>
            )}
            {options && <Options media={media} />}
            <footer>
              <MediaTools
                media={media}
                options={options}
                toggleOptions={() => setOptions(!options)}
                bare={size === "window"}
              />
              {hang}
            </footer>
          </>
        )}
      </section>
    </>
  );
}

/** The people who still have to answer, with rings around them. */
function Waiting({
  people,
  title,
  calling,
  workspace,
  children,
}: {
  people: CallPerson[];
  title: string;
  calling: boolean;
  workspace: string;
  children: React.ReactNode;
}) {
  return (
    <div className="phone-waiting" data-calling={calling || undefined}>
      <div className="phone-faces" aria-hidden="true">
        {(people.length ? people : [{ id: "", name: title }])
          .slice(0, 4)
          .map((person) => (
            <Face key={person.id} person={person} workspace={workspace} />
          ))}
      </div>
      <div className="phone-self">{children}</div>
    </div>
  );
}
