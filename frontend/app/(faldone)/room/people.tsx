"use client";

import { useState } from "react";
import { localEventDay, request } from "../../model";
import { PersonRow } from "../person";
import { FreshSignIn, Problem } from "../sheet";
import { nearDayLabel, timeLabel } from "../week";
import { useAction, useResource } from "../workspace";
import {
  mediaErrors,
  type Access,
  type Meeting,
  type RoomPerson,
} from "./meeting";

const accessLabels: Record<Access, string> = {
  invited: "Non è ancora in sala",
  waiting: "Aspetta fuori",
  admitted: "Può entrare",
  removed: "Non può entrare",
};
export interface Guest {
  id: string;
  label: string;
  expires_at: string;
  access: "invited" | "waiting" | "admitted" | "revoked" | "expired";
}
export interface Guests {
  enabled: boolean;
  items: Guest[];
}
const guestLabels: Record<Guest["access"], string> = {
  invited: "Invito inviato",
  waiting: "Aspetta fuori",
  admitted: "Può entrare",
  revoked: "Invito revocato",
  expired: "Invito scaduto",
};

/** Host commands on the people of one meeting. */
export function useModeration(
  path: string,
  meeting: Meeting,
  refresh: () => void,
) {
  const action = useAction(refresh);
  return {
    ...action,
    person: (id: string, command: "admit" | "remove") =>
      action.run(
        () =>
          request(path + "/actions", {
            method: "POST",
            body: JSON.stringify({
              action: command,
              participant_id: id,
              revision: meeting.revision,
            }),
          }),
        mediaErrors,
      ),
    guest: (id: string, command: "admit" | "revoke") =>
      action.run(() =>
        request(`${path}/guests/${id}`, {
          method: "PUT",
          body: JSON.stringify({ action: command }),
        }),
      ),
  };
}
type Moderation = ReturnType<typeof useModeration>;

export function PeopleList({
  workspace,
  meeting,
  live,
  moderation,
  people = [],
  present,
  open,
}: {
  workspace: string;
  meeting: Meeting;
  live: boolean;
  moderation: Moderation;
  /** Titles and photos, for readers admitted to the room. */
  people?: RoomPerson[];
  /** Names connected to the room, including guests without a profile. */
  present?: string[];
  open: (sheet: string) => void;
}) {
  const organizer = people.find((person) => person.host);
  if (!meeting.participants) {
    const known = new Set(people.map(({ name }) => name));
    const others = [...new Set([meeting.host_name, ...(present ?? [])])].filter(
      (name) => !known.has(name),
    );
    return (
      <ul className="roster">
        {people.map((person) => (
          <li key={person.id}>
            <PersonRow {...{ person, workspace, open }}>
              {person.host ? <span>Organizza</span> : undefined}
            </PersonRow>
          </li>
        ))}
        {others.map((name) => (
          <li key={name}>
            <strong>{name}</strong>
            {name === meeting.host_name && <span>Organizza</span>}
          </li>
        ))}
      </ul>
    );
  }
  return (
    <ul className="roster">
      <li>
        {organizer ? (
          <PersonRow person={organizer} {...{ workspace, open }}>
            <span>Organizzi tu</span>
          </PersonRow>
        ) : (
          <>
            <strong>{meeting.host_name}</strong>
            <span>Organizzi tu</span>
          </>
        )}
      </li>
      {meeting.participants.map(({ id, name, access }) => (
        <li key={id}>
          <PersonRow
            person={people.find((person) => person.id === id) ?? { id, name }}
            {...{ workspace, open }}
          >
            {live ? <span>{accessLabels[access]}</span> : undefined}
          </PersonRow>
          {live && (access === "waiting" || access === "admitted") && (
            <div className="actions">
              {access === "waiting" && (
                <button
                  type="button"
                  className="button primary"
                  disabled={moderation.busy}
                  aria-label={"Fai entrare " + name}
                  onClick={() => void moderation.person(id, "admit")}
                >
                  Fai entrare
                </button>
              )}
              <button
                type="button"
                className="button"
                disabled={moderation.busy}
                aria-label={"Allontana " + name}
                onClick={() => void moderation.person(id, "remove")}
              >
                Allontana
              </button>
            </div>
          )}
        </li>
      ))}
    </ul>
  );
}

const lifetimes = [
  [60, "1 ora"],
  [1440, "1 giorno"],
  [10080, "7 giorni"],
] as const;

