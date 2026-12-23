"use client";

import { useCallback, useEffect, useState } from "react";
import { ApiError, request } from "./model";

type Capture = {
  notice: string | null;
  recording_available: boolean;
  transcription_allowed: boolean;
  host: boolean;
  consented: boolean;
  state:
    "queued" | "recording" | "stopping" | "ready" | "failed" | "expired" | null;
  transcription_state: "off" | "queued" | "ready" | "failed" | null;
  transcript: string | null;
};

const stateLabels = {
  queued: "Avvio della registrazione",
  recording: "Registrazione in corso",
  stopping: "Chiusura della registrazione",
  ready: "Registrazione disponibile",
  failed: "Registrazione non riuscita",
  expired: "Registrazione scaduta",
};

export function MeetingRecording({
  path,
  live,
  expire,
  activeChanged,
}: {
  path: string;
  live: boolean;
  expire: () => void;
  activeChanged: (active: boolean) => void;
}) {
  const [capture, setCapture] = useState<Capture | null>(null);
  const [busy, setBusy] = useState(false);
  const [transcribe, setTranscribe] = useState(false);
  const [error, setError] = useState("");
  const endpoint = path + "/recording";

  const load = useCallback(
    async (signal?: AbortSignal) => {
      try {
        const current = await request<Capture>(endpoint, { signal });
        if (signal?.aborted) return;
        setCapture(current);
        activeChanged(
          current.state === "queued" ||
            current.state === "recording" ||
            current.state === "stopping",
        );
      } catch (reason) {
        if (signal?.aborted) return;
        if (reason instanceof ApiError && reason.status === 401) expire();
      }
    },
    [endpoint, expire, activeChanged],
  );

  useEffect(() => {
    const controller = new AbortController();
    const update = () => {
      if (!document.hidden) void load(controller.signal);
    };
    update();
    const interval = window.setInterval(update, live ? 2500 : 5000);
    return () => {
      controller.abort();
      window.clearInterval(interval);
      activeChanged(false);
    };
  }, [load, live, activeChanged]);

  async function change(action: "consent" | "start" | "stop") {
    setBusy(true);
    setError("");
    try {
      await request(
        endpoint + (action === "consent" ? "/consent" : "/actions"),
        {
          method: action === "consent" ? "PUT" : "POST",
          body:
            action === "consent"
              ? undefined
              : JSON.stringify({
                  action,
                  transcription: action === "start" && transcribe,
                }),
        },
      );
      await load();
    } catch (reason) {
      if (reason instanceof ApiError && reason.status === 401) expire();
      else
        setError(
          reason instanceof ApiError && reason.status === 409
            ? "La registrazione richiede il consenso dei partecipanti ammessi e una policy attiva."
            : "Impossibile aggiornare la registrazione.",
        );
    } finally {
      setBusy(false);
    }
  }

  if (!capture || (!capture.notice && !capture.state)) return null;
  return (
    <section className="card" aria-labelledby="meeting-recording-title">
      <h2 id="meeting-recording-title">Registrazione</h2>
      {capture.notice && <p className="meeting-agenda">{capture.notice}</p>}
      {capture.state && <p role="status">{stateLabels[capture.state]}</p>}
      {capture.recording_available && !capture.consented && (
        <button
          type="button"
          className="secondary"
          disabled={busy}
          onClick={() => void change("consent")}
        >
          {capture.transcription_allowed
            ? "Acconsento a registrazione e trascrizione"
            : "Acconsento alla registrazione"}
        </button>
      )}
      {capture.host && capture.recording_available && !capture.state && (
        <div className="toolbar">
          {capture.transcription_allowed && (
            <label>
              <input
                type="checkbox"
                checked={transcribe}
                onChange={(event) => setTranscribe(event.target.checked)}
              />
              Trascrivi dopo la riunione
            </label>
          )}
          <button
            type="button"
            className="secondary"
            disabled={busy || !capture.consented}
            onClick={() => void change("start")}
          >
            Avvia registrazione
          </button>
        </div>
      )}
      {capture.host &&
        (capture.state === "queued" || capture.state === "recording") && (
          <button
            type="button"
            className="secondary"
            disabled={busy}
            onClick={() => void change("stop")}
          >
            Ferma registrazione
          </button>
        )}
      {capture.host && capture.state === "ready" && (
        <a href={"/api/v1/" + endpoint + "/download"}>Scarica registrazione</a>
      )}
      {capture.transcription_state === "queued" && (
        <p role="status">Trascrizione in attesa</p>
      )}
      {capture.transcription_state === "failed" && (
        <p role="status">Trascrizione non disponibile.</p>
      )}
      {capture.transcript && (
        <>
          <h3>Trascrizione</h3>
          <p className="meeting-agenda">{capture.transcript}</p>
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
