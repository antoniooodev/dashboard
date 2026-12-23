"use client";

import { useEffect, useRef, useState } from "react";
import {
  ApiError,
  calendarDateLabel,
  request,
  scheduleLabel,
  type CalendarEvent,
} from "./model";

type Overlap = Pick<
  CalendarEvent,
  | "id"
  | "title"
  | "event_day"
  | "last_day"
  | "starts_at"
  | "ends_at"
  | "time_zone"
>;
type Participant = {
  id: string;
  name: string;
  status: "busy" | "free" | "not_shared";
};
type ConflictResult = { events: Overlap[]; more: boolean };
type Result = ConflictResult & { availability?: Participant[] | null };
type Check = { pending: true } | { error: string } | { result: Result };

export function calendarFormRecurrence(form: FormData, frequency: string) {
  return frequency
    ? {
        frequency,
        interval: Number(form.get("repeat_interval")),
        count: Number(form.get("repeat_count")),
      }
    : undefined;
}

export function CalendarConflicts({
  workspace,
  zone,
  expire,
  frequency = "",
  eventId,
  project,
  workspaceEvent = false,
  customParticipants = false,
  participantIds,
}: {
  workspace: string;
  zone: string;
  expire: () => void;
  frequency?: string;
  eventId?: string;
  project?: string | null;
  workspaceEvent?: boolean;
  customParticipants?: boolean;
  participantIds?: string[];
}) {
  const [check, setCheck] = useState<Check | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const current = useRef<AbortController>(null);
  useEffect(() => {
    const form = button.current?.form;
    function invalidate() {
      current.current?.abort();
      current.current = null;
      setCheck(null);
    }
    form?.addEventListener("input", invalidate);
    return () => {
      form?.removeEventListener("input", invalidate);
      current.current?.abort();
    };
  }, []);

  async function checkConflicts(form: HTMLFormElement) {
    current.current?.abort();
    const controller = new AbortController();
    current.current = controller;
    setCheck({ pending: true });
    const fields = new FormData(form);
    const kind = fields.get("kind");
    const schedule =
      kind === "timed"
        ? {
            kind,
            starts_at: fields.get("starts_at"),
            ends_at: fields.get("ends_at"),
            time_zone: fields.get("time_zone"),
          }
        : {
            kind,
            event_day: fields.get("event_day"),
            last_day: fields.get("last_day"),
          };
    try {
      const path = "workspaces/" + workspace + "/calendar";
      const draft = {
        ...schedule,
        recurrence: calendarFormRecurrence(fields, frequency),
        exclude_event_id: eventId,
      };
      const availabilityPath = project
        ? path + "/projects/" + project + "/availability"
        : workspaceEvent
          ? path + "/workspace/availability"
          : null;
      const [conflicts, availability] = await Promise.all([
        request<ConflictResult>(path + "/conflicts", {
          method: "POST",
          body: JSON.stringify(draft),
          signal: controller.signal,
        }),
        availabilityPath
          ? request<Participant[]>(availabilityPath, {
              method: "POST",
              body: JSON.stringify({
                ...draft,
                participant_ids: customParticipants
                  ? fields.getAll("participant_ids")
                  : participantIds,
              }),
              signal: controller.signal,
            }).catch((error: unknown) => {
              if (error instanceof ApiError && error.status === 401)
                throw error;
              return null;
            })
          : undefined,
      ]);
      if (!controller.signal.aborted)
        setCheck({ result: { ...conflicts, availability } });
    } catch (error) {
      if (controller.signal.aborted) return;
      if (error instanceof ApiError && error.status === 401) expire();
      else
        setCheck({
          error:
            error instanceof ApiError && error.status === 400
              ? "Controlla date, orari e ripetizione prima di verificare i conflitti."
              : "Verifica dei conflitti non riuscita. Riprova.",
        });
    } finally {
      if (current.current === controller) current.current = null;
    }
  }

  return (
    <div>
      <button
        ref={button}
        type="button"
        className="secondary"
        disabled={Boolean(check && "pending" in check)}
        onClick={(event) => {
          if (event.currentTarget.form)
            void checkConflicts(event.currentTarget.form);
        }}
      >
        {check && "pending" in check
          ? "Verifica in corso…"
          : "Verifica conflitti"}
      </button>
      {check && "error" in check && (
        <p role="alert" className="error">
          {check.error}
        </p>
      )}
      {check && "result" in check && (
        <div role="status">
          {check.result.events.length > 0 ? (
            <>
              <p>Il periodo si sovrappone a questi eventi della tua Agenda.</p>
              <ul>
                {check.result.events.map((event) => (
                  <li key={event.id}>
                    {event.title} ·{" "}
                    {event.starts_at
                      ? scheduleLabel(event, zone)
                      : calendarDateLabel(event)}
                  </li>
                ))}
              </ul>
              {check.result.more && <p>Ci sono altri eventi sovrapposti.</p>}
            </>
          ) : (
            <p>Nessun conflitto con gli eventi della tua Agenda.</p>
          )}
          {check.result.availability === null && (
            <p>
              Disponibilità degli invitati non consultabile. Verifica i permessi
              sull’evento e seleziona fino a 100 invitati.
            </p>
          )}
          {check.result.availability?.length === 0 && (
            <p>Nessun altro invitato da verificare.</p>
          )}
          {check.result.availability &&
            check.result.availability.length > 0 && (
              <>
                <p>Disponibilità degli invitati</p>
                <ul>
                  {check.result.availability.map((person) => (
                    <li key={person.id}>
                      {person.name} ·{" "}
                      {person.status === "not_shared"
                        ? "Non condivisa"
                        : person.status === "free"
                          ? "Libero"
                          : frequency
                            ? "Occupato in almeno un’occorrenza"
                            : "Occupato"}
                    </li>
                  ))}
                </ul>
              </>
            )}
        </div>
      )}
    </div>
  );
}
