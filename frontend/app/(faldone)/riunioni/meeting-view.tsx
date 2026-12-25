"use client";

import { useEffect, useRef, useState } from "react";
import type { RoomGrant } from "../../meeting-media";
import { localEventDay, request } from "../../model";
import { useDevicePreview } from "../../use-device-preview";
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
import { nearDayLabel, timeLabel } from "../week";
import { useAction, useResource, useWorkspace } from "../workspace";

const answers: [Answer, string][] = [
  ["accepted", "Partecipo"],
  ["tentative", "Forse"],
  ["declined", "Non partecipo"],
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
        428: "Prima di entrare serve il tuo consenso alla registrazione.",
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
      project: project ? { name: project.name, color: project.color } : null,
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
          Torna alle riunioni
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

  return (
    <>
      <header className="chat-head" data-color={project?.color ?? "none"}>
        <button
          type="button"
          className="chat-back phone-only"
          aria-label="Torna alle riunioni"
          onClick={back}
        >
          <Icon name="back" size={16} />
        </button>
        <div>
          <h2>{meeting.title}</h2>
          <p>{project?.name ?? "Tutto il workspace"}</p>
        </div>
        {host && phase === "scheduled" && (
          <div className="actions">
            <button
              type="button"
              className="button"
              data-opens={"edit:" + id}
              onClick={() => open("edit:" + id)}
            >
              Modifica
            </button>
          </div>
        )}
      </header>
      <div className="lobby">
        <div className="lobby-main">
          <p className="lobby-time">{meetingTime(meeting, zone, today)}</p>
          <p>
            {phaseLabels[phase]}.{" "}
            {host ? "Organizzi tu." : `Organizza ${meeting.host_name}.`}
            {meeting.e2ee && " Audio e video cifrati tra i partecipanti."}
          </p>
          {error !== undefined && (
            <Problem>I dati potrebbero non essere aggiornati.</Problem>
          )}
          {!host && phase === "scheduled" && (
            <div className="actions" role="group" aria-label="La tua risposta">
              {answers.map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  className="button"
                  aria-pressed={meeting.response === value}
                  disabled={busy}
                  onClick={() => void answer(value)}
                >
                  {label}
                </button>
              ))}
            </div>
          )}
          {!host && phase === "scheduled" && (
            <p className="quiet">
              Potrai entrare quando {meeting.host_name} apre la sala.
            </p>
          )}
          {joined ? (
            <div className="actions">
              <button
                type="button"
                className="button primary"
                onClick={call.restore}
              >
                Torna nella sala
              </button>
            </div>
          ) : removed ? (
            <p role="status">Chi organizza ti ha allontanato dalla sala.</p>
          ) : live && !host && meeting.access === "waiting" ? (
            <p role="status" className="lobby-wait">
              Aspetti fuori. Entri appena {meeting.host_name} ti apre.
            </p>
          ) : (
            canEnter && (
              <>
                <div className="actions">
                  <button
                    type="button"
                    className="button primary large"
                    disabled={busy || (!live && early)}
                    onClick={() => void enter(meeting)}
                  >
                    {!live
                      ? "Avvia ed entra"
                      : host || meeting.access === "admitted"
                        ? "Entra"
                        : "Chiedi di entrare"}
                  </button>
                  {(["microphone", "camera"] as const).map((kind) => (
                    <button
                      key={kind}
                      type="button"
                      className="button toggle"
                      aria-pressed={start[kind]}
                      onClick={() =>
                        setStart({ ...start, [kind]: !start[kind] })
                      }
                    >
                      <Icon
                        name={start[kind] ? kind : `${kind}Off`}
                        size={18}
                      />
                      {kind === "microphone" ? "Microfono" : "Video"}
                      {start[kind] ? " acceso" : " spento"}
                    </button>
                  ))}
                </div>
                {!live && early && (
                  <p className="quiet">
                    Puoi aprire la sala dalle {timeLabel(doors, zone)}
                    {localEventDay(doors, zone) !== today &&
                      " di " +
                        nearDayLabel(
                          localEventDay(doors, zone),
                          today,
                        ).toLowerCase()}
                    .
                  </p>
                )}
                {preview ? (
                  <Preview close={() => setPreview(false)} />
                ) : (
                  <p>
                    <button
                      type="button"
                      className="link"
                      onClick={() => setPreview(true)}
                    >
                      Prova microfono e videocamera
                    </button>
                  </p>
                )}
              </>
            )
          )}
          <Problem>{problem || moderation.problem}</Problem>
          <Recording path={path} capture={capture} />
          {(live || phase === "ended") && (host || admittedTo(meeting)) ? (
            <section className="lobby-minutes" aria-label="Verbale">
              <h2>Verbale</h2>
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
            <h3>Persone</h3>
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
              <h3>Sala permanente</h3>
              <p>
                Un indirizzo fisso per ritrovarvi: la apri quando serve, con le
                stesse persone.
              </p>
              {room ? (
                <label className="field">
                  Indirizzo della sala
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
                    Crea la sala permanente
                  </button>
                </div>
              )}
            </section>
          )}
          {host && phase === "scheduled" && (
            <div>
              {cancelling && (
                <p>L’annullamento avvisa le persone e non si può disfare.</p>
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
                  {cancelling ? "Conferma, annulla" : "Annulla la riunione"}
                </button>
                {cancelling && (
                  <button
                    type="button"
                    className="button"
                    onClick={() => setCancelling(false)}
                  >
                    Tieni la riunione
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </>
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
            aria-label="Anteprima della videocamera"
          />
          <div
            className="level"
            role="meter"
            aria-label="Livello del microfono"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(level * 100)}
          >
            <span style={{ width: level * 100 + "%" }} />
          </div>
          <p className="quiet">Parla per provare. Nessun altro ti vede.</p>
        </>
      )}
      <button type="button" className="link" onClick={close}>
        Chiudi la prova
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
          Torna alle riunioni
        </button>
        <SheetStatus error={error} retry={retry} />
      </div>
    );
  return (
    <>
      <header className="chat-head" data-color="none">
        <button
          type="button"
          className="chat-back phone-only"
          aria-label="Torna alle riunioni"
          onClick={back}
        >
          <Icon name="back" size={16} />
        </button>
        <div>
          <h2>{data.title}</h2>
          <p>Sala permanente</p>
        </div>
      </header>
      <div className="lobby">
        <div className="lobby-main">
          <p className="lobby-time">
            {data.meeting_id ? "Aperta ora" : "Chiusa"}
          </p>
          {data.meeting_id ? (
            <div className="actions">
              <button
                type="button"
                className="button primary large"
                onClick={() => choose(data.meeting_id!)}
              >
                Vai alla riunione in corso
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
                Apri la sala
              </button>
            </div>
          ) : (
            <p role="status">Si apre quando chi la gestisce la avvia.</p>
          )}
          <Problem>{problem}</Problem>
        </div>
      </div>
    </>
  );
}
