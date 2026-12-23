"use client";

import dynamic from "next/dynamic";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
} from "react";
import { ArrowLeft, ChevronRight, FolderKanban, Search, Video } from "./icons";
import { PropertyChip } from "./composer-ui";
import {
  CreatePermanentMeetingRoom,
  PermanentMeetingRoom,
  PermanentMeetingRooms,
} from "./permanent-meeting-rooms";
import { MeetingRecording } from "./meeting-recording";
import { MeetingGuests } from "./meeting-guests";
import { MeetingChat, MeetingMinutes } from "./meeting-collaboration";
import { DeviceCheck } from "./device-check";
import { EventScheduleFields } from "./event-schedule";
import type { RoomGrant } from "./meeting-room";
import {
  ApiError,
  localEventDay,
  request,
  scheduleLabel,
  type Project,
} from "./model";

const MeetingRoom = dynamic(
  () => import("./meeting-room").then((m) => m.MeetingRoom),
  { ssr: false },
);

type Member = { id: string; name: string };
type Participant = Member & {
  access: "invited" | "waiting" | "admitted" | "removed";
};
type Meeting = {
  id: string;
  title: string;
  agenda: string;
  starts_at: string;
  ends_at: string;
  time_zone: string;
  project_id: string | null;
  host: boolean;
  e2ee: boolean;
  host_name: string;
  revision: number;
  state: "scheduled" | "live" | "ended" | "cancelled";
  access: Participant["access"];
  response: "pending" | "accepted" | "tentative" | "declined";
  rsvp_version: number;
  participants: Participant[] | null;
};
type Page<T> = { items: T[]; next: string | null };

const meetingStates = {
  scheduled: "In programma",
  live: "In corso",
  ended: "Terminata",
  cancelled: "Annullata",
};
const accessStates = {
  invited: "Invitato",
  waiting: "In attesa",
  admitted: "Ammesso",
  removed: "Rimosso",
};
const responses = {
  pending: "Da rispondere",
  accepted: "Partecipo",
  tentative: "Forse",
  declined: "Non partecipo",
};

function errorMessage(error: unknown, expire: () => void) {
  if (error instanceof ApiError) {
    if (error.status === 401) expire();
    if (error.status === 403 || error.status === 404)
      return "Riunione o azione non disponibile per questo account.";
    if (error.status === 409)
      return "Lo stato della riunione è cambiato. Aggiorna i dettagli e riprova.";
    if (error.status === 400) return "Verifica orari, progetto e partecipanti.";
    if (error.status === 503)
      return "Il servizio audio e video non è disponibile. Riprova tra poco.";
  }
  return "Impossibile completare l’operazione. Riprova.";
}

