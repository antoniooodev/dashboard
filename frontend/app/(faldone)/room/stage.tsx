"use client";

import { useEffect, useRef, useState } from "react";
import { Media, useMeetingMedia, type Tile } from "../../meeting-media";
import { localEventDay, request } from "../../model";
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
    <section
      className="stage stage-key night"
      aria-label="Chiave della riunione"
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (valid) connect(key.trim());
        }}
      >
        <AreaObject name="meetings" />
        <h1>Serve la chiave</h1>
        <p>
          Audio e video sono cifrati tra i partecipanti. Chi organizza comunica
          la chiave fuori da Forma, su un canale riservato.
        </p>
        <label className="field">
          Chiave della riunione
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
            Entra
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
              Genera una chiave
            </button>
          )}
          <button type="button" className="button" onClick={cancel}>
            Esci
          </button>
        </div>
      </form>
    </section>
  );
}

const panels = { minutes: "Verbale", chat: "Chat", people: "Persone" } as const;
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
      ? "La riunione non è più disponibile."
      : meeting.access === "removed" && !host
        ? "Chi organizza ti ha allontanato dalla sala."
        : meetingPhase(meeting) !== "live"
          ? "La riunione è finita."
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
        detail: ", ospite,",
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
        <aside className="strip night" aria-label="Riunione in corso">
          <button
            type="button"
            className="strip-room"
            aria-label="Torna nella sala"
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
                  ? waiting[0].name + " aspetta fuori"
                  : waiting.length + " persone aspettano fuori"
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
        <section className="stage-room" aria-label="Sala">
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
                In sala da <Elapsed since={since} />, finisce alle{" "}
                {timeLabel(meeting.ends_at, zone)}
                {e2ee && ", cifrata tra i partecipanti"}
              </p>
            </div>
            {capture.active && (
              <p className="recording" role="status">
                Registrazione in corso
              </p>
            )}
            <button type="button" className="button" onClick={() => work()}>
              <span>
                Riduci
                <span className="phone-hidden"> e continua a lavorare</span>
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
                      {person.detail} aspetta fuori.
                    </p>
                    <button
                      type="button"
                      className="button primary"
                      disabled={moderation.busy}
                      aria-label={"Fai entrare " + person.name}
                      onClick={() => void person.admit()}
                    >
                      Fai entrare
                    </button>
                    <button
                      type="button"
                      className="button"
                      disabled={moderation.busy}
                      aria-label={"Rifiuta " + person.name}
                      onClick={() => void person.refuse()}
                    >
                      Rifiuta
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {phase === "disconnected" ? (
            <div className="stage-status" role="status">
              <p>{media.error || "Audio e video non sono collegati."}</p>
              <button
                type="button"
                className="button"
                disabled={ending.busy}
                onClick={() => void ending.run(reconnect, mediaErrors)}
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
          <Problem>
            {(phase !== "disconnected" && media.error) ||
              moderation.problem ||
              ending.problem}
          </Problem>
          <RoomTiles media={media} {...{ people, workspace }} />
          {menu === "options" && <Options media={media} />}
          {menu === "leave" && (
            <div className="stage-menu" role="group" aria-label="Uscita">
              <button
                type="button"
                className="button"
                onClick={() => close("")}
              >
                Esci solo tu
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
                Termina per tutti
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
              Verbale e chat
              {unread > 0 && !reading && (
                <span className="unread">
                  {unread}
                  <span className="visually-hidden"> messaggi nuovi</span>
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
              Esci
            </button>
          </footer>
        </section>
        {showPanel && (
          <aside className="stage-panel" aria-label="Verbale, chat e persone">
            <div className="stage-tabs">
              <div className="choices track" role="group" aria-label="Pannello">
                {(Object.keys(panels) as Panel[])
                  .filter((name) => name !== "chat" || !e2ee)
                  .map((name) => (
                    <button
                      key={name}
                      type="button"
                      aria-pressed={panel === name}
                      onClick={() => setPanel(name)}
                    >
                      {panels[name]}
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
                  label="Torna al video"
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
  microphone: ["Microfono", "Spegni il microfono", "Accendi il microfono"],
  camera: ["Video", "Spegni il video", "Accendi il video"],
} as const;

function DeviceButton({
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
      aria-label={on ? turnOff : turnOn}
      onClick={() => void media.toggle(kind)}
    >
      <Icon name={on ? kind : `${kind}Off`} size={22} />
      {!bare && <span>{label}</span>}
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
          Attiva l’audio della sala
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
}: {
  media: RoomMedia;
  options: boolean;
  toggleOptions: () => void;
}) {
  return (
    <>
      <DeviceButton kind="microphone" media={media} />
      <DeviceButton kind="camera" media={media} />
      <button
        type="button"
        className="tool"
        disabled={media.phase !== "connected" || media.changingMedia}
        aria-pressed={media.controls.screen}
        aria-label="Condividi lo schermo"
        onClick={() => void media.toggle("screen")}
      >
        <Icon name="screen" size={22} />
        <span>Schermo</span>
      </button>
      <button
        type="button"
        className="tool"
        aria-expanded={options}
        aria-label="Opzioni audio e video"
        onClick={toggleOptions}
      >
        <Icon name="options" size={20} />
        <span>Opzioni</span>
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
          <span className="visually-hidden">, microfono spento</span>
        )}
        {person?.title && <span>{person.title}</span>}
      </figcaption>
    </figure>
  );
}

export function Options({ media }: { media: RoomMedia }) {
  const { controls, devices } = media;
  return (
    <div className="stage-menu" role="group" aria-label="Opzioni audio e video">
      {(["audioinput", "videoinput"] as const).map((kind) => {
        const options = devices.filter((device) => device.kind === kind);
        return (
          options.length > 0 && (
            <label key={kind} className="field">
              {kind === "audioinput" ? "Microfono" : "Videocamera"}
              <select
                className="input"
                defaultValue={media.activeDevice(kind)}
                onChange={(event) =>
                  media.selectDevice(kind, event.target.value)
                }
              >
                <option value="" disabled>
                  Dispositivo predefinito
                </option>
                {options.map((device, index) => (
                  <option key={device.deviceId} value={device.deviceId}>
                    {device.label || "Dispositivo " + (index + 1)}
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
            Specchia l’anteprima
          </button>
          {media.blurSupported && (
            <button
              type="button"
              className="button"
              disabled={media.changingMedia}
              aria-pressed={media.blur}
              onClick={() => void media.toggleBlur()}
            >
              Sfoca lo sfondo
            </button>
          )}
        </>
      ) : (
        <p>Accendi il video per sfocare lo sfondo o specchiare l’anteprima.</p>
      )}
    </div>
  );
}
