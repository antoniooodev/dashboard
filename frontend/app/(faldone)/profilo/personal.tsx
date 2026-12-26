import { useId, useState } from "react";
import { request, type Profile } from "../../model";
import { Outdated, useDraft } from "../draft";
import { ScreenLink } from "../screen-link";
import { AreaSection } from "../places";
import { Problem } from "../sheet";
import { chooseTheme, useThemeChoice, type ThemeChoice } from "../theme-choice";
import { useAction, useScreen } from "../workspace";

type Preferences = Pick<
  Profile,
  | "name"
  | "timezone"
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
  invalid: string,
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
        409: "Nel frattempo il profilo è cambiato da un’altra parte. Non ho salvato.",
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
        <div role="status">{done && !dirty && <p>Salvato.</p>}</div>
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

const personal = ["name", "timezone"] as const;
const themes: Record<ThemeChoice, string> = {
  system: "Come il dispositivo",
  light: "Chiaro",
  dark: "Scuro",
};

export function Personal() {
  const { profile } = useScreen();
  const { values, change, form, footer } = useProfileDraft(
    personal,
    "Controlla il nome e scegli un fuso orario dell’elenco, per esempio Europe/Rome.",
  );
  const theme = useThemeChoice();
  const zones = useId();
  return (
    <AreaSection
      object="profile"
      title="Dati personali"
      summary="Agenda, scadenze e promemoria seguono il tuo orario, solo per te"
    >
      <form {...form}>
        <label className="field">
          Nome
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
          Fuso orario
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
        {footer("Salva i dati", !values.name.trim())}
      </form>
      <section aria-labelledby="theme-title">
        <h2 id="theme-title">Tema</h2>
        <p className="quiet">Vale per questo browser, da subito.</p>
        <div
          className="choices track"
          role="group"
          aria-labelledby="theme-title"
        >
          {(Object.keys(themes) as ThemeChoice[]).map((choice) => (
            <button
              key={choice}
              type="button"
              aria-pressed={choice === theme}
              onClick={() => chooseTheme(choice)}
            >
              {themes[choice]}
            </button>
          ))}
        </div>
      </section>
      <section aria-labelledby="account-code-title">
        <h2 id="account-code-title">Il tuo codice</h2>
        <p className="quiet">
          Comunicalo a chi ti invita come ospite in un progetto o ti affida una
          delega. Da solo non dà accesso a niente.
        </p>
        <AccountCode code={profile.account_id} />
        {profile.has_guest_projects && (
          <p>
            <ScreenLink className="link" href="/accessi-ospite">
              Apri i progetti in cui sei ospite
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
        Codice dell’account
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
            () => setCopied("Codice copiato."),
            () => setCopied("Seleziona il codice e copialo."),
          )
        }
      >
        Copia il codice
      </button>
      <p role="status">{copied}</p>
    </div>
  );
}
