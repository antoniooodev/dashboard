import { useState } from "react";
import { ApiError, request, type Profile } from "./model";
type Settings = Pick<
  Profile,
  "name" | "timezone" | "version" | "event_reminders" | "task_deadline_notices"
>;
export function ProfileForm({
  profile,
  onSave,
  onExpired,
}: {
  profile: Settings;
  onSave: (profile: Settings) => void;
  onExpired: () => void;
}) {
  const [name, setName] = useState(profile.name),
    [timezone, setTimezone] = useState(profile.timezone),
    [reminders, setReminders] = useState(profile.event_reminders),
    [deadlineNotices, setDeadlineNotices] = useState(
      profile.task_deadline_notices,
    ),
    [version, setVersion] = useState(profile.version);
  const [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  return (
    <form
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setError("");
        try {
          onSave(
            await request<Settings>("me/profile", {
              method: "PUT",
              body: JSON.stringify({
                name,
                timezone,
                version,
                event_reminders: reminders,
                task_deadline_notices: deadlineNotices,
              }),
            }),
          );
        } catch (e) {
          if (e instanceof ApiError && e.status === 401) onExpired();
          else if (e instanceof ApiError && e.status === 409) {
            try {
              const latest = await request<Profile>("me");
              setName(latest.name);
              setTimezone(latest.timezone);
              setVersion(latest.version);
              setReminders(latest.event_reminders);
              setDeadlineNotices(latest.task_deadline_notices);
              setError(
                "Il profilo è cambiato. Controlla i dati aggiornati prima di salvare.",
              );
            } catch {
              setError(
                "Impossibile aggiornare il profilo. Ricarica la pagina.",
              );
            }
          } else setError("Controlla nome e fuso orario e riprova.");
        } finally {
          setBusy(false);
        }
      }}
    >
      <label>
        Nome visualizzato
        <input
          autoFocus
          value={name}
          onChange={(e) => setName(e.target.value)}
          required
          maxLength={80}
        />
      </label>
      <label>
        Fuso orario
        <input
          list="profile-zones"
          required
          value={timezone}
          onChange={(e) => setTimezone(e.target.value)}
          maxLength={80}
        />
      </label>
      <datalist id="profile-zones">
        {["UTC", ...Intl.supportedValuesOf("timeZone")].map((zone) => (
          <option key={zone} value={zone} />
        ))}
      </datalist>
      <label>
        Promemoria degli eventi confermati
        <select
          value={reminders ? "on" : "off"}
          onChange={(e) => setReminders(e.target.value === "on")}
        >
          <option value="on">Attivi</option>
          <option value="off">Disattivati</option>
        </select>
      </label>
      <label>
        Avvisi sulle scadenze delle attività
        <select
          value={deadlineNotices ? "on" : "off"}
          onChange={(e) => setDeadlineNotices(e.target.value === "on")}
        >
          <option value="on">Attivi</option>
          <option value="off">Disattivati</option>
        </select>
      </label>
      {error && <p role="alert">{error}</p>}
      <footer>
        <button className="primary" disabled={busy}>
          Salva profilo
        </button>
      </footer>
    </form>
  );
}
