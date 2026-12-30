import { useState } from "react";
import { request } from "../../model";
import { pushSupported, subscribeToPush } from "../../push-subscription";
import { type Message, msg, t } from "../../text";
import { EmblemObject } from "../art";
import { SectionStatus } from "../amministrazione/parts";
import { AreaSection } from "../places";
import { Problem } from "../sheet";
import { useAction, useResource, useWorkspace } from "../workspace";
import { useProfileDraft } from "./personal";

function Check({
  label,
  hint,
  checked,
  change,
}: {
  label: string;
  hint?: string;
  checked: boolean;
  change: (checked: boolean) => void;
}) {
  return (
    <label className="check">
      <input
        type="checkbox"
        role="switch"
        checked={checked}
        onChange={({ target }) => change(target.checked)}
      />
      <span>
        {label}
        {hint && <span className="quiet">{hint}</span>}
      </span>
    </label>
  );
}

interface Hours {
  start: string;
  end: string;
}
const night: Hours = { start: "22:00", end: "07:00" };
const sameTime = (hours: Hours | null) =>
  hours !== null && hours.start === hours.end;

function QuietHours({
  label,
  hint,
  value,
  change,
}: {
  label: string;
  hint: string;
  value: Hours | null;
  change: (value: Hours | null) => void;
}) {
  return (
    <>
      <Check
        label={label}
        hint={hint}
        checked={value !== null}
        change={(on) => change(on ? night : null)}
      />
      {value && (
        <div className="time-pair">
          <label className="field">
            {t("From::time")}
            <input
              className="input"
              type="time"
              required
              value={value.start}
              onChange={({ target }) =>
                change({ ...value, start: target.value })
              }
            />
          </label>
          <label className="field">
            {t("To::time")}
            <input
              className="input"
              type="time"
              required
              value={value.end}
              onChange={({ target }) => change({ ...value, end: target.value })}
            />
          </label>
          {sameTime(value) && (
            <p role="status">{t("Choose two different times.")}</p>
          )}
        </div>
      )}
    </>
  );
}

const noticeKeys = [
  "calendar_notices",
  "task_assignment_notices",
  "task_deadline_notices",
  "finance_notices",
  "event_reminders",
  "event_reminder_minutes",
  "event_quiet_hours",
] as const;
const leads: Record<number, Message> = {
  5: msg("5 minutes before"),
  10: msg("10 minutes before"),
  15: msg("15 minutes before"),
  30: msg("30 minutes before"),
  60: msg("1 hour before"),
  120: msg("2 hours before"),
  1440: msg("1 day before"),
};

/** What reaches the inbox, in every workspace. */
export function NoticeChoices() {
  const { values, change, form, footer } = useProfileDraft(
    noticeKeys,
    msg("Check the times and try again."),
  );
  const minutes = values.event_reminder_minutes;
  return (
    <AreaSection
      cards
      object="megaphone"
      title={t("What to receive")}
      summary={t(
        "In all your workspaces. What waits for your decision still stays in the notifications.",
      )}
    >
      <form {...form}>
        <fieldset className="part">
          <legend className="visually-hidden">{t("Alerts")}</legend>
          <Check
            label={t("Invitations and events")}
            hint={t("New invitations, changes and cancellations")}
            checked={values.calendar_notices}
            change={(calendar_notices) => change({ calendar_notices })}
          />
          <Check
            label={t("Tasks assigned to you")}
            checked={values.task_assignment_notices}
            change={(task_assignment_notices) =>
              change({ task_assignment_notices })
            }
          />
          <Check
            label={t("Due dates")}
            hint={t("On the day and once they’ve passed")}
            checked={values.task_deadline_notices}
            change={(task_deadline_notices) =>
              change({ task_deadline_notices })
            }
          />
          <Check
            label={t("Reimbursements")}
            hint={t("Requests to review and the outcome of yours")}
            checked={values.finance_notices}
            change={(finance_notices) => change({ finance_notices })}
          />
        </fieldset>
        <fieldset className="part">
          <legend>{t("Event reminders")}</legend>
          <Check
            label={t("Remind me")}
            hint={t("Only the ones you attend")}
            checked={values.event_reminders}
            change={(event_reminders) => change({ event_reminders })}
          />
          {values.event_reminders && (
            <>
              <label className="field">
                {t("When")}
                <select
                  className="input"
                  value={minutes}
                  onChange={({ target }) =>
                    change({ event_reminder_minutes: Number(target.value) })
                  }
                >
                  {!(minutes in leads) && (
                    <option value={minutes}>
                      {t("{minutes} minutes before", { minutes })}
                    </option>
                  )}
                  {Object.entries(leads).map(([value, label]) => (
                    <option key={value} value={value}>
                      {t(label)}
                    </option>
                  ))}
                </select>
              </label>
              <QuietHours
                label={t("No reminders at certain hours")}
                hint={t("For example at night")}
                value={values.event_quiet_hours}
                change={(event_quiet_hours) => change({ event_quiet_hours })}
              />
            </>
          )}
        </fieldset>
        {footer(t("Save the choices"), sameTime(values.event_quiet_hours))}
      </form>
    </AreaSection>
  );
}

