"use client";

import { useEffect, useRef, useState } from "react";
import { Media, useMeetingMedia, type Tile } from "../../meeting-media";
import { localEventDay, request } from "../../model";
import { msg, rich, t } from "../../text";
import { AreaObject, ProjectSolid } from "../art";
import { IconButton } from "../form-parts";
import { Icon } from "../icons";
import { Face } from "../person";
import { Problem } from "../sheet";
import { useWide } from "../shelf";
import { timeLabel } from "../week";
import { useAction, useResource } from "../workspace";
import type { Call } from "./call";
import {
  mediaErrors,
  meetingPhase,
  usePulse,
  type Meeting,
  type RoomPerson,
} from "./meeting";
import { MinutesPanel } from "./minutes";
import {
  GuestList,
  PeopleList,
  Recording,
  useCapture,
  useModeration,
  type Guests,
} from "./people";
import { RoomChat, type RoomMessages } from "./room-chat";

interface StageProps {
  call: Call;
  /** The room waits in a strip beside another screen. */
  small: boolean;
  /** Shrinks the room and continues elsewhere, optionally on one sheet. */
  work: (sheet?: string) => void;
  restore: () => void;
  close: (notice: string) => void;
  /** Asks for a new connection to the same room. */
  reconnect: () => Promise<unknown>;
}

export function Stage(props: StageProps) {
  const [key, setKey] = useState("");
  if (props.call.grant.e2ee && !key)
    return (
      <KeyStep
        host={props.call.meeting.host}
        connect={setKey}
        cancel={() => props.close("")}
      />
    );
  return <Room {...props} roomKey={key || undefined} />;
}

const keyShape = /^[A-Za-z0-9_-]{43}$/;

function KeyStep({
  host,
  connect,
  cancel,
}: {
  host: boolean;
  connect: (key: string) => void;
  cancel: () => void;
}) {
  const [key, setKey] = useState("");
  const [generated, setGenerated] = useState(false);
  const valid = keyShape.test(key.trim());
  return (
    <section className="stage stage-key night" aria-label={t("Meeting key")}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (valid) connect(key.trim());
        }}
      >
        <AreaObject name="meetings" />
        <h1>{t("A key is needed")}</h1>
        <p>
          {t(
            "Audio and video are encrypted between the participants. The organizer shares the key outside Forma, on a private channel.",
          )}
        </p>
        <label className="field">
          {t("Meeting key")}
          <input
            autoFocus
            className="input"
            type={generated ? "text" : "password"}
            value={key}
            required
            spellCheck={false}
            autoComplete="off"
            onChange={(event) => setKey(event.target.value)}
          />
        </label>
        <div className="actions">
          <button className="button primary" disabled={!valid}>
            {t("Enter")}
          </button>
          {host && (
            <button
              type="button"
              className="button"
              onClick={() => {
                const bytes = crypto.getRandomValues(new Uint8Array(32));
                setKey(
                  btoa(String.fromCharCode(...bytes))
                    .replaceAll("+", "-")
                    .replaceAll("/", "_")
                    .replace(/=+$/, ""),
                );
                setGenerated(true);
              }}
            >
              {t("Generate a key")}
            </button>
          )}
          <button type="button" className="button" onClick={cancel}>
            {t("Leave")}
          </button>
        </div>
      </form>
    </section>
  );
}

const panels = {
  minutes: msg("Minutes"),
  chat: msg("Chat"),
  people: msg("People"),
} as const;
type Panel = keyof typeof panels;

