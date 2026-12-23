import { useState } from "react";
import { ApiError, request, type Profile } from "./model";
import { Segmented, Switch } from "./composer-ui";

const timezones = [...new Set(["UTC", ...Intl.supportedValuesOf("timeZone")])];

type Settings = Pick<
  Profile,
  | "name"
  | "timezone"
  | "version"
  | "event_reminders"
  | "event_reminder_minutes"
  | "event_quiet_hours"
  | "task_deadline_notices"
  | "calendar_notices"
  | "task_assignment_notices"
  | "finance_notices"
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
    reminderMinutes: "Minuti di anticipo",
    quietHours: "Silenzia i promemoria in orari specifici",
    quietStart: "Inizio silenzio",
    quietEnd: "Fine silenzio",
    invalidQuiet: "Scegli orari di inizio e fine diversi.",
    deadlineNotices: "Avvisi sulle scadenze delle attività",
    calendarNotices: "Inviti e aggiornamenti del calendario",
    assignmentNotices: "Avvisi sulle assegnazioni delle attività",
    financeNotices: "Avvisi sulle richieste di rimborso",
    on: "Attivi",
    off: "Disattivati",
    updated:
      "Il profilo è cambiato. Controlla i dati aggiornati prima di salvare.",
    reload: "Impossibile aggiornare il profilo. Ricarica la pagina.",
    invalid: "Controlla i dati del profilo e riprova.",
    save: "Salva profilo",
    appearance: "Aspetto",
    timeSection: "Fuso e promemoria",
    noticesSection: "Avvisi",
    remindersHint: "Un avviso prima degli eventi a cui partecipi",
    quietHint: "Nessun promemoria nella fascia scelta",
    deadlineHint: "Il giorno della scadenza e quando è superata",
    calendarHint: "Nuovi inviti, modifiche e annullamenti",
    assignmentHint: "Quando qualcuno ti assegna un’attività",
    financeHint: "Esito delle richieste di rimborso",
    minutesUnit: "minuti prima",
  },
  en: {
    name: "Display name",
    language: "Profile language",
    avatar: "Avatar colour",
    colors: { violet: "Violet", blue: "Blue", teal: "Teal", amber: "Amber" },
    timezone: "Time zone",
    reminders: "Confirmed event reminders",
    reminderMinutes: "Minutes before the event",
    quietHours: "Mute reminders during quiet hours",
    quietStart: "Quiet hours start",
    quietEnd: "Quiet hours end",
    invalidQuiet: "Choose different start and end times.",
    deadlineNotices: "Task deadline notices",
    calendarNotices: "Calendar invitations and updates",
    assignmentNotices: "Task assignment notices",
    financeNotices: "Expense claim notices",
    on: "On",
    off: "Off",
    updated:
      "Your profile has changed. Check the latest settings before saving.",
    reload: "Could not reload your profile. Refresh the page.",
    invalid: "Check your profile settings and try again.",
    save: "Save profile",
    appearance: "Appearance",
    timeSection: "Time zone and reminders",
    noticesSection: "Notifications",
    remindersHint: "A heads-up before events you attend",
    quietHint: "No reminders during the chosen hours",
    deadlineHint: "On the due date and once it has passed",
    calendarHint: "New invitations, changes and cancellations",
    assignmentHint: "When someone assigns you a task",
    financeHint: "Outcome of your expense claims",
    minutesUnit: "minutes before",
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
    [minutes, setMinutes] = useState(
      String(profile.event_reminder_minutes ?? 15),
    ),
    [quiet, setQuiet] = useState(profile.event_quiet_hours ?? null),
    [deadlineNotices, setDeadlineNotices] = useState(
      profile.task_deadline_notices,
    ),
    [calendarNotices, setCalendarNotices] = useState(profile.calendar_notices),
    [assignmentNotices, setAssignmentNotices] = useState(
      profile.task_assignment_notices,
    ),
    [financeNotices, setFinanceNotices] = useState(profile.finance_notices),
    [version, setVersion] = useState(profile.version);
  const [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  return (
    <form
      className="settings"
      lang={uiLanguage}
      onSubmit={async (e) => {
        e.preventDefault();
        if (quiet && quiet.start === quiet.end) {
          setError(labels.invalidQuiet);
          return;
        }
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
                event_reminder_minutes: Number(minutes) || 15,
                event_quiet_hours: quiet,
                task_deadline_notices: deadlineNotices,
                calendar_notices: calendarNotices,
                task_assignment_notices: assignmentNotices,
                finance_notices: financeNotices,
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
              setMinutes(String(latest.event_reminder_minutes ?? 15));
              setQuiet(latest.event_quiet_hours ?? null);
              setDeadlineNotices(latest.task_deadline_notices);
              setCalendarNotices(latest.calendar_notices);
              setAssignmentNotices(latest.task_assignment_notices);
              setFinanceNotices(latest.finance_notices);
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
      <header className="settings-hero">
        <span className="settings-avatar">
          <ProfileAvatar name={name} color={avatarColor} />
        </span>
        <span className="settings-hero-text">
          <label>
            <span className="visually-hidden">{labels.name}</span>
            <input
              className="settings-name"
              autoFocus
              value={name}
              onChange={(e) => setName(e.target.value)}
              required
              maxLength={80}
              placeholder={labels.name}
            />
          </label>
          <small>
            {timezone} · {language === "en" ? "English" : "Italiano"}
          </small>
        </span>
      </header>
      <section className="settings-group" aria-labelledby="profile-look">
        <h3 id="profile-look">{labels.appearance}</h3>
        <div className="settings-row">
          <span>{labels.language}</span>
          <Segmented
            label={labels.language}
            name="language"
            value={language as "it" | "en"}
            options={[
              { value: "it", label: "Italiano", lang: "it" },
              { value: "en", label: "English", lang: "en" },
            ]}
            onChange={(next) => setLanguage(next)}
          />
        </div>
        <div className="settings-row">
          <span id="profile-avatar-label">{labels.avatar}</span>
          <span
            className="swatches"
            role="radiogroup"
            aria-labelledby="profile-avatar-label"
          >
            {Object.entries(labels.colors).map(([color, label]) => (
              <label key={color} className="swatch" title={label}>
                <input
                  type="radio"
                  name="avatar_color"
                  value={color}
                  aria-label={label}
                  checked={avatarColor === color}
                  onChange={() =>
                    setAvatarColor(color as Profile["avatar_color"])
                  }
                />
                <span
                  className="avatar"
                  data-color={color}
                  aria-hidden="true"
                />
              </label>
            ))}
          </span>
        </div>
      </section>
      <section className="settings-group" aria-labelledby="profile-time">
        <h3 id="profile-time">{labels.timeSection}</h3>
        <div className="settings-row">
          <label htmlFor="profile-timezone">{labels.timezone}</label>
          <input
            id="profile-timezone"
            className="settings-inline"
            list="profile-zones"
            required
            value={timezone}
            onChange={(e) => setTimezone(e.target.value)}
            maxLength={80}
          />
        </div>
        <datalist id="profile-zones">
          {timezones.map((zone) => (
            <option key={zone} value={zone} />
          ))}
        </datalist>
        <Switch
          label={labels.reminders}
          hint={labels.remindersHint}
          checked={reminders}
          onChange={setReminders}
        />
        {reminders && (
          <>
            <div className="settings-row settings-sub">
              <label htmlFor="profile-minutes">{labels.reminderMinutes}</label>
              <span className="settings-unit">
                <input
                  id="profile-minutes"
                  className="settings-inline"
                  type="number"
                  min="1"
                  max="1440"
                  required
                  value={minutes}
                  onChange={(event) => setMinutes(event.target.value)}
                />
                <span aria-hidden="true">{labels.minutesUnit}</span>
              </span>
            </div>
            <Switch
              label={labels.quietHours}
              hint={labels.quietHint}
              checked={quiet !== null}
              onChange={(on) =>
                setQuiet(on ? { start: "22:00", end: "07:00" } : null)
              }
            />
            {quiet && (
              <div className="settings-row settings-sub">
                <span>
                  {quiet.start} – {quiet.end}
                </span>
                <span className="settings-times">
                  <label>
                    <span className="visually-hidden">{labels.quietStart}</span>
                    <input
                      className="settings-inline"
                      type="time"
                      required
                      value={quiet.start}
                      onChange={(event) =>
                        setQuiet({ ...quiet, start: event.target.value })
                      }
                    />
                  </label>
                  <span aria-hidden="true">→</span>
                  <label>
                    <span className="visually-hidden">{labels.quietEnd}</span>
                    <input
                      className="settings-inline"
                      type="time"
                      required
                      value={quiet.end}
                      onChange={(event) =>
                        setQuiet({ ...quiet, end: event.target.value })
                      }
                    />
                  </label>
                </span>
              </div>
            )}
          </>
        )}
      </section>
      <section className="settings-group" aria-labelledby="profile-notices">
        <h3 id="profile-notices">{labels.noticesSection}</h3>
        <Switch
          label={labels.deadlineNotices}
          hint={labels.deadlineHint}
          checked={deadlineNotices}
          onChange={setDeadlineNotices}
        />
        <Switch
          label={labels.calendarNotices}
          hint={labels.calendarHint}
          checked={calendarNotices}
          onChange={setCalendarNotices}
        />
        <Switch
          label={labels.assignmentNotices}
          hint={labels.assignmentHint}
          checked={assignmentNotices}
          onChange={setAssignmentNotices}
        />
        <Switch
          label={labels.financeNotices}
          hint={labels.financeHint}
          checked={financeNotices}
          onChange={setFinanceNotices}
        />
      </section>
      {error && <p role="alert">{error}</p>}
      <footer className="settings-footer">
        <button className="primary" disabled={busy}>
          {labels.save}
        </button>
      </footer>
    </form>
  );
}