export interface Delivery {
  email_available: boolean;
  verified_email: boolean;
  email_mode: "off" | "instant" | "digest";
  push_enabled: boolean;
  push_key: string | null;
  quiet_start: number | null;
  quiet_end: number | null;
  digest_at: number;
}
const clock = (minutes: number) =>
  [Math.floor(minutes / 60), minutes % 60]
    .map((part) => String(part).padStart(2, "0"))
    .join(":");
const minuteOfDay = (time: string) => {
  const [hours, minutes] = time.split(":").map(Number);
  return hours * 60 + minutes;
};

/** How the notices of one workspace leave the application. */
export function DeliveryChoices() {
  const { id: workspace, profile, revision } = useWorkspace();
  const query = "?workspace=" + workspace;
  const { data, error, retry } = useResource<Delivery>(
    "me/notifications/delivery" + query,
    revision,
  );
  const name = profile.workspaces.find(({ id }) => id === workspace)?.name;
  return (
    <AreaSection
      cards
      object="envelope"
      title={t("Email and browser")}
      summary={t(
        "It concerns only {name}. Emails and notifications say that there is an alert, without showing its content.",
        { name: name! },
      )}
    >
      {!data ? (
        <SectionStatus error={error} retry={retry} />
      ) : data.email_available || data.push_key || data.email_mode !== "off" ? (
        <>
          {data.push_key && <Push query={query} settings={data} />}
          <DeliveryForm query={query} settings={data} />
        </>
      ) : (
        <p>
          {t(
            "This workspace doesn’t send emails or browser notifications. You find the alerts here, in “Received”.",
          )}
        </p>
      )}
    </AreaSection>
  );
}

const pushPath = "me/notifications/delivery/push";
function Push({ query, settings }: { query: string; settings: Delivery }) {
  const { refresh } = useWorkspace();
  const { run, busy, problem } = useAction(refresh);
  const [done, setDone] = useState("");
  const enabled = settings.push_enabled;
  async function change() {
    setDone("");
    if (!enabled && !pushSupported()) {
      setDone(t("This browser can’t receive notifications."));
      return;
    }
    const saved = await run(async () => {
      if (enabled) {
        await request(pushPath + query, { method: "DELETE" });
        return t("Notifications turned off in this browser.");
      }
      const subscription = await subscribeToPush(settings.push_key ?? "");
      if (!subscription)
        return t(
          "The browser didn’t give permission. You can change it in its settings.",
        );
      await request(pushPath + query, {
        method: "PUT",
        body: JSON.stringify(subscription.toJSON()),
      });
      return t("Notifications are on in this browser.");
    });
    if (saved) setDone(saved.value);
  }
  return (
    <ul className="settings-list" aria-label={t("Browser")}>
      <li>
        <EmblemObject name="monitor" />
        <div>
          <strong>{t("Notifications in this browser")}</strong>
          <span>
            {enabled ? t("On::notifications") : t("Off::notifications")}
          </span>
        </div>
        <button
          type="button"
          className="button"
          disabled={busy}
          onClick={() => void change()}
        >
          {enabled ? t("Turn off") : t("Turn on")}
          <span className="visually-hidden"> {t("browser notifications")}</span>
        </button>
        <p role="status">{done}</p>
        <Problem>{problem}</Problem>
      </li>
    </ul>
  );
}