function MeetingForm({
  path,
  meeting,
  projects,
  allowWorkspaceScope,
  zone,
  expire,
  cancel,
  saved,
}: {
  path: string;
  meeting?: Meeting;
  projects: Project[];
  allowWorkspaceScope: boolean;
  zone: string;
  expire: () => void;
  cancel: () => void;
  saved: (meeting: Meeting) => void;
}) {
  const managedProjects = projects.filter(({ can_manage }) => can_manage);
  const [project, setProject] = useState(
    meeting
      ? (meeting.project_id ?? "")
      : allowWorkspaceScope
        ? ""
        : (managedProjects[0]?.id ?? ""),
  );
  const [selected, setSelected] = useState<Member[]>(
    meeting?.participants ?? [],
  );
  const [filter, setFilter] = useState("");
  const [list, setList] = useState<Page<Member> | null>(null);
  const [error, setError] = useState("");
  const [rosterError, setRosterError] = useState("");
  const [busy, setBusy] = useState(false);
  const submission = useRef<{ body: string; key: string } | null>(null);
  const pendingRequest = useRef<AbortController | null>(null);
  const [start] = useState(() =>
    new Date(Math.ceil(Date.now() / 300_000) * 300_000).toISOString(),
  );
  const end = new Date(Date.parse(start) + 60 * 60_000).toISOString();

  const loadRoster = useCallback(
    async (query: string, after?: string) => {
      pendingRequest.current?.abort();
      const controller = new AbortController();
      pendingRequest.current = controller;
      setRosterError("");
      if (!after) setList(null);
      const params = new URLSearchParams({ q: query });
      if (project) params.set("project", project);
      if (after) params.set("after", after);
      try {
        const result = await request<Page<Member>>(
          path + "/participants?" + params,
          { signal: controller.signal },
        );
        if (!controller.signal.aborted)
          setList((current) => ({
            items: after
              ? [...(current?.items ?? []), ...result.items]
              : result.items,
            next: result.next,
          }));
      } catch (failure) {
        if (!controller.signal.aborted)
          setRosterError(errorMessage(failure, expire));
      }
    },
    [path, project, expire],
  );

  useEffect(() => {
    void loadRoster("");
    return () => pendingRequest.current?.abort();
  }, [loadRoster]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const fields = new FormData(event.currentTarget);
    const body = JSON.stringify({
      title: fields.get("title"),
      agenda: fields.get("agenda"),
      project_id: project || null,
      starts_at: new Date(String(fields.get("starts_at"))).toISOString(),
      ends_at: new Date(String(fields.get("ends_at"))).toISOString(),
      time_zone: fields.get("time_zone"),
      participant_ids: selected.map(({ id }) => id),
      ...(!meeting && { e2ee: fields.get("e2ee") === "on" }),
      ...(meeting && { revision: meeting.revision }),
    });
    if (submission.current?.body !== body)
      submission.current = { body, key: crypto.randomUUID() };
    setBusy(true);
    setError("");
    try {
      saved(
        await request<Meeting>(path + (meeting ? "/" + meeting.id : ""), {
          method: meeting ? "PUT" : "POST",
          body,
          headers: { "Idempotency-Key": submission.current.key },
        }),
      );
    } catch (failure) {
      setError(errorMessage(failure, expire));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section
      className="card meeting-form composer-card"
      aria-labelledby="meeting-form-title"
    >
      <header className="composer-card-head">
        <h2 id="meeting-form-title">
          {meeting ? "Modifica riunione" : "Nuova riunione"}
        </h2>
        <span className="composer-footnote">⌘↵ per salvare</span>
      </header>
      <form
        onSubmit={submit}
        onKeyDown={(event) => {
          if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey))
            return;
          event.preventDefault();
          event.currentTarget.requestSubmit();
        }}
      >
        <fieldset disabled={busy} className="composer-form">
          <legend className="visually-hidden">Dettagli e orario</legend>
          <label className="composer-title">
            <span className="visually-hidden">Titolo</span>
            <input
              name="title"
              required
              maxLength={160}
              defaultValue={meeting?.title}
              placeholder="Titolo della riunione"
              autoFocus={!meeting}
            />
          </label>
          <label className="composer-body">
            <span className="visually-hidden">Ordine del giorno</span>
            <textarea
              name="agenda"
              rows={2}
              placeholder="Ordine del giorno: punti da discutere"
              maxLength={2000}
              defaultValue={meeting?.agenda}
            />
          </label>
          <EventScheduleFields
            composer
            day={localEventDay(meeting?.starts_at ?? start, zone)}
            zone={zone}
            event={
              meeting && {
                starts_at: meeting.starts_at,
                ends_at: meeting.ends_at,
                time_zone: meeting.time_zone,
                last_day: "",
              }
            }
            timedOnly
            initialStart={start}
            initialEnd={end}
          />
          {meeting ? (
            meeting.project_id && (
              <p className="composer-note">
                Progetto · {projects.find(({ id }) => id === project)?.name}
              </p>
            )
          ) : (
            <PropertyChip
              icon={<FolderKanban />}
              label={allowWorkspaceScope ? "Progetto facoltativo" : "Progetto"}
              placeholder="Tutto il workspace"
            >
              <select
                value={project}
                onChange={(event) => {
                  setProject(event.target.value);
                  setFilter("");
                  setSelected([]);
                }}
              >
                {allowWorkspaceScope && (
                  <option value="">Riunione del workspace</option>
                )}
                {managedProjects.map(({ id, name }) => (
                  <option key={id} value={id}>
                    {name}
                  </option>
                ))}
              </select>
            </PropertyChip>
          )}
        </fieldset>
        {!meeting && (
          <label>
            <input type="checkbox" name="e2ee" />
            Crittografia end-to-end di audio e video
          </label>
        )}
        <fieldset disabled={busy} className="composer-people">
          <legend>
            Invitati
            <span className="composer-count">
              {selected.length === 0
                ? "nessuno ancora"
                : selected.length === 1
                  ? "1 persona"
                  : selected.length + " persone"}
            </span>
          </legend>
          {selected.length > 0 && (
            <div className="people-chips" aria-hidden="true">
              {selected.map((person) => (
                <span key={person.id} className="people-chip">
                  <span className="person-initials">
                    {initials(person.name)}
                  </span>
                  {person.name}
                </span>
              ))}
            </div>
          )}
          <label className="people-search">
            <Search size={16} aria-hidden="true" />
            <span className="visually-hidden">Cerca invitati</span>
            <input
              type="search"
              value={filter}
              maxLength={160}
              placeholder="Cerca persone del workspace"
              onChange={(event) => setFilter(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  void loadRoster(filter);
                }
              }}
            />
            <button
              type="button"
              className="secondary"
              onClick={() => void loadRoster(filter)}
            >
              Cerca
            </button>
          </label>
          {rosterError && (
            <p role="alert" className="error">
              {rosterError}
            </p>
          )}
          {list === null && !rosterError && (
            <p role="status">Caricamento dei membri…</p>
          )}
          {list && list.items.length === 0 && selected.length === 0 && (
            <p className="composer-note">
              Nessun membro corrisponde alla ricerca.
            </p>
          )}
          <div className="people-list">
            {[
              ...new Map(
                [...selected, ...(list?.items ?? [])].map((person) => [
                  person.id,
                  person,
                ]),
              ).values(),
            ].map((person) => {
              const checked = selected.some(({ id }) => id === person.id);
              return (
                <label key={person.id} className="person-row">
                  <span className="person-initials" aria-hidden="true">
                    {initials(person.name)}
                  </span>
                  <span className="person-name">{person.name}</span>
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={!checked && selected.length >= 49}
                    onChange={() =>
                      setSelected((before) =>
                        checked
                          ? before.filter(({ id }) => id !== person.id)
                          : [...before, person],
                      )
                    }
                  />
                </label>
              );
            })}
          </div>
          {list?.next && (
            <button
              className="text-btn"
              type="button"
              onClick={() => void loadRoster(filter, list.next ?? undefined)}
            >
              Mostra altri membri
            </button>
          )}
        </fieldset>
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
        <footer className="composer-card-foot">
          <span className="composer-footnote">
            Gli invitati ricevono l’invito in Agenda e nelle notifiche.
          </span>
          <button
            className="secondary"
            type="button"
            disabled={busy}
            onClick={cancel}
          >
            Annulla
          </button>
          <button className="primary" type="submit" disabled={busy}>
            {busy ? "Salvataggio…" : "Salva riunione"}
          </button>
        </footer>
      </form>
    </section>
  );
}

