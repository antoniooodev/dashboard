"use client";

import { useCallback, useEffect, useState } from "react";
import { ApiError, request } from "./model";

type Guest = {
  id: string;
  label: string;
  expires_at: string;
  access: "invited" | "waiting" | "admitted" | "revoked" | "expired";
};
const labels = {
  invited: "Invito creato",
  waiting: "In attesa",
  admitted: "Ammesso",
  revoked: "Revocato",
  expired: "Scaduto",
};

export function MeetingGuests({
  path,
  live,
  zone,
  expire,
}: {
  path: string;
  live: boolean;
  zone: string;
  expire: () => void;
}) {
  const [data, setData] = useState<{ enabled: boolean; items: Guest[] } | null>(
    null,
  );
  const [label, setLabel] = useState("");
  const [lifetime, setLifetime] = useState("60");
  const [link, setLink] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const endpoint = path + "/guests";
  const refresh = useCallback(
    async (signal?: AbortSignal) => {
      try {
        const current = await request<{ enabled: boolean; items: Guest[] }>(
          endpoint,
          { signal },
        );
        if (!signal?.aborted) setData(current);
      } catch (error) {
        if (
          !signal?.aborted &&
          error instanceof ApiError &&
          error.status === 401
        )
          expire();
      }
    },
    [endpoint, expire],
  );

  useEffect(() => {
    const controller = new AbortController();
    const load = () => {
      if (!document.hidden) void refresh(controller.signal);
    };
    load();
    const interval = live ? window.setInterval(load, 2500) : undefined;
    return () => {
      controller.abort();
      window.clearInterval(interval);
    };
  }, [refresh, live]);

  async function change(guest: string, action: "admit" | "revoke") {
    setBusy(true);
    setStatus("");
    try {
      await request(endpoint + "/" + guest, {
        method: "PUT",
        body: JSON.stringify({ action }),
      });
      if (action === "revoke") setLink("");
      await refresh();
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) expire();
      else setStatus("Impossibile aggiornare l’invito.");
    } finally {
      setBusy(false);
    }
  }

  if (!data || (!data.enabled && data.items.length === 0)) return null;
  return (
    <section className="card" aria-labelledby="guest-meeting-title">
      <h2 id="guest-meeting-title">Ospiti esterni</h2>
      {data.enabled && (
        <form
          onSubmit={async (event) => {
            event.preventDefault();
            setBusy(true);
            setStatus("");
            setLink("");
            try {
              const result = await request<{ path: string }>(endpoint, {
                method: "POST",
                body: JSON.stringify({ label, minutes: Number(lifetime) }),
              });
              setLink(new URL(result.path, window.location.origin).href);
              setLabel("");
              await refresh();
            } catch (error) {
              if (error instanceof ApiError && error.status === 401) expire();
              else
                setStatus(
                  error instanceof ApiError && error.status === 428
                    ? "Accedi di nuovo con l’autenticazione a più fattori per creare l’invito."
                    : "Impossibile creare l’invito.",
                );
            } finally {
              setBusy(false);
            }
          }}
        >
          <div className="toolbar">
            <label>
              Nome dell’ospite
              <input
                required
                maxLength={80}
                value={label}
                onChange={(event) => setLabel(event.target.value)}
              />
            </label>
            <label>
              Scadenza tra (minuti)
              <input
                required
                type="number"
                min={5}
                max={10080}
                value={lifetime}
                onChange={(event) => setLifetime(event.target.value)}
              />
            </label>
            <button type="submit" className="secondary" disabled={busy}>
              Crea invito ospite
            </button>
          </div>
        </form>
      )}
      {link && (
        <label>
          Link di invito
          <input
            readOnly
            value={link}
            onFocus={(event) => event.target.select()}
          />
        </label>
      )}
      <p role="status">{status}</p>
      <ul className="list">
        {data.items.map((guest) => (
          <li key={guest.id} className="agenda-row">
            <span className="row-body">
              <strong>{guest.label}</strong>
              <small>
                {labels[guest.access]} ·{" "}
                {new Intl.DateTimeFormat("it-IT", {
                  dateStyle: "short",
                  timeStyle: "short",
                  timeZone: zone,
                }).format(new Date(guest.expires_at))}
              </small>
            </span>
            <div className="toolbar">
              {live && data.enabled && guest.access === "waiting" && (
                <button
                  type="button"
                  className="secondary"
                  disabled={busy}
                  onClick={() => void change(guest.id, "admit")}
                >
                  Ammetti ospite
                </button>
              )}
              {guest.access !== "revoked" && guest.access !== "expired" && (
                <button
                  type="button"
                  className="secondary"
                  disabled={busy}
                  onClick={() => void change(guest.id, "revoke")}
                >
                  Revoca invito
                </button>
              )}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
