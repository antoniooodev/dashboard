"use client";

import { useEffect, useRef, useState } from "react";
import type { RoomGrant } from "../../meeting-media";
import { localEventDay, request } from "../../model";
import { type Message, msg, t } from "../../text";
import { useDevicePreview } from "../../use-device-preview";
import { AreaObject, ProjectSolid } from "../art";
import { Icon } from "../icons";
import { useCall } from "../room/call";
import {
  mediaErrors,
  meetingPhase,
  meetingTime,
  opensAt,
  phaseLabels,
  usePulse,
  type Answer,
  type Meeting,
  type PermanentRoom,
  type RoomPerson,
} from "../room/meeting";
import { Agenda, MinutesPanel } from "../room/minutes";
import {
  GuestList,
  PeopleList,
  Recording,
  useCapture,
  useModeration,
  type Guests,
} from "../room/people";
import { meetingScreen } from "../screen-link";
import { Problem, SheetStatus } from "../sheet";
import { dayInSentence, timeLabel } from "../week";
import { useAction, useResource, useWorkspace } from "../workspace";

const answers: [Answer, Message][] = [
  ["accepted", msg("I’m going")],
  ["tentative", msg("Maybe")],
  ["declined", msg("I’m not going")],
];

export function MeetingView({
  meeting: id,
  revision,
  changed,
  back,
}: {
  meeting: string;
  revision: number;
  /** The list needs to be read again. */
  changed: () => void;
  back: () => void;
}) {
  const workspace = useWorkspace();
  const { projects, overview, zone, today, open } = workspace;
  const path = `workspaces/${workspace.id}/meetings/${id}`;
  const pulse = usePulse(2500) + revision;
  const { data: meeting, error, retry } = useResource<Meeting>(path, pulse);
  const call = useCall();
  const phase = meeting && meetingPhase(meeting);
  const live = phase === "live";
  const host = meeting?.host ?? false;
  const plain = meeting !== undefined && !meeting.e2ee;
  const people = useResource<{ items: RoomPerson[] }>(
    meeting && (meeting.host || admittedTo(meeting)) ? path + "/people" : null,
    meeting?.revision ?? 0,
  );
  const guests = useResource<Guests>(
    host && plain && (live || phase === "scheduled") ? path + "/guests" : null,
    pulse,
  );
  const capture = useCapture(
    plain && (live || phase === "ended") ? path : null,
    pulse,
  );
  const refresh = () => {
    retry();
    guests.retry();
    changed();
  };
  const { run, busy, problem } = useAction(refresh);
  const [start, setStart] = useState({ microphone: false, camera: false });
  const [preview, setPreview] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [room, setRoom] = useState("");
  const asked = useRef(false);

  async function enter(current: Meeting) {
    const base = "workspaces/" + workspace.id;
    let ready = current;
    const entered = await run(
      async () => {
        if (current.state === "scheduled")
          ready = await request<Meeting>(path + "/actions", {
            method: "POST",
            body: JSON.stringify({
              action: "start",
              revision: current.revision,
            }),
          });
        return request<RoomGrant | { status: "waiting" }>(
          `${base}/meetings/${id}/access`,
          { method: "POST" },
        );
      },
      {
        ...mediaErrors,
        428: msg("Before you enter, your consent to the recording is needed."),
      },
    );
    if (!entered) return;
    const access = entered.value;
    asked.current = access.status === "waiting";
    if (access.status === "waiting") return;
    const project = projects.get(current.project_id ?? "");
    // The preview must release the camera before the room opens it.
    setPreview(false);
    call.join({
      workspace: workspace.id,
      meeting: ready,
      project: project ?? null,
      zone,
      tasks: Boolean(overview.modules.tasks && project?.joined),
      grant: access,
      start,
    });
  }
  // Whoever asked to enter goes in as soon as the host opens the door.
  const admitted = live && meeting?.access === "admitted";
  const enterNow = useRef(enter);
  useEffect(() => {
    enterNow.current = enter;
  });
  useEffect(() => {
    if (!admitted || !asked.current || !meeting) return;
    asked.current = false;
    void enterNow.current(meeting);
  }, [admitted, meeting]);

  const moderation = useModeration(
    path,
    meeting ?? ({ revision: 0 } as Meeting),
    refresh,
  );
  if (!meeting || !phase)
    return (
      <div className="chat-wait">
        <button type="button" className="link phone-only" onClick={back}>
          {t("Back to meetings")}
        </button>
        <SheetStatus error={error} retry={retry} />
      </div>
    );

  const project = projects.get(meeting.project_id ?? "");
  const joined = call.active === id;
  const removed = meeting.access === "removed" && !host;
  const doors = opensAt(meeting);
  const early = Date.parse(doors) > Date.now();
  const canEnter =
    !removed &&
    (live
      ? host || meeting.access !== "waiting"
      : host && phase === "scheduled");
  const answer = (response: Answer) =>
    run(() =>
      request(`workspaces/${workspace.id}/calendar/events/${id}/rsvp`, {
        method: "PUT",
        body: JSON.stringify({ response, version: meeting.rsvp_version }),
      }),
    );

  const door = !joined && !removed && canEnter;
  return (
    <div className="lobby">
      <div className="lobby-top" data-door={door || undefined}>
        <div className="lobby-main">
          <div className="lobby-place">
            <button
              type="button"
              className="chat-back phone-only"
              aria-label={t("Back to meetings")}
              onClick={back}
            >
              <Icon name="back" size={20} />
            </button>
            {project ? (
              <ProjectSolid project={project} />
            ) : (
              <AreaObject name="meetings" />
            )}
            <p>{project?.name ?? t("The whole workspace")}</p>
          </div>
          <h2>{meeting.title}</h2>
          <p className="lobby-time">{meetingTime(meeting, zone, today)}</p>
          <p className="quiet">
            {t(phaseLabels[phase])}.{" "}
            {host
              ? t("You organize it.")
              : t("{name} organizes it.", { name: meeting.host_name })}
            {meeting.e2ee &&
              " " + t("Audio and video encrypted between the participants.")}
          </p>
          {error !== undefined && (
            <Problem>{t("The data may not be up to date.")}</Problem>
          )}
          {!host && phase === "scheduled" && (
            <div
              className="choices track"
              role="group"
              aria-label={t("Your answer")}
            >
              {answers.map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={meeting.response === value}
                  disabled={busy}
                  onClick={() => void answer(value)}
                >
                  {t(label)}
                </button>
              ))}
            </div>
          )}
          {!host && phase === "scheduled" && (
            <p className="quiet">
              {t("You can enter when {name} opens the room.", {
                name: meeting.host_name,
              })}
            </p>
          )}
          {removed ? (
            <p role="status">{t("The organizer removed you from the room.")}</p>
          ) : (
            live &&
            !joined &&
            !host &&
            meeting.access === "waiting" && (
              <p role="status" className="lobby-wait">
                {t(
                  "You’re waiting outside. You enter as soon as {name} lets you in.",
                  { name: meeting.host_name },
                )}
              </p>
            )
          )}
          {(joined || door || (host && phase === "scheduled")) && (
            <div className="actions">
              {joined ? (
                <button
                  type="button"
                  className="button primary large"
                  onClick={call.restore}
                >
                  {t("Back to the room")}
                </button>
              ) : (
                door && (
                  <button
                    type="button"
                    className="button primary large"
                    disabled={busy || (!live && early)}
                    onClick={() => void enter(meeting)}
                  >
                    {!live
                      ? t("Start and enter")
                      : host || meeting.access === "admitted"
                        ? t("Enter")
                        : t("Ask to enter")}
                  </button>
                )
              )}
              {host && phase === "scheduled" && (
                <button
                  type="button"
                  className="button large"
                  data-opens={"edit:" + id}
                  onClick={() => open("edit:" + id)}
                >
                  {t("Edit")}
                </button>
              )}
            </div>
          )}
          {door && !live && early && (
            <p className="quiet">
              {localEventDay(doors, zone) === today
                ? t("You can open the room from {time}.", {
                    time: timeLabel(doors, zone),
                  })
                : t("You can open the room {day} from {time}.", {
                    day: dayInSentence(localEventDay(doors, zone), today),
                    time: timeLabel(doors, zone),
                  })}
            </p>
          )}
          <Problem>{problem || moderation.problem}</Problem>
        </div>
        {door && (
          <div className="lobby-door">
            {preview ? (
              <Preview close={() => setPreview(false)} />
            ) : (
              <>
                <AreaObject name="meetings" />
                <button
                  type="button"
                  className="link"
                  onClick={() => setPreview(true)}
                >
                  {t("Test microphone and camera")}
                </button>
              </>
            )}
            <div className="actions">
              {(["microphone", "camera"] as const).map((kind) => (
                <button
                  key={kind}
                  type="button"
                  className="button"
                  aria-pressed={start[kind]}
                  onClick={() => setStart({ ...start, [kind]: !start[kind] })}
                >
                  <Icon name={start[kind] ? kind : `${kind}Off`} size={18} />
                  {kind === "microphone"
                    ? start[kind]
                      ? t("Microphone on")
                      : t("Microphone off")
                    : start[kind]
                      ? t("Video on")
                      : t("Video off")}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
      <div className="lobby-more">
        <div className="lobby-main">
          <Recording path={path} capture={capture} />
          {(live || phase === "ended") && (host || admittedTo(meeting)) ? (
            <section className="lobby-minutes" aria-label={t("Minutes")}>
              <h2>{t("Minutes")}</h2>
              <MinutesPanel
                workspace={workspace.id}
                meeting={id}
                agenda={meeting.agenda}
                project={meeting.project_id}
                tasks={Boolean(overview.modules.tasks && project?.joined)}
                today={today}
                revision={pulse}
                open={open}
              />
            </section>
          ) : (
            <Agenda text={meeting.agenda} />
          )}
        </div>
        <div className="lobby-side">
          <section className="gathered">
            <h3>{t("People")}</h3>
            <PeopleList
              workspace={workspace.id}
              people={people.data?.items}
              {...{ meeting, live, moderation, open }}
            />
          </section>
          {guests.data && (
            <GuestList
              path={path}
              guests={guests.data}
              live={live}
              moderation={moderation}
              refresh={guests.retry}
              zone={zone}
              today={today}
            />
          )}
          {host && phase !== "cancelled" && (
            <section className="gathered">
              <h3>{t("Permanent room")}</h3>
              <p>
                {t(
                  "A fixed address to meet again: open it when you need it, with the same people.",
                )}
              </p>
              {room ? (
                <label className="field">
                  {t("Room address")}
                  <input
                    className="input"
                    readOnly
                    value={room}
                    onFocus={(event) => event.target.select()}
                  />
                </label>
              ) : (
                <div className="actions">
                  <button
                    type="button"
                    className="button"
                    disabled={busy}
                    onClick={async () => {
                      const created = await run(() =>
                        request<{ id: string }>(
                          `workspaces/${workspace.id}/meeting-rooms/from/${id}`,
                          { method: "POST" },
                        ),
                      );
                      if (created)
                        setRoom(
                          new URL(
                            meetingScreen(workspace.id, {
                              room: created.value.id,
                            }),
                            location.origin,
                          ).href,
                        );
                    }}
                  >
                    {t("Create the permanent room")}
                  </button>
                </div>
              )}
            </section>
          )}
          {host && phase === "scheduled" && (
            <div className={cancelling ? "confirm" : undefined}>
              {cancelling && (
                <p>{t("Cancelling tells everyone and can’t be undone.")}</p>
              )}
              <div className="actions">
                <button
                  type="button"
                  className="button"
                  disabled={busy}
                  onClick={() => {
                    if (!cancelling) return setCancelling(true);
                    setCancelling(false);
                    void run(
                      () =>
                        request(path + "/actions", {
                          method: "POST",
                          body: JSON.stringify({
                            action: "cancel",
                            revision: meeting.revision,
                          }),
                        }),
                      mediaErrors,
                    );
                  }}
                >
                  {cancelling
                    ? t("Confirm, cancel it")
                    : t("Cancel the meeting")}
                </button>
                {cancelling && (
                  <button
                    type="button"
                    className="button"
                    onClick={() => setCancelling(false)}
                  >
                    {t("Keep the meeting")}
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
const admittedTo = ({ access }: Meeting) => access === "admitted";

/** The camera and microphone stay on this device until the reader enters. */
function Preview({ close }: { close: () => void }) {
  const { video, level, problem } = useDevicePreview();
  return (
    <div className="preview">
      {problem ? (
        <Problem>{problem}</Problem>
      ) : (
        <>
          <video
            ref={video}
            autoPlay
            muted
            playsInline
            aria-label={t("Camera preview")}
          />
          <div
            className="sound-level"
            role="meter"
            aria-label={t("Microphone level")}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(level * 100)}
          >
            <span style={{ width: level * 100 + "%" }} />
          </div>
          <p>{t("Speak to test it. No one else sees you.")}</p>
        </>
      )}
      <button type="button" className="link" onClick={close}>
        {t("Close the test")}
      </button>
    </div>
  );
}

export function RoomView({
  room: id,
  choose,
  back,
}: {
  room: string;
  choose: (meeting: string) => void;
  back: () => void;
}) {
  const workspace = useWorkspace();
  const path = `workspaces/${workspace.id}/meeting-rooms/${id}`;
  const { data, error, retry } = useResource<PermanentRoom>(
    path,
    usePulse(4000),
  );
  const { run, busy, problem } = useAction(retry);
  if (!data)
    return (
      <div className="chat-wait">
        <button type="button" className="link phone-only" onClick={back}>
          {t("Back to meetings")}
        </button>
        <SheetStatus error={error} retry={retry} />
      </div>
    );
  return (
    <div className="lobby">
      <div className="lobby-top" data-door="">
        <div className="lobby-main">
          <div className="lobby-place">
            <button
              type="button"
              className="chat-back phone-only"
              aria-label={t("Back to meetings")}
              onClick={back}
            >
              <Icon name="back" size={20} />
            </button>
            <p>{t("Permanent room")}</p>
          </div>
          <h2>{data.title}</h2>
          <p className="lobby-time">
            {data.meeting_id ? t("Open now") : t("Closed::room")}
          </p>
          {data.meeting_id ? (
            <div className="actions">
              <button
                type="button"
                className="button primary large"
                onClick={() => choose(data.meeting_id!)}
              >
                {t("Go to the current meeting")}
              </button>
            </div>
          ) : data.host ? (
            <div className="actions">
              <button
                type="button"
                className="button primary large"
                disabled={busy}
                onClick={async () => {
                  const opened = await run(
                    () =>
                      request<{ meeting_id: string }>(path + "/open", {
                        method: "POST",
                      }),
                    mediaErrors,
                  );
                  if (opened) choose(opened.value.meeting_id);
                }}
              >
                {t("Open the room")}
              </button>
            </div>
          ) : (
            <p role="status">{t("It opens when its organizer starts it.")}</p>
          )}
          <Problem>{problem}</Problem>
        </div>
        <div className="lobby-door">
          <AreaObject name="meetings" />
        </div>
      </div>
    </div>
  );
}
