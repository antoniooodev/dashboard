"use client";

import { useEffect, useState } from "react";
import { ApiError, request } from "./model";

type Room = {
  id: string;
  title: string;
  host: boolean;
  meeting_id: string | null;
};
type RoomsProps = {
  workspace: string;
  open: (id: string) => void;
  expire: () => void;
};
const endpoint = (workspace: string) =>
  "workspaces/" + workspace + "/meeting-rooms";

export function PermanentMeetingRooms({ workspace, open, expire }: RoomsProps) {
  const [rooms, setRooms] = useState<Room[]>([]);
  useEffect(() => {
    const controller = new AbortController();
    void request<{ items: Room[] }>(endpoint(workspace), {
      signal: controller.signal,
    }).then(
      ({ items }) => {
        if (!controller.signal.aborted) setRooms(items);
      },
      (error) => {
        if (
          !controller.signal.aborted &&
          error instanceof ApiError &&
          error.status === 401
        )
          expire();
      },
    );
    return () => controller.abort();
  }, [workspace, expire]);

  if (!rooms.length) return null;
  return (
    <section className="card">
      <h2>Sale permanenti</h2>
      <ul className="list">
        {rooms.map(({ id, title }) => (
          <li key={id}>
            <button
              type="button"
              className="agenda-row"
              onClick={() => open("room:" + id)}
            >
              {title}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function PermanentMeetingRoom({
  workspace,
  open,
  expire,
  room,
}: RoomsProps & { room: string }) {
  const [detail, setDetail] = useState<Room | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const path = endpoint(workspace) + "/" + room;
  useEffect(() => {
    const controller = new AbortController();
    const refresh = () => {
      if (document.hidden) return;
      void request<Room>(path, { signal: controller.signal }).then(
        (result) => {
          if (!controller.signal.aborted) setDetail(result);
        },
        (failure) => {
          if (controller.signal.aborted) return;
          setDetail(null);
          if (failure instanceof ApiError && failure.status === 401) expire();
          else setError("Sala non disponibile.");
        },
      );
    };
    refresh();
    const interval = window.setInterval(refresh, 4000);
    return () => {
      controller.abort();
      window.clearInterval(interval);
    };
  }, [path, expire]);

  return (
    <section className="card">
      <button type="button" className="secondary" onClick={() => open("")}>
        Tutte le riunioni
      </button>
      {detail && (
        <>
          <h2>{detail.title}</h2>
          {detail.meeting_id ? (
            <button
              type="button"
              className="primary"
              onClick={() => open(detail.meeting_id ?? "")}
            >
              Apri riunione in corso
            </button>
          ) : detail.host ? (
            <button
              type="button"
              className="primary"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                setError("");
                try {
                  const session = await request<{ meeting_id: string }>(
                    path + "/open",
                    { method: "POST" },
                  );
                  open(session.meeting_id);
                } catch (failure) {
                  if (failure instanceof ApiError && failure.status === 401)
                    expire();
                  else setError("Impossibile avviare la sala.");
                } finally {
                  setBusy(false);
                }
              }}
            >
              Avvia riunione nella sala
            </button>
          ) : (
            <p role="status">Attendi l’avvio della riunione.</p>
          )}
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}

export function CreatePermanentMeetingRoom({
  workspace,
  meeting,
  expire,
}: {
  workspace: string;
  meeting: string;
  expire: () => void;
}) {
  const [link, setLink] = useState("");
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <div className="toolbar">
      <button
        type="button"
        className="secondary"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          setStatus("");
          try {
            const { id } = await request<{ id: string }>(
              endpoint(workspace) + "/from/" + meeting,
              { method: "POST" },
            );
            setLink(
              new URL(
                "/?" + new URLSearchParams({ w: workspace, meeting_room: id }),
                window.location.origin,
              ).href,
            );
          } catch (error) {
            if (error instanceof ApiError && error.status === 401) expire();
            else setStatus("Impossibile creare la sala permanente.");
          } finally {
            setBusy(false);
          }
        }}
      >
        Crea sala permanente
      </button>
      {link && (
        <label>
          Link della sala permanente
          <input
            type="url"
            readOnly
            value={link}
            onFocus={(event) => event.target.select()}
          />
        </label>
      )}
      {status && <p role="status">{status}</p>}
    </div>
  );
}
