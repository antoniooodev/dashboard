import { useId, useState } from "react";
import { request, type Profile } from "../../model";
import type { Language } from "../../languages";
import { type Message, msg, t } from "../../text";
import { Outdated, useDraft } from "../draft";
import { LanguageOptions } from "../language-choice";
import { ScreenLink } from "../screen-link";
import { AreaSection } from "../places";
import { Problem } from "../sheet";
import { chooseTheme, useThemeChoice, type ThemeChoice } from "../theme-choice";
import { useAction, useScreen } from "../workspace";

type Preferences = Pick<
  Profile,
  | "name"
  | "timezone"
  | "language"
  | "event_reminders"
  | "event_reminder_minutes"
  | "event_quiet_hours"
  | "task_deadline_notices"
  | "calendar_notices"
  | "task_assignment_notices"
  | "finance_notices"
>;

/**
 * Edits part of the profile. The service keeps what the form does not send,
 * and refuses a change based on an older version.
 */
export function useProfileDraft<K extends keyof Preferences>(
  keys: readonly K[],
  invalid: Message,
) {
  const { profile, refresh } = useScreen();
  const { run, busy, problem } = useAction(refresh);
  const [done, setDone] = useState(false);
  const pick = (from: Preferences) =>
    Object.fromEntries(keys.map((key) => [key, from[key]])) as Pick<
      Preferences,
      K
    >;
  const { draft, setDraft, base, dirty, outdated, adopt } = useDraft({
    revision: profile.version,
    values: pick(profile),
  });
  async function save() {
    setDone(false);
    const saved = await run(
      () =>
        request<Preferences & { version: number }>("me/profile", {
          method: "PUT",
          body: JSON.stringify({
            name: profile.name,
            timezone: profile.timezone,
            ...draft.values,
            version: base.revision,
          }),
        }),
      {
        400: invalid,
        409: msg(
          "The profile has changed elsewhere meanwhile. Nothing was saved.",
        ),
      },
    );
    if (!saved) return;
    adopt({ revision: saved.value.version, values: pick(saved.value) });
    setDone(true);
  }
  return {
    values: draft.values,
    change(values: Partial<Pick<Preferences, K>>) {
      setDone(false);
      setDraft({ ...draft, values: { ...draft.values, ...values } });
    },
    form: {
      onSubmit(event: React.FormEvent) {
        event.preventDefault();
        void save();
      },
    },
    footer: (label: string, blocked = false) => (
      <>
        <Problem>{problem}</Problem>
        {outdated && <Outdated adopt={() => adopt()} />}
        <div role="status">{done && !dirty && <p>{t("Saved.")}</p>}</div>
        <div className="actions">
          <button
            className="button primary"
            disabled={busy || !dirty || blocked || outdated}
          >
            {label}
          </button>
        </div>
      </>
    ),
  };
}

const personal = ["name", "timezone", "language"] as const;
const themes: Record<ThemeChoice, Message> = {
  system: msg("Same as the device"),
  light: msg("Light"),
  dark: msg("Dark"),
};

/** The theme belongs to the browser, so it changes at once. */
export function ThemeChoices() {
  const theme = useThemeChoice();
  return (
    <div className="choices track" role="group" aria-label={t("Theme")}>
      {(Object.keys(themes) as ThemeChoice[]).map((choice) => (
        <button
          key={choice}
          type="button"
          aria-pressed={choice === theme}
          onClick={() => chooseTheme(choice)}
        >
          {t(themes[choice])}
        </button>
      ))}
    </div>
  );
}

export function Personal() {
  const { profile } = useScreen();
  const { values, change, form, footer } = useProfileDraft(
    personal,
    msg(
      "Check the name and choose a time zone from the list, for example Europe/Rome.",
    ),
  );
  const zones = useId();
  return (
    <AreaSection
      object="profile"
      title={t("Personal data")}
      summary={t(
        "Calendar, due dates and reminders follow your time, only for you",
      )}
      cards
    >
      <form {...form}>
        <label className="field">
          {t("Name")}
          <input
            className="input"
            required
            maxLength={80}
            autoComplete="name"
            value={values.name}
            onChange={({ target }) => change({ name: target.value })}
          />
        </label>
        <label className="field">
          {t("Time zone")}
          <input
            className="input"
            required
            maxLength={80}
            autoComplete="off"
            list={zones}
            value={values.timezone}
            onChange={({ target }) => change({ timezone: target.value })}
          />
        </label>
        <datalist id={zones}>
          {["UTC", ...Intl.supportedValuesOf("timeZone")].map((zone) => (
            <option key={zone} value={zone} />
          ))}
        </datalist>
        <label className="field">
          {t("Language")}
          <select
            className="input"
            value={values.language}
            onChange={({ target }) =>
              change({ language: target.value as Language })
            }
          >
            <LanguageOptions />
          </select>
          <small>
            {t("On all your devices, and in the emails you receive.")}
          </small>
        </label>
        {footer(t("Save the data"), !values.name.trim())}
      </form>
      <section aria-labelledby="theme-title">
        <h2 id="theme-title">{t("Theme")}</h2>
        <p className="quiet">{t("It applies to this browser, right away.")}</p>
        <ThemeChoices />
      </section>
      <section aria-labelledby="account-code-title">
        <h2 id="account-code-title">{t("Your code")}</h2>
        <p className="quiet">
          {t(
            "Give it to someone who invites you as a guest in a project or entrusts you with a delegation. On its own it gives access to nothing.",
          )}
        </p>
        <AccountCode code={profile.account_id} />
        {profile.has_guest_projects && (
          <p>
            <ScreenLink className="link" href="/accessi-ospite">
              {t("Open the projects where you’re a guest")}
            </ScreenLink>
          </p>
        )}
      </section>
    </AreaSection>
  );
}

function AccountCode({ code }: { code: string }) {
  const [copied, setCopied] = useState("");
  return (
    <div className="with-button invite-form">
      <label className="field">
        {t("Account code")}
        <input
          className="input"
          readOnly
          value={code}
          onFocus={({ target }) => target.select()}
        />
      </label>
      <button
        type="button"
        className="button"
        onClick={() =>
          void navigator.clipboard.writeText(code).then(
            () => setCopied(t("Code copied.")),
            () => setCopied(t("Select the code and copy it.")),
          )
        }
      >
        {t("Copy the code")}
      </button>
      <p role="status">{copied}</p>
    </div>
  );
}
