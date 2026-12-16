import { useEffect, useState } from "react";
import { ApiError, request } from "./model";

type Preferences = {
  email_available: boolean;
  verified_email: boolean;
  email_mode: "off" | "instant" | "digest";
  push_enabled: boolean;
  push_key: string | null;
  quiet_start: number | null;
  quiet_end: number | null;
  digest_at: number;
};

function time(minutes: number) {
  return (
    String(Math.floor(minutes / 60)).padStart(2, "0") +
    ":" +
    String(minutes % 60).padStart(2, "0")
  );
}

function minute(value: string) {
  const [hours, minutes] = value.split(":").map(Number);
  return hours * 60 + minutes;
}

export function NotificationDeliverySettings({
  workspace,
  zone,
  expire,
}: {
  workspace: string;
  zone: string;
  expire: () => void;
}) {
  const suffix = "?workspace=" + encodeURIComponent(workspace);
  const base = "me/notifications/delivery";
  const [preferences, setPreferences] = useState<Preferences | null>(null);
  const [quiet, setQuiet] = useState(false);
  const [mode, setMode] = useState<Preferences["email_mode"]>("off");
  const [start, setStart] = useState("22:00");
  const [end, setEnd] = useState("07:00");
  const [digest, setDigest] = useState("08:00");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    void request<Preferences>(base + suffix, {
      signal: controller.signal,
    }).then(
      (settings) => {
        if (controller.signal.aborted) return;
        setPreferences(settings);
        setMode(settings.email_mode);
        setQuiet(settings.quiet_start !== null);
        setStart(time(settings.quiet_start ?? 1320));
        setEnd(time(settings.quiet_end ?? 420));
        setDigest(time(settings.digest_at));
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
  }, [suffix, expire]);

  async function save() {
    setBusy(true);
    setMessage("");
    try {
      const current = await request<Preferences>(base + suffix, {
        method: "PUT",
        body: JSON.stringify({
          email_mode: mode,
          quiet_start: quiet ? minute(start) : null,
          quiet_end: quiet ? minute(end) : null,
          digest_at: minute(digest),
        }),
      });
      setPreferences(current);
      setMessage("Preferenze salvate.");
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) expire();
      else setMessage("Impossibile salvare le preferenze.");
    } finally {
      setBusy(false);
    }
  }

  async function togglePush() {
    if (!preferences?.push_key) return;
    if (!(
      "serviceWorker" in navigator &&
      "PushManager" in window &&
      "Notification" in window
    )) {
      setMessage("Le notifiche push non sono disponibili in questo browser.");
      return;
    }
    setBusy(true);
    setMessage("");
    const path = base + "/push" + suffix;
    try {
      if (preferences.push_enabled) {
        await request(path, { method: "DELETE" });
        setPreferences({ ...preferences, push_enabled: false });
        setMessage("Notifiche push disattivate per questo workspace.");
        return;
      }
      if ((await Notification.requestPermission()) !== "granted") {
        setMessage("Il browser non ha autorizzato le notifiche.");
        return;
      }
      await navigator.serviceWorker.register("/notification-worker.js", {
        updateViaCache: "none",
      });
      const registration = await navigator.serviceWorker.ready;
      const key = preferences.push_key
        .replaceAll("-", "+")
        .replaceAll("_", "/");
      const applicationServerKey = Uint8Array.from(atob(key), (character) =>
        character.charCodeAt(0),
      );
      let subscription = await registration.pushManager.getSubscription();
      const existingKey = subscription?.options.applicationServerKey;
      if (
        existingKey &&
        new Uint8Array(existingKey).some(
          (byte, i) => byte !== applicationServerKey[i],
        )
      ) {
        await subscription?.unsubscribe();
        subscription = null;
      }
      subscription ??= await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey,
      });
      const updated = await request<Preferences>(path, {
        method: "PUT",
        body: JSON.stringify(subscription.toJSON()),
      });
      setPreferences(updated);
      setMessage("Notifiche push attive in questo browser.");
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) expire();
      else setMessage("Impossibile aggiornare le notifiche push.");
    } finally {
      setBusy(false);
    }
  }

  if (!preferences) return null;
  return (
    <details className="attachments">
      <summary>Preferenze di consegna</summary>
      <form
        className="list"
        onSubmit={(event) => {
          event.preventDefault();
          if (quiet && start === end) {
            setMessage("Scegli orari di inizio e fine diversi.");
            return;
          }
          void save();
        }}
      >
        <label>
          Email
          <select
            value={mode}
            disabled={busy || (!preferences.email_available && mode === "off")}
            onChange={(event) =>
              setMode(event.target.value as Preferences["email_mode"])
            }
          >
            <option value="off">Disattivate</option>
            <option
              value="instant"
              disabled={
                !preferences.email_available || !preferences.verified_email
              }
            >
              Nuovi avvisi
            </option>
            <option
              value="digest"
              disabled={
                !preferences.email_available || !preferences.verified_email
              }
            >
              Riepilogo giornaliero
            </option>
          </select>
        </label>
        {preferences.email_available && !preferences.verified_email && (
          <p>
            Accedi con un indirizzo email verificato per attivare la consegna.
          </p>
        )}
        {mode === "digest" && (
          <label>
            Orario del riepilogo
            <input
              type="time"
              required
              value={digest}
              onChange={(event) => setDigest(event.target.value)}
            />
          </label>
        )}
        <label>
          <input
            type="checkbox"
            checked={quiet}
            onChange={(event) => setQuiet(event.target.checked)}
          />
          Orario di silenzio
        </label>
        {quiet && (
          <>
            <label>
              Inizio{" "}
              <input
                type="time"
                required
                value={start}
                onChange={(event) => setStart(event.target.value)}
              />
            </label>
            <label>
              Fine{" "}
              <input
                type="time"
                required
                value={end}
                onChange={(event) => setEnd(event.target.value)}
              />
            </label>
          </>
        )}
        {(quiet || mode === "digest") && <p>Fuso orario del profilo {zone}</p>}
        <div className="action-row">
          <button type="submit" className="secondary" disabled={busy}>
            Salva preferenze
          </button>
          {preferences.push_key && (
            <button
              type="button"
              className="secondary"
              disabled={busy}
              onClick={() => void togglePush()}
            >
              {preferences.push_enabled
                ? "Disattiva push in questo browser"
                : "Attiva push in questo browser"}
            </button>
          )}
        </div>
      </form>
      <p role="status">{message}</p>
    </details>
  );
}