export function GuestList({
  path,
  guests,
  live,
  moderation,
  refresh,
  zone,
  today,
}: {
  path: string;
  guests: Guests;
  live: boolean;
  moderation: Moderation;
  refresh: () => void;
  zone: string;
  today: string;
}) {
  const [name, setName] = useState("");
  const [minutes, setMinutes] = useState(1440);
  const [link, setLink] = useState("");
  const { run, busy, problem, fresh, clear } = useAction(refresh);
  if (!guests.enabled && !guests.items.length) return null;

  async function invite() {
    setLink("");
    const saved = await run(() =>
      request<{ path: string }>(path + "/guests", {
        method: "POST",
        body: JSON.stringify({ label: name.trim(), minutes }),
      }),
    );
    if (!saved) return;
    setLink(new URL(saved.value.path, location.origin).href);
    setName("");
  }
  return (
    <section className="gathered">
      <h3>Ospiti esterni</h3>
      <ul className="roster">
        {guests.items.map(({ id, label, access, expires_at }) => (
          <li key={id}>
            <strong>{label}</strong>
            <span>
              {guestLabels[access]}
              {!["revoked", "expired"].includes(access) &&
                `, vale fino a ${nearDayLabel(localEventDay(expires_at, zone), today).toLowerCase()} alle ${timeLabel(expires_at, zone)}`}
            </span>
            {!["revoked", "expired"].includes(access) && (
              <div className="actions">
                {live && guests.enabled && access === "waiting" && (
                  <button
                    type="button"
                    className="button primary"
                    disabled={moderation.busy}
                    aria-label={"Fai entrare " + label}
                    onClick={() => void moderation.guest(id, "admit")}
                  >
                    Fai entrare
                  </button>
                )}
                <button
                  type="button"
                  className="button"
                  disabled={moderation.busy}
                  aria-label={"Revoca l’invito di " + label}
                  onClick={() => {
                    setLink("");
                    void moderation.guest(id, "revoke");
                  }}
                >
                  Revoca
                </button>
              </div>
            )}
          </li>
        ))}
      </ul>
      {guests.enabled && (
        <form
          className="invite"
          onSubmit={(event) => {
            event.preventDefault();
            void invite();
          }}
        >
          <label className="field">
            Nome dell’ospite
            <input
              className="input"
              value={name}
              maxLength={80}
              required
              onChange={(event) => setName(event.target.value)}
            />
          </label>
          <div className="choices" role="group" aria-label="Durata dell’invito">
            {lifetimes.map(([value, label]) => (
              <button
                key={value}
                type="button"
                aria-pressed={minutes === value}
                onClick={() => setMinutes(value)}
              >
                {label}
              </button>
            ))}
          </div>
          <div className="actions">
            <button className="button" disabled={busy || !name.trim()}>
              Crea il link
            </button>
          </div>
          {link && (
            <label className="field">
              Link da mandare all’ospite
              <input
                className="input"
                readOnly
                value={link}
                onFocus={(event) => event.target.select()}
              />
            </label>
          )}
          {fresh && <FreshSignIn confirmed={clear} />}
          <Problem>{problem}</Problem>
        </form>
      )}
    </section>
  );
}

interface Capture {
  notice: string | null;
  recording_available: boolean;
  transcription_allowed: boolean;
  host: boolean;
  consented: boolean;
  state:
    "queued" | "recording" | "stopping" | "ready" | "failed" | "expired" | null;
  transcription_state: "off" | "queued" | "ready" | "failed" | null;
  transcript: string | null;
}
const captureLabels = {
  queued: "La registrazione sta per iniziare",
  recording: "La riunione viene registrata",
  stopping: "La registrazione si sta chiudendo",
  ready: "La registrazione è pronta",
  failed: "La registrazione non è riuscita",
  expired: "La registrazione è scaduta",
};

export function useCapture(path: string | null, revision: number) {
  // The service answers 404 when it has no storage for recordings.
  const [absent, setAbsent] = useState(false);
  const capture = useResource<Capture>(
    path && !absent ? path + "/recording" : null,
    revision,
  );
  if (capture.error === 404 && !absent) setAbsent(true);
  const state = capture.data?.state;
  return {
    data: capture.data,
    refresh: capture.retry,
    /** People must know about a recording from its request to its end. */
    active: state === "queued" || state === "recording" || state === "stopping",
  };
}

export function Recording({
  path,
  capture: { data, refresh },
}: {
  path: string;
  capture: ReturnType<typeof useCapture>;
}) {
  const [transcribe, setTranscribe] = useState(false);
  const { run, busy, problem } = useAction(refresh);
  if (!data || (!data.notice && !data.state)) return null;
  const change = (action: "start" | "stop") =>
    run(
      () =>
        request(path + "/recording/actions", {
          method: "POST",
          body: JSON.stringify({
            action,
            transcription: action === "start" && transcribe,
          }),
        }),
      {
        409: "Lo stato della registrazione è cambiato. Riprova.",
        428: "Serve il consenso di tutte le persone in sala.",
      },
    );
  return (
    <section className="gathered">
      <h3>Registrazione</h3>
      {data.notice && <p className="prose">{data.notice}</p>}
      {data.state && <p role="status">{captureLabels[data.state]}.</p>}
      {data.recording_available && !data.consented && (
        <div className="actions">
          <button
            type="button"
            className="button"
            disabled={busy}
            onClick={() =>
              void run(() =>
                request(path + "/recording/consent", { method: "PUT" }),
              )
            }
          >
            {data.transcription_allowed
              ? "Acconsento a registrazione e trascrizione"
              : "Acconsento alla registrazione"}
          </button>
        </div>
      )}
      {data.host && data.recording_available && !data.state && (
        <>
          {data.transcription_allowed && (
            <label className="check">
              <input
                type="checkbox"
                checked={transcribe}
                onChange={(event) => setTranscribe(event.target.checked)}
              />
              <span>Trascrivi dopo la riunione</span>
            </label>
          )}
          <div className="actions">
            <button
              type="button"
              className="button"
              disabled={busy || !data.consented}
              onClick={() => void change("start")}
            >
              Registra
            </button>
          </div>
        </>
      )}
      {data.host && (data.state === "queued" || data.state === "recording") && (
        <div className="actions">
          <button
            type="button"
            className="button"
            disabled={busy}
            onClick={() => void change("stop")}
          >
            Ferma la registrazione
          </button>
        </div>
      )}
      {data.host && data.state === "ready" && (
        <p>
          <a
            className="link"
            href={`/api/v1/${path}/recording/download`}
            download
          >
            Scarica la registrazione
          </a>
        </p>
      )}
      {data.transcription_state === "queued" && (
        <p role="status">La trascrizione è in preparazione.</p>
      )}
      {data.transcription_state === "failed" && (
        <p>La trascrizione non è disponibile.</p>
      )}
      {data.transcript && (
        <details>
          <summary>Trascrizione</summary>
          <p className="prose">{data.transcript}</p>
        </details>
      )}
      <Problem>{problem}</Problem>
    </section>
  );
}