function Room({
  call,
  small,
  work,
  restore,
  close,
  reconnect,
  roomKey,
}: StageProps & { roomKey?: string }) {
  const { workspace, project, zone, tasks, grant, start } = call;
  const path = `workspaces/${workspace}/meetings/${call.meeting.id}`;
  const media = useMeetingMedia({ grant, roomKey, start });
  const { phase, tiles } = media;
  const pulse = usePulse(2500);
  const latest = useResource<Meeting>(path, pulse);
  const meeting = latest.data ?? call.meeting;
  const { host, e2ee } = meeting;
  const guests = useResource<Guests>(
    host && !e2ee ? path + "/guests" : null,
    pulse,
  );
  const chat = useResource<RoomMessages>(
    e2ee ? null : path + "/messages",
    pulse,
  );
  // Titles and photos change rarely: read them again when someone comes or goes.
  const people = useResource<{ items: RoomPerson[] }>(
    path + "/people",
    tiles.length + (meeting.participants?.length ?? 0),
  ).data?.items;
  const capture = useCapture(e2ee ? null : path, pulse);
  const refresh = () => {
    latest.retry();
    guests.retry();
  };
  const moderation = useModeration(path, meeting, refresh);
  const ending = useAction(refresh);

  const [since] = useState(() => Date.now());
  const wide = useWide();
  const [asked, setAsked] = useState<boolean | null>(null);
  const showPanel = asked ?? wide;
  const [panel, setPanel] = useState<Panel>("minutes");
  const [menu, setMenu] = useState<"options" | "leave" | null>(null);
  const [seen, setSeen] = useState(0);
  const messages = chat.data?.items.length ?? 0;
  const reading = showPanel && panel === "chat" && !small;
  useEffect(() => {
    if (reading) setSeen(messages);
  }, [reading, messages]);
  const unread = Math.max(0, messages - seen);

  // The host can end the meeting or remove this person at any time.
  const finish = useRef(close);
  useEffect(() => {
    finish.current = close;
  });
  const gone =
    latest.error === 403 || latest.error === 404
      ? t("The meeting is no longer available.")
      : meeting.access === "removed" && !host
        ? t("The organizer removed you from the room.")
        : meetingPhase(meeting) !== "live"
          ? t("The meeting is over.")
          : "";
  useEffect(() => {
    if (gone) finish.current(gone);
  }, [gone]);

  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (!small) heading.current?.focus();
  }, [small]);

  const waiting = [
    ...(meeting.participants ?? [])
      .filter(({ access }) => access === "waiting")
      .map(({ id, name }) => ({
        id,
        name,
        detail: "",
        admit: () => moderation.person(id, "admit"),
        refuse: () => moderation.person(id, "remove"),
      })),
    ...(guests.data?.items ?? [])
      .filter(({ access }) => access === "waiting")
      .map(({ id, label }) => ({
        id,
        name: label,
        detail: ", " + t("guest") + ",",
        admit: () => moderation.guest(id, "admit"),
        refuse: () => moderation.guest(id, "revoke"),
      })),
  ];
  // Audio sits beside both views, so shrinking the room never interrupts it.
  const sound = media.audioTracks.map((track) => (
    <Media key={track.mediaStreamTrack.id} track={track} audio />
  ));

  if (small)
    return (
      <>
        {sound}
        <aside className="strip night" aria-label={t("Meeting in progress")}>
          <button
            type="button"
            className="strip-room"
            aria-label={t("Back to the room")}
            onClick={restore}
          >
            {project ? (
              <ProjectSolid project={project} />
            ) : (
              <AreaObject name="meetings" />
            )}
          </button>
          <Elapsed since={since} />
          <DeviceButton kind="microphone" media={media} bare />
          {waiting.length > 0 && (
            <button
              type="button"
              className="strip-waiting"
              aria-label={
                waiting.length === 1
                  ? t("{name} is waiting outside", { name: waiting[0].name })
                  : t("{count} people are waiting outside", {
                      count: waiting.length,
                    })
              }
              onClick={restore}
            >
              {waiting.length}
            </button>
          )}
          <button
            type="button"
            className="strip-title"
            aria-hidden="true"
            tabIndex={-1}
            onClick={restore}
          >
            <span>{meeting.title}</span>
          </button>
        </aside>
      </>
    );

  const faces = tiles.filter((tile) => !tile.screen);
  return (
    <>
      {sound}
      <div className="stage night" data-panel={showPanel || undefined}>
        <section className="stage-room" aria-label={t("Room")}>
          <header className="stage-head">
            {project ? (
              <ProjectSolid project={project} />
            ) : (
              <AreaObject name="meetings" />
            )}
            <div>
              <h1 ref={heading} tabIndex={-1}>
                {meeting.title}
              </h1>
              <p>
                {rich("In the room for {elapsed}, ends at {time}", {
                  elapsed: <Elapsed since={since} />,
                  time: timeLabel(meeting.ends_at, zone),
                })}
                {e2ee && ", " + t("encrypted between the participants")}
              </p>
            </div>
            {capture.active && (
              <p className="recording" role="status">
                {t("Recording in progress")}
              </p>
            )}
            <button type="button" className="button" onClick={() => work()}>
              <span>
                {t("Minimize")}
                <span className="phone-hidden"> {t("and keep working")}</span>
              </span>
            </button>
          </header>
          {waiting.length > 0 && (
            <div role="status">
              {" "}
              <ul className="stage-waiting">
                {waiting.map((person) => (
                  <li key={person.id}>
                    <p>
                      <strong>{person.name}</strong>
                      {t("{detail} is waiting outside.", {
                        detail: person.detail,
                      })}
                    </p>
                    <button
                      type="button"
                      className="button primary"
                      disabled={moderation.busy}
                      aria-label={t("Let {name} in", { name: person.name })}
                      onClick={() => void person.admit()}
                    >
                      {t("Let in")}
                    </button>
                    <button
                      type="button"
                      className="button"
                      disabled={moderation.busy}
                      aria-label={t("Refuse {name}", { name: person.name })}
                      onClick={() => void person.refuse()}
                    >
                      {t("Refuse")}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {phase === "disconnected" ? (
            <div className="stage-status" role="status">
              <p>{media.error || t("Audio and video aren’t connected.")}</p>
              <button
                type="button"
                className="button"
                disabled={ending.busy}
                onClick={() => void ending.run(reconnect, mediaErrors)}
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
          <Problem>
            {(phase !== "disconnected" && media.error) ||
              moderation.problem ||
              ending.problem}
          </Problem>
          <RoomTiles media={media} {...{ people, workspace }} />
          {menu === "options" && <Options media={media} />}
          {menu === "leave" && (
            <div className="stage-menu" role="group" aria-label={t("Exit")}>
              <button
                type="button"
                className="button"
                onClick={() => close("")}
              >
                {t("Leave on your own")}
              </button>
              <button
                type="button"
                className="button"
                disabled={ending.busy}
                onClick={() =>
                  void ending.run(
                    () =>
                      request(path + "/actions", {
                        method: "POST",
                        body: JSON.stringify({
                          action: "end",
                          revision: meeting.revision,
                        }),
                      }),
                    mediaErrors,
                  )
                }
              >
                {t("End for everyone")}
              </button>
            </div>
          )}
          <footer className="stage-tools">
            <MediaTools
              media={media}
              options={menu === "options"}
              toggleOptions={() =>
                setMenu(menu === "options" ? null : "options")
              }
            />
            <button
              type="button"
              className="tool"
              aria-pressed={showPanel}
              onClick={() => setAsked(!showPanel)}
            >
              <span className="phone-hidden">{t("Minutes and chat")}</span>
              <span className="phone-only">
                <Icon name="comment" />
              </span>
              {unread > 0 && !reading && (
                <span className="unread">
                  {unread}
                  <span className="visually-hidden"> {t("new messages")}</span>
                </span>
              )}
            </button>
            <button
              type="button"
              className="tool leave"
              aria-expanded={host ? menu === "leave" : undefined}
              onClick={() =>
                host ? setMenu(menu === "leave" ? null : "leave") : close("")
              }
            >
              {t("Leave")}
            </button>
          </footer>
        </section>
        {showPanel && (
          <aside
            className="stage-panel"
            aria-label={t("Minutes, chat and people")}
          >
            <div className="stage-tabs">
              <div
                className="choices track"
                role="group"
                aria-label={t("Panel")}
              >
                {(Object.keys(panels) as Panel[])
                  .filter((name) => name !== "chat" || !e2ee)
                  .map((name) => (
                    <button
                      key={name}
                      type="button"
                      aria-pressed={panel === name}
                      onClick={() => setPanel(name)}
                    >
                      {t(panels[name])}
                      {name === "chat" &&
                        unread > 0 &&
                        !reading &&
                        ` (${unread})`}
                    </button>
                  ))}
              </div>
              <span className="phone-only">
                <IconButton
                  icon="close"
                  label={t("Back to the video")}
                  onClick={() => setAsked(false)}
                />
              </span>
            </div>
            {panel === "minutes" && (
              <MinutesPanel
                workspace={workspace}
                meeting={meeting.id}
                agenda={meeting.agenda}
                project={meeting.project_id}
                tasks={tasks}
                today={localEventDay(new Date().toISOString(), zone)}
                revision={pulse}
                open={work}
              />
            )}
            {panel === "chat" && !e2ee && (
              <RoomChat
                path={path}
                room={chat.data}
                refresh={chat.retry}
                {...{ workspace, people }}
                open={work}
              />
            )}
            {panel === "people" && (
              <div className="minutes-body">
                <PeopleList
                  workspace={workspace}
                  meeting={meeting}
                  live
                  moderation={moderation}
                  people={people}
                  open={work}
                  present={faces.map(({ name }) => name)}
                />
                {guests.data && (
                  <GuestList
                    path={path}
                    guests={guests.data}
                    live
                    moderation={moderation}
                    refresh={guests.retry}
                    zone={zone}
                    today={localEventDay(new Date().toISOString(), zone)}
                  />
                )}
                <Recording path={path} capture={capture} />
              </div>
            )}
          </aside>
        )}
      </div>
    </>
  );
}

/** Time since this person entered. */
export function Elapsed({ since }: { since: number }) {
  usePulse(1000);
  const seconds = Math.floor((Date.now() - since) / 1000);
  return (
    <span className="elapsed">
      {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}
    </span>
  );
}

type RoomMedia = ReturnType<typeof useMeetingMedia>;
const deviceLabels = {
  microphone: [
    msg("Microphone"),
    msg("Turn off the microphone"),
    msg("Turn on the microphone"),
  ],
  camera: [msg("Video"), msg("Turn off the video"), msg("Turn on the video")],
} as const;

export function DeviceButton({
  kind,
  media,
  bare,
}: {
  kind: "microphone" | "camera";
  media: RoomMedia;
  bare?: boolean;
}) {
  const on = media.controls[kind];
  const [label, turnOff, turnOn] = deviceLabels[kind];
  return (
    <button
      type="button"
      className="tool"
      data-off={!on || undefined}
      disabled={media.phase !== "connected" || media.changingMedia}
      aria-label={t(on ? turnOff : turnOn)}
      onClick={() => void media.toggle(kind)}
    >
      <Icon name={on ? kind : `${kind}Off`} size={22} />
      {!bare && <span>{t(label)}</span>}
    </button>
  );
}

/** Shared screens above the people in the room. */
export function RoomTiles({
  media,
  people,
  workspace,
}: {
  media: RoomMedia;
  /** Guests join without a workspace, so they see initials only. */
  people?: RoomPerson[];
  workspace?: string;
}) {
  const screens = media.tiles.filter((tile) => tile.screen);
  const faces = media.tiles.filter((tile) => !tile.screen);
  return (
    <>
      <div
        className="stage-tiles"
        data-screen={screens.length > 0 || undefined}
      >
        {screens.map((tile) => (
          <VideoTile key={tile.id} tile={tile} mirrored={false} />
        ))}
        <div
          className="faces"
          style={
            {
              "--across": Math.ceil(Math.sqrt(faces.length || 1)),
            } as React.CSSProperties
          }
        >
          {faces.map((tile) => (
            <VideoTile
              key={tile.id}
              tile={tile}
              mirrored={media.mirrorPreview && tile.local}
              person={people?.find((person) => person.media === tile.id)}
              workspace={workspace}
            />
          ))}
        </div>
      </div>
      {!media.audioReady && media.phase === "connected" && (
        <button type="button" className="button" onClick={media.startAudio}>
          {t("Turn on the room’s sound")}
        </button>
      )}
    </>
  );
}

/** Devices, screen sharing and their options. */
export function MediaTools({
  media,
  options,
  toggleOptions,
  bare,
}: {
  media: RoomMedia;
  options: boolean;
  toggleOptions: () => void;
  /** Icons alone, where the names have no room. */
  bare?: boolean;
}) {
  return (
    <>
      <DeviceButton kind="microphone" media={media} bare={bare} />
      <DeviceButton kind="camera" media={media} bare={bare} />
      <button
        type="button"
        className="tool"
        disabled={media.phase !== "connected" || media.changingMedia}
        aria-pressed={media.controls.screen}
        aria-label={t("Share your screen")}
        onClick={() => void media.toggle("screen")}
      >
        <Icon name="screen" size={22} />
        {!bare && <span>{t("Screen")}</span>}
      </button>
      <button
        type="button"
        className="tool"
        aria-expanded={options}
        aria-label={t("Audio and video options")}
        onClick={toggleOptions}
      >
        <Icon name="options" size={20} />
        {!bare && <span>{t("Options")}</span>}
      </button>
    </>
  );
}

function VideoTile({
  tile,
  mirrored,
  person,
  workspace,
}: {
  tile: Tile;
  mirrored: boolean;
  person?: RoomPerson;
  workspace?: string;
}) {
  return (
    <figure
      className={tile.screen ? "tile shared" : "tile"}
      data-speaking={tile.speaking || undefined}
    >
      {tile.track ? (
        <Media track={tile.track} local={tile.local} mirrored={mirrored} />
      ) : (
        <Face
          person={person ?? { name: tile.name }}
          workspace={workspace ?? ""}
        />
      )}
      <figcaption>
        {tile.silent && <Icon name="microphoneOff" size={14} />}
        {tile.label}
        {tile.silent && (
          <span className="visually-hidden">, {t("microphone off")}</span>
        )}
        {person?.title && <span>{person.title}</span>}
      </figcaption>
    </figure>
  );
}

export function Options({ media }: { media: RoomMedia }) {
  const { controls, devices } = media;
  return (
    <div
      className="stage-menu"
      role="group"
      aria-label={t("Audio and video options")}
    >
      {(["audioinput", "videoinput"] as const).map((kind) => {
        const options = devices.filter((device) => device.kind === kind);
        return (
          options.length > 0 && (
            <label key={kind} className="field">
              {kind === "audioinput" ? t("Microphone") : t("Camera::meeting")}
              <select
                className="input"
                defaultValue={media.activeDevice(kind)}
                onChange={(event) =>
                  media.selectDevice(kind, event.target.value)
                }
              >
                <option value="" disabled>
                  {t("Default device")}
                </option>
                {options.map((device, index) => (
                  <option key={device.deviceId} value={device.deviceId}>
                    {device.label || t("Device {index}", { index: index + 1 })}
                  </option>
                ))}
              </select>
            </label>
          )
        );
      })}
      {controls.camera ? (
        <>
          <button
            type="button"
            className="button"
            aria-pressed={media.mirrorPreview}
            onClick={() => media.setMirrorPreview(!media.mirrorPreview)}
          >
            {t("Mirror the preview")}
          </button>
          {media.blurSupported && (
            <button
              type="button"
              className="button"
              disabled={media.changingMedia}
              aria-pressed={media.blur}
              onClick={() => void media.toggleBlur()}
            >
              {t("Blur the background")}
            </button>
          )}
        </>
      ) : (
        <p>
          {t("Turn on the video to blur the background or mirror the preview.")}
        </p>
      )}
    </div>
  );
}
