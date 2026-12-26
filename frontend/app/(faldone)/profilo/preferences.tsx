import { useState } from "react";
import { request } from "../../model";
import { pushSupported, subscribeToPush } from "../../push-subscription";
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
            Dalle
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
            Alle
            <input
              className="input"
              type="time"
              required
              value={value.end}
              onChange={({ target }) => change({ ...value, end: target.value })}
            />
          </label>
          {sameTime(value) && (
            <p role="status">Scegli due orari diversi tra loro.</p>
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
const leads: Record<number, string> = {
  5: "5 minuti prima",
  10: "10 minuti prima",
  15: "15 minuti prima",
  30: "30 minuti prima",
  60: "1 ora prima",
  120: "2 ore prima",
  1440: "1 giorno prima",
};

/** What reaches the inbox, in every workspace. */
export function NoticeChoices() {
  const { values, change, form, footer } = useProfileDraft(
    noticeKeys,
    "Controlla gli orari e riprova.",
  );
  const minutes = values.event_reminder_minutes;
  return (
    <AreaSection
      object="megaphone"
      title="Che cosa ricevere"
      summary="In tutti i tuoi workspace. Quello che aspetta una tua decisione resta comunque in «Tocca a te»."
    >
      <form {...form}>
        <fieldset className="part">
          <legend className="visually-hidden">Avvisi</legend>
          <Check
            label="Inviti e appuntamenti"
            hint="Inviti nuovi, modifiche e annullamenti"
            checked={values.calendar_notices}
            change={(calendar_notices) => change({ calendar_notices })}
          />
          <Check
            label="Attività che ti assegnano"
            checked={values.task_assignment_notices}
            change={(task_assignment_notices) =>
              change({ task_assignment_notices })
            }
          />
          <Check
            label="Scadenze"
            hint="Il giorno stesso e quando sono passate"
            checked={values.task_deadline_notices}
            change={(task_deadline_notices) =>
              change({ task_deadline_notices })
            }
          />
          <Check
            label="Rimborsi"
            hint="Richieste da esaminare ed esito delle tue"
            checked={values.finance_notices}
            change={(finance_notices) => change({ finance_notices })}
          />
        </fieldset>
        <fieldset className="part">
          <legend>Promemoria degli appuntamenti</legend>
          <Check
            label="Ricordameli"
            hint="Solo quelli a cui partecipi"
            checked={values.event_reminders}
            change={(event_reminders) => change({ event_reminders })}
          />
          {values.event_reminders && (
            <>
              <label className="field">
                Quando
                <select
                  className="input"
                  value={minutes}
                  onChange={({ target }) =>
                    change({ event_reminder_minutes: Number(target.value) })
                  }
                >
                  {!(minutes in leads) && (
                    <option value={minutes}>{minutes} minuti prima</option>
                  )}
                  {Object.entries(leads).map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
              <QuietHours
                label="Niente promemoria in certe ore"
                hint="Per esempio di notte"
                value={values.event_quiet_hours}
                change={(event_quiet_hours) => change({ event_quiet_hours })}
              />
            </>
          )}
        </fieldset>
        {footer("Salva le scelte", sameTime(values.event_quiet_hours))}
      </form>
    </AreaSection>
  );
}

interface Delivery {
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
      object="envelope"
      title="Email e browser"
      summary={`Riguarda solo ${name}. Email e notifiche dicono che c’è un avviso, senza mostrarne il contenuto.`}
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
          Questo workspace non invia email né notifiche del browser. Trovi gli
          avvisi qui, in «Ricevuti».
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
      setDone("Questo browser non può ricevere notifiche.");
      return;
    }
    const saved = await run(async () => {
      if (enabled) {
        await request(pushPath + query, { method: "DELETE" });
        return "Notifiche disattivate in questo browser.";
      }
      const subscription = await subscribeToPush(settings.push_key ?? "");
      if (!subscription)
        return "Il browser non ha dato il permesso. Puoi cambiarlo nelle sue impostazioni.";
      await request(pushPath + query, {
        method: "PUT",
        body: JSON.stringify(subscription.toJSON()),
      });
      return "Notifiche attive in questo browser.";
    });
    if (saved) setDone(saved.value);
  }
  return (
    <ul className="settings-list" aria-label="Browser">
      <li>
        <EmblemObject name="monitor" />
        <div>
          <strong>Notifiche in questo browser</strong>
          <span>{enabled ? "Attive" : "Non attive"}</span>
        </div>
        <button
          type="button"
          className="button"
          disabled={busy}
          onClick={() => void change()}
        >
          {enabled ? "Disattiva" : "Attiva"}
          <span className="visually-hidden"> le notifiche del browser</span>
        </button>
        <p role="status">{done}</p>
        <Problem>{problem}</Problem>
      </li>
    </ul>
  );
}

const emailModes = {
  off: "Nessuna email",
  instant: "Una email quando arriva un avviso",
  digest: "Un riepilogo al giorno",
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
      { 403: "Le email non sono disponibili per questo indirizzo." },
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
        Email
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
              {label}
            </option>
          ))}
        </select>
      </label>
      {!settings.email_available ? (
        <p className="quiet">Questo workspace non invia email.</p>
      ) : (
        !settings.verified_email && (
          <p className="quiet">
            Per riceverle serve un indirizzo verificato. Verificalo, poi esci e
            rientra.
          </p>
        )
      )}
      {draft.mode === "digest" && (
        <label className="field">
          Ora del riepilogo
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
        label="Non inviare in certe ore"
        hint={`Gli avvisi restano in «Ricevuti». Ora di ${zone}`}
        value={draft.quiet}
        change={(quiet) => change({ quiet })}
      />
      <Problem>{problem}</Problem>
      <div role="status">{done && <p>Salvato.</p>}</div>
      <div className="actions">
        <button
          className="button primary"
          disabled={busy || !edit || sameTime(draft.quiet)}
        >
          Salva l’invio
        </button>
      </div>
    </form>
  );
}
