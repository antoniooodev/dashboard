import { useState } from "react";
import { ApiError, request, type Profile } from "./model";
type Settings = Pick<
  Profile,
  | "name"
  | "timezone"
  | "version"
  | "event_reminders"
  | "task_deadline_notices"
  | "calendar_notices"
  | "task_assignment_notices"
  | "language"
  | "avatar_color"
>;

const copy = {
  it: {
    name: "Nome visualizzato",
    language: "Lingua del profilo",
    avatar: "Colore dell’avatar",
    colors: {
      violet: "Viola",
      blue: "Blu",
      teal: "Verde acqua",
      amber: "Ambra",
    },
    timezone: "Fuso orario",
    reminders: "Promemoria degli eventi confermati",
    deadlineNotices: "Avvisi sulle scadenze delle attività",
    calendarNotices: "Inviti e aggiornamenti del calendario",
    assignmentNotices: "Avvisi sulle assegnazioni delle attività",
    on: "Attivi",
    off: "Disattivati",
    updated:
      "Il profilo è cambiato. Controlla i dati aggiornati prima di salvare.",
    reload: "Impossibile aggiornare il profilo. Ricarica la pagina.",
    invalid: "Controlla i dati del profilo e riprova.",
    save: "Salva profilo",
  },
  en: {
    name: "Display name",
    language: "Profile language",
    avatar: "Avatar colour",
    colors: { violet: "Violet", blue: "Blue", teal: "Teal", amber: "Amber" },
    timezone: "Time zone",
    reminders: "Confirmed event reminders",
    deadlineNotices: "Task deadline notices",
    calendarNotices: "Calendar invitations and updates",
    assignmentNotices: "Task assignment notices",
    on: "On",
    off: "Off",
    updated:
      "Your profile has changed. Check the latest settings before saving.",
    reload: "Could not reload your profile. Refresh the page.",
    invalid: "Check your profile settings and try again.",
    save: "Save profile",
  },
};

export function ProfileAvatar({
  name,
  color,
}: {
  name: string;
  color: Profile["avatar_color"];
}) {
  const initials = [...name.trim()].slice(0, 2).join("").toUpperCase();
  return (
    <span className="avatar" data-color={color} aria-hidden="true">
      {initials}
    </span>
  );
}

export function ProfileForm({
  profile,
  onSave,
  onExpired,
}: {
  profile: Settings;
  onSave: (profile: Settings) => void;
  onExpired: () => void;
}) {
  const uiLanguage = profile.language ?? "it";
  const labels = copy[uiLanguage];
  const [name, setName] = useState(profile.name),
    [language, setLanguage] = useState(profile.language ?? "it"),
    [avatarColor, setAvatarColor] = useState(profile.avatar_color ?? "violet"),
    [timezone, setTimezone] = useState(profile.timezone),
    [reminders, setReminders] = useState(profile.event_reminders),
    [deadlineNotices, setDeadlineNotices] = useState(
      profile.task_deadline_notices,
    ),
    [calendarNotices, setCalendarNotices] = useState(profile.calendar_notices),
    [assignmentNotices, setAssignmentNotices] = useState(
      profile.task_assignment_notices,
    ),
    [version, setVersion] = useState(profile.version);
  const [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  return (
    <form
      lang={uiLanguage}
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
                calendar_notices: calendarNotices,
                task_assignment_notices: assignmentNotices,
                language,
                avatar_color: avatarColor,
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
              setCalendarNotices(latest.calendar_notices);
              setAssignmentNotices(latest.task_assignment_notices);
              setLanguage(latest.language ?? "it");
              setAvatarColor(latest.avatar_color ?? "violet");
              setError(labels.updated);
            } catch {
              setError(labels.reload);
            }
          } else setError(labels.invalid);
        } finally {
          setBusy(false);
        }
      }}
    >
      <label>
        {labels.name}
        <input
          autoFocus
          value={name}
          onChange={(e) => setName(e.target.value)}
          required
          maxLength={80}
        />
      </label>
      <label>
        {labels.language}
        <select
          value={language}
          onChange={(e) => setLanguage(e.target.value as Profile["language"])}
        >
          <option value="it" lang="it">
            Italiano
          </option>
          <option value="en" lang="en">
            English
          </option>
        </select>
      </label>
      <label>
        {labels.avatar}
        <span className="profile-avatar-choice">
          <ProfileAvatar name={name} color={avatarColor} />
          <select
            value={avatarColor}
            onChange={(e) =>
              setAvatarColor(e.target.value as Profile["avatar_color"])
            }
          >
            {Object.entries(labels.colors).map(([color, label]) => (
              <option key={color} value={color}>
                {label}
              </option>
            ))}
          </select>
        </span>
      </label>
      <label>
        {labels.timezone}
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
        {labels.reminders}
        <select
          value={reminders ? "on" : "off"}
          onChange={(e) => setReminders(e.target.value === "on")}
        >
          <option value="on">{labels.on}</option>
          <option value="off">{labels.off}</option>
        </select>
      </label>
      <label>
        {labels.deadlineNotices}
        <select
          value={deadlineNotices ? "on" : "off"}
          onChange={(e) => setDeadlineNotices(e.target.value === "on")}
        >
          <option value="on">{labels.on}</option>
          <option value="off">{labels.off}</option>
        </select>
      </label>
      <label>
        {labels.calendarNotices}
        <select
          value={calendarNotices ? "on" : "off"}
          onChange={(e) => setCalendarNotices(e.target.value === "on")}
        >
          <option value="on">{labels.on}</option>
          <option value="off">{labels.off}</option>
        </select>
      </label>
      <label>
        {labels.assignmentNotices}
        <select
          value={assignmentNotices ? "on" : "off"}
          onChange={(e) => setAssignmentNotices(e.target.value === "on")}
        >
          <option value="on">{labels.on}</option>
          <option value="off">{labels.off}</option>
        </select>
      </label>
      {error && <p role="alert">{error}</p>}
      <footer>
        <button className="primary" disabled={busy}>
          {labels.save}
        </button>
      </footer>
    </form>
  );
}