const emailModes = {
  off: msg("No emails"),
  instant: msg("One email when an alert arrives"),
  digest: msg("One summary a day"),
};
function DeliveryForm({
  query,
  settings,
}: {
  query: string;
  settings: Delivery;
}) {
  const { refresh, zone } = useWorkspace();
  const { run, busy, problem } = useAction(refresh);
  const read = (from: Delivery) => ({
    mode: from.email_mode,
    digest: clock(from.digest_at),
    quiet:
      from.quiet_start === null || from.quiet_end === null
        ? null
        : { start: clock(from.quiet_start), end: clock(from.quiet_end) },
  });
  // The last saved answer covers the time before the next refresh.
  const [saved, setSaved] = useState<Delivery | null>(null);
  const [edit, setEdit] = useState<ReturnType<typeof read> | null>(null);
  const [done, setDone] = useState(false);
  const draft = edit ?? read(saved ?? settings);
  const change = (values: Partial<typeof draft>) => {
    setDone(false);
    setEdit({ ...draft, ...values });
  };
  const deliverable = settings.email_available && settings.verified_email;
  async function save() {
    setDone(false);
    const result = await run(
      () =>
        request<Delivery>("me/notifications/delivery" + query, {
          method: "PUT",
          body: JSON.stringify({
            email_mode: draft.mode,
            quiet_start: draft.quiet && minuteOfDay(draft.quiet.start),
            quiet_end: draft.quiet && minuteOfDay(draft.quiet.end),
            digest_at: minuteOfDay(draft.digest),
          }),
        }),
      { 403: msg("Emails aren’t available for this address.") },
    );
    if (!result) return;
    setSaved(result.value);
    setEdit(null);
    setDone(true);
  }
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <label className="field">
        {t("Email")}
        <select
          className="input"
          value={draft.mode}
          onChange={({ target }) =>
            change({ mode: target.value as Delivery["email_mode"] })
          }
        >
          {Object.entries(emailModes).map(([mode, label]) => (
            <option
              key={mode}
              value={mode}
              disabled={mode !== "off" && !deliverable}
            >
              {t(label)}
            </option>
          ))}
        </select>
      </label>
      {!settings.email_available ? (
        <p className="quiet">{t("This workspace doesn’t send emails.")}</p>
      ) : (
        !settings.verified_email && (
          <p className="quiet">
            {t(
              "To receive them, you need a verified address. Verify it, then sign out and in again.",
            )}
          </p>
        )
      )}
      {draft.mode === "digest" && (
        <label className="field">
          {t("Time of the summary")}
          <input
            className="input"
            type="time"
            required
            value={draft.digest}
            onChange={({ target }) => change({ digest: target.value })}
          />
        </label>
      )}
      <QuietHours
        label={t("Don’t send at certain hours")}
        hint={t("The alerts stay in “Received”. Time in {zone}", { zone })}
        value={draft.quiet}
        change={(quiet) => change({ quiet })}
      />
      <Problem>{problem}</Problem>
      <div role="status">{done && <p>{t("Saved.")}</p>}</div>
      <div className="actions">
        <button
          className="button primary"
          disabled={busy || !edit || sameTime(draft.quiet)}
        >
          {t("Save the delivery")}
        </button>
      </div>
    </form>
  );
}