function MeetingEncryptionKey({
  host,
  connect,
}: {
  host: boolean;
  connect: (key: string) => void;
}) {
  const [key, setKey] = useState("");
  const [generated, setGenerated] = useState(false);
  return (
    <form
      className="card"
      onSubmit={(event) => {
        event.preventDefault();
        if (/^[A-Za-z0-9_-]{43}$/.test(key.trim())) connect(key.trim());
      }}
    >
      <label>
        Chiave della riunione
        <input
          type={generated ? "text" : "password"}
          value={key}
          required
          spellCheck={false}
          autoComplete="off"
          onChange={(event) => setKey(event.target.value)}
        />
      </label>
      <p>Comunica la chiave ai partecipanti tramite un canale riservato.</p>
      <div className="toolbar">
        {host && (
          <button
            type="button"
            className="secondary"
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
            Genera chiave
          </button>
        )}
        <button
          type="submit"
          className="primary"
          disabled={!/^[A-Za-z0-9_-]{43}$/.test(key.trim())}
        >
          Connetti audio e video
        </button>
      </div>
    </form>
  );
}

function initials(name: string) {
  return [...name.trim()].slice(0, 2).join("").toUpperCase();
}

export function Meetings({
  workspace,
  entry,
  select,
  projects,
  allowWorkspaceScope,
  zone,
  expire,
  changed,
}: {
  workspace: string;
  entry: string;
  select: (id: string) => void;
  projects: Project[];
  allowWorkspaceScope: boolean;
  zone: string;
  expire: () => void;
  changed: () => void;
}) {
  const path = "workspaces/" + workspace + "/meetings";
  const [list, setList] = useState<Page<Meeting> | null>(null);
  const [detail, setDetail] = useState<Meeting | null>(null);
  const [editing, setEditing] = useState(false);
  const [confirmation, setConfirmation] = useState<"end" | "cancel" | null>(
    null,
  );
  const [grant, setGrant] = useState<RoomGrant | null>(null);
  const [roomKey, setRoomKey] = useState("");
  const [captureActive, setCaptureActive] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);

  function open(id: string) {
    setDetail(null);
    setEditing(false);
    setConfirmation(null);
    setGrant(null);
    setRoomKey("");
    setError("");
    select(id);
  }

  const loadList = useCallback(
    async (more?: string, signal?: AbortSignal) => {
      try {
        const result = await request<Page<Meeting>>(
          path + (more ? "?after=" + encodeURIComponent(more) : ""),
          { signal },
        );
        if (!signal?.aborted)
          setList((current) => ({
            items: more
              ? [...(current?.items ?? []), ...result.items]
              : result.items,
            next: result.next,
          }));
      } catch (failure) {
        if (!signal?.aborted) setError(errorMessage(failure, expire));
      }
    },
    [path, expire],
  );

  useEffect(() => {
    const controller = new AbortController();
    if (!entry) {
      void loadList(undefined, controller.signal);
      return () => controller.abort();
    }
    if (entry === "new" || entry.startsWith("room:")) return;
    const refresh = async () => {
      try {
        const result = await request<Meeting>(path + "/" + entry, {
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        setDetail(result);
        if (result.state !== "live" || result.access === "removed") {
          setGrant(null);
          setRoomKey("");
        }
      } catch (failure) {
        if (controller.signal.aborted) return;
        setGrant(null);
        setError(errorMessage(failure, expire));
      }
    };
    void refresh();
    const timer = setInterval(() => {
      if (!editing) void refresh();
    }, 2_500);
    return () => {
      controller.abort();
      clearInterval(timer);
    };
  }, [entry, path, expire, editing, loadList]);

  useEffect(() => {
    if (entry && detail?.id === entry) heading.current?.focus();
  }, [entry, detail?.id]);

  async function run(
    action: "start" | "end" | "cancel" | "admit" | "remove",
    participant_id?: string,
  ) {
    if (!detail || busy) return;
    setBusy(true);
    setError("");
    try {
      setDetail(
        await request<Meeting>(path + "/" + detail.id + "/actions", {
          method: "POST",
          body: JSON.stringify({
            action,
            participant_id,
            revision: detail.revision,
          }),
        }),
      );
      setConfirmation(null);
      if (action === "end" || action === "cancel") {
        setGrant(null);
        setRoomKey("");
      }
      changed();
    } catch (failure) {
      setError(errorMessage(failure, expire));
    } finally {
      setBusy(false);
    }
  }

  async function join() {
    if (!detail || busy) return;
    setBusy(true);
    setError("");
    try {
      const result = await request<RoomGrant | { status: "waiting" }>(
        path + "/" + detail.id + "/access",
        { method: "POST" },
      );
      if (result.status === "admitted") setGrant(result);
      else setDetail((current) => current && { ...current, access: "waiting" });
    } catch (failure) {
      setError(
        failure instanceof ApiError && failure.status === 428
          ? "Esprimi il consenso alla registrazione prima di entrare nella sala."
          : errorMessage(failure, expire),
      );
    } finally {
      setBusy(false);
    }
  }

  async function respond(response: Exclude<Meeting["response"], "pending">) {
    if (!detail || busy) return;
    setBusy(true);
    setError("");
    try {
      const result = await request<{
        response: Meeting["response"];
        version: number;
      }>(
        "workspaces/" + workspace + "/calendar/events/" + detail.id + "/rsvp",
        {
          method: "PUT",
          body: JSON.stringify({ response, version: detail.rsvp_version }),
        },
      );
      setDetail(
        (current) =>
          current && {
            ...current,
            response: result.response,
            rsvp_version: result.version,
          },
      );
      changed();
    } catch (failure) {
      setError(errorMessage(failure, expire));
    } finally {
      setBusy(false);
    }
  }

  if (entry.startsWith("room:"))
    return (
      <PermanentMeetingRoom
        key={entry}
        workspace={workspace}
        room={entry.slice(5)}
        open={open}
        expire={expire}
      />
    );

  if (entry === "new" || (entry && editing && detail?.id === entry))
    return (
      <MeetingForm
        key={entry}
        path={path}
        meeting={entry === "new" ? undefined : (detail ?? undefined)}
        projects={projects}
        allowWorkspaceScope={allowWorkspaceScope}
        zone={zone}
        expire={expire}
        cancel={() => (entry === "new" ? open("") : setEditing(false))}
        saved={(result) => {
          open(result.id);
          setDetail(result);
          changed();
        }}
      />
    );

  if (entry) {
    const meeting = detail?.id === entry ? detail : null;
    return (
      <div className="meeting-detail">
        <div className="toolbar">
          <button type="button" className="secondary" onClick={() => open("")}>
            <ArrowLeft aria-hidden="true" />
            Tutte le riunioni
          </button>
        </div>
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
        {!meeting ? (
          !error && <p role="status">Caricamento della riunione…</p>
        ) : (
          <>
            <section className="card">
              <header className="card-header">
                <h2 ref={heading} tabIndex={-1}>
                  {meeting.title}
                </h2>
                <span className="badge">{meetingStates[meeting.state]}</span>
              </header>
              <p>
                {scheduleLabel(meeting, zone)} · {meeting.host_name}
              </p>
              {meeting.project_id && (
                <p>
                  Progetto ·{" "}
                  {projects.find(({ id }) => id === meeting.project_id)?.name}
                </p>
              )}
              {meeting.e2ee && <p>Crittografia end-to-end di audio e video</p>}
              {meeting.agenda && (
                <p className="meeting-agenda">{meeting.agenda}</p>
              )}
              {!meeting.host && meeting.state === "scheduled" && (
                <div
                  className="toolbar"
                  role="group"
                  aria-label="Rispondi all’invito"
                >
                  {(["accepted", "tentative", "declined"] as const).map(
                    (response) => (
                      <button
                        className="secondary"
                        type="button"
                        key={response}
                        aria-pressed={meeting.response === response}
                        disabled={busy}
                        onClick={() => void respond(response)}
                      >
                        {responses[response]}
                      </button>
                    ),
                  )}
                </div>
              )}
              {meeting.state === "live" &&
                (meeting.access === "removed" ? (
                  <p role="status">L’organizzatore ti ha rimosso dalla sala.</p>
                ) : (
                  !grant &&
                  (meeting.host ||
                    meeting.access === "admitted" ||
                    meeting.access === "invited") && (
                    <div className="toolbar">
                      <DeviceCheck />
                      <button
                        type="button"
                        className="primary"
                        disabled={busy}
                        onClick={() => void join()}
                      >
                        {meeting.host || meeting.access === "admitted"
                          ? "Entra nella sala"
                          : "Chiedi di entrare"}
                      </button>
                    </div>
                  )
                ))}
              {meeting.state === "live" && meeting.access === "waiting" && (
                <p role="status">
                  In attesa di ammissione da parte dell’organizzatore.
                </p>
              )}
              {meeting.host && meeting.state === "scheduled" && (
                <div className="toolbar">
                  <button
                    type="button"
                    className="primary"
                    disabled={busy}
                    onClick={() => void run("start")}
                  >
                    Avvia riunione
                  </button>
                  <button
                    type="button"
                    className="secondary"
                    disabled={busy}
                    onClick={() => setEditing(true)}
                  >
                    Modifica
                  </button>
                  <button
                    type="button"
                    className="secondary"
                    disabled={busy}
                    onClick={() => setConfirmation("cancel")}
                  >
                    Annulla riunione
                  </button>
                </div>
              )}
              {meeting.host && meeting.state === "live" && !confirmation && (
                <button
                  className="secondary"
                  type="button"
                  onClick={() => setConfirmation("end")}
                >
                  Termina riunione
                </button>
              )}
              {meeting.host && meeting.state !== "cancelled" && (
                <CreatePermanentMeetingRoom
                  key={meeting.id}
                  workspace={workspace}
                  meeting={meeting.id}
                  expire={expire}
                />
              )}
              {confirmation && (
                <fieldset disabled={busy}>
                  <legend>
                    {confirmation === "end"
                      ? "Terminare la riunione per tutti?"
                      : "Annullare questa riunione?"}
                  </legend>
                  <div className="toolbar">
                    <button
                      type="button"
                      className="secondary"
                      onClick={() => setConfirmation(null)}
                    >
                      Indietro
                    </button>
                    <button
                      type="button"
                      className="danger"
                      onClick={() => void run(confirmation)}
                    >
                      {confirmation === "end"
                        ? "Termina per tutti"
                        : "Conferma annullamento"}
                    </button>
                  </div>
                </fieldset>
              )}
            </section>
            {!meeting.e2ee &&
              (meeting.state === "live" || meeting.state === "ended") && (
                <MeetingRecording
                  key={"recording-" + meeting.id}
                  path={path + "/" + meeting.id}
                  live={meeting.state === "live"}
                  expire={expire}
                  activeChanged={setCaptureActive}
                />
              )}
            {grant && meeting.state === "live" && grant.e2ee && !roomKey && (
              <MeetingEncryptionKey host={meeting.host} connect={setRoomKey} />
            )}
            {grant && meeting.state === "live" && (!grant.e2ee || roomKey) && (
              <MeetingRoom
                grant={grant}
                roomKey={roomKey || undefined}
                captureActive={captureActive}
                leave={() => {
                  setGrant(null);
                  setRoomKey("");
                  void request(path + "/" + meeting.id + "/leave", {
                    method: "POST",
                  }).catch((failure) =>
                    setError(errorMessage(failure, expire)),
                  );
                }}
              />
            )}
            {grant && !grant.e2ee && meeting.state === "live" && (
              <MeetingChat
                key={"chat-" + meeting.id}
                path={path + "/" + meeting.id}
                expire={expire}
              />
            )}
            {(meeting.state === "live" || meeting.state === "ended") &&
              (meeting.host || meeting.access === "admitted") && (
                <MeetingMinutes
                  key={"minutes-" + meeting.id}
                  path={path + "/" + meeting.id}
                  workspace={workspace}
                  meeting={meeting.id}
                  project={meeting.project_id}
                  date={localEventDay(new Date().toISOString(), zone)}
                  expire={expire}
                  changed={changed}
                />
              )}
            {meeting.host &&
              !meeting.e2ee &&
              (meeting.state === "scheduled" || meeting.state === "live") && (
                <MeetingGuests
                  key={"guests-" + meeting.id}
                  path={path + "/" + meeting.id}
                  live={meeting.state === "live"}
                  zone={zone}
                  expire={expire}
                />
              )}
            {meeting.host && meeting.participants && (
              <section className="card" aria-label="Partecipanti">
                <h2>Partecipanti</h2>
                {meeting.participants.length === 0 ? (
                  <p>Nessun invitato.</p>
                ) : (
                  <ul className="list">
                    {meeting.participants.map((person) => (
                      <li className="project-row" key={person.id}>
                        <span className="row-body">
                          <strong>{person.name}</strong>
                          <small>{accessStates[person.access]}</small>
                        </span>
                        {meeting.state === "live" && (
                          <div className="toolbar">
                            {person.access === "waiting" && (
                              <button
                                className="secondary"
                                type="button"
                                aria-label={"Ammetti " + person.name}
                                disabled={busy}
                                onClick={() => void run("admit", person.id)}
                              >
                                Ammetti
                              </button>
                            )}
                            {(person.access === "waiting" ||
                              person.access === "admitted") && (
                              <button
                                className="secondary"
                                type="button"
                                aria-label={"Rimuovi " + person.name}
                                disabled={busy}
                                onClick={() => void run("remove", person.id)}
                              >
                                Rimuovi
                              </button>
                            )}
                          </div>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            )}
          </>
        )}
      </div>
    );
  }

  return (
    <section className="card" aria-label="Le tue riunioni">
      <h2>Le tue riunioni</h2>
      <PermanentMeetingRooms
        key={workspace}
        workspace={workspace}
        open={open}
        expire={expire}
      />
      {error && (
        <p role="alert" className="error">
          {error}{" "}
          <button
            type="button"
            onClick={() => {
              setError("");
              void loadList();
            }}
          >
            Riprova
          </button>
        </p>
      )}
      {!list && !error && <p role="status">Caricamento delle riunioni…</p>}
      {list?.items.length === 0 && (
        <p className="empty">Nessuna riunione in questo workspace.</p>
      )}
      {list && list.items.length > 0 && (
        <div className="list">
          {list.items.map((item) => (
            <button
              key={item.id}
              className="agenda-row"
              onClick={() => open(item.id)}
            >
              <Video aria-hidden="true" size={18} />
              <span className="row-body">
                <strong>{item.title}</strong>
                <small>
                  {scheduleLabel(item, zone)} · {meetingStates[item.state]}
                </small>
              </span>
              <ChevronRight size={15} aria-hidden="true" />
            </button>
          ))}
        </div>
      )}
      {list?.next && (
        <button
          type="button"
          className="secondary"
          onClick={() => void loadList(list.next ?? undefined)}
        >
          Mostra altre riunioni
        </button>
      )}
    </section>
  );
}
