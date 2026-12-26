import { useId, useState } from "react";
import {
  request,
  workspaceModuleLabels,
  type WorkspaceModule,
} from "../../model";
import { EmblemObject } from "../art";
import { usePages } from "../pages";
import { Face } from "../person";
import { AreaSection } from "../places";
import { FreshSignIn, Problem } from "../sheet";
import { useAction, useResource, useWorkspace } from "../workspace";
import { Confirm, freshReason, moduleObjects, SectionStatus } from "./parts";

interface Switch {
  enabled: boolean;
  revision: number;
}
/** One setting that is on or off. It asks before it changes for everybody. */
function SwitchRow({
  picture,
  name,
  state,
  detail,
  value,
  effect,
  locked = false,
  words: [on, off] = ["Attiva", "Disattiva"],
  path,
  messages,
  result = (enabled) =>
    `${name}: ${enabled ? "ora attivo" : "ora disattivato"}.`,
  done,
}: {
  picture: React.ReactNode;
  name: string;
  state: string;
  detail?: string;
  value: Switch;
  effect: string;
  locked?: boolean;
  words?: [string, string];
  path: string;
  messages?: Record<number, string>;
  result?: (enabled: boolean) => string;
  done: (message: string) => void;
}) {
  const { refresh } = useWorkspace();
  const { run, busy, problem, fresh, clear } = useAction(refresh);
  const [asking, setAsking] = useState(false);
  const action = value.enabled ? off : on;
  async function save() {
    done("");
    const saved = await run(
      () =>
        request<Switch>(path, {
          method: "PUT",
          body: JSON.stringify({
            enabled: !value.enabled,
            revision: value.revision,
          }),
        }),
      messages,
    );
    if (!saved) return;
    setAsking(false);
    done(result(saved.value.enabled));
  }
  return (
    <li data-asking={asking || undefined}>
      {picture}
      <div>
        <strong>{name}</strong>
        <span>
          {state}
          {detail && `. ${detail}`}
        </span>
      </div>
      <input
        type="checkbox"
        role="switch"
        aria-label={name}
        checked={value.enabled}
        disabled={asking || locked}
        onChange={() => {
          done("");
          setAsking(true);
        }}
      />
      {asking && (
        <Confirm
          label={`${action} ${name}?`}
          effect={effect}
          action={`${action} ${name}`}
          busy={busy}
          confirm={() => void save()}
          cancel={() => {
            clear();
            setAsking(false);
          }}
        />
      )}
      <Problem>{problem}</Problem>
      {fresh && <FreshSignIn reason={freshReason} confirmed={clear} />}
    </li>
  );
}

interface ModuleSetting extends Switch {
  module: WorkspaceModule;
  can_enable: boolean;
}
const requirements: Partial<Record<WorkspaceModule, string>> = {
  calendar: "Richiede Progetti",
  chat: "Richiede il servizio di chat",
  meetings: "Richiede Calendario e il servizio audio e video",
  storage: "Richiede uno spazio assegnato al workspace",
  tasks: "Richiede Progetti",
};
const turnedOff: Partial<Record<WorkspaceModule, string>> = {
  projects:
    "Per tutti si fermano anche Attività, Calendario e Riunioni. I dati restano.",
  calendar: "Per tutti si fermano anche le Riunioni. I dati restano.",
  storage:
    "Per tutti si fermano anche gli allegati di note e attività. I file restano.",
};
const featureSolids = {
  project_guests: "globe",
  project_dashboard_templates: "puzzle",
} as const;
const features = {
  project_guests: "Ospiti nei progetti",
  project_dashboard_templates: "Modelli di pannello dei progetti",
};

/** Modules that the reader may switch on and off for everyone. */
export function Modules() {
  const { id: workspace, revision } = useWorkspace();
  const path = `workspaces/${workspace}/admin/modules`;
  const { data, error, retry } = useResource<{ modules: ModuleSetting[] }>(
    path,
    revision,
  );
  const [done, setDone] = useState("");
  return (
    <AreaSection
      object="administration"
      title="Moduli"
      summary="Un modulo spento sparisce per tutti, ma i suoi dati restano"
    >
      <div role="status">{done && <p>{done}</p>}</div>
      {!data || error === 428 ? (
        <SectionStatus error={error} retry={retry} />
      ) : (
        <>
          <ul className="module-cards" aria-label="Moduli del workspace">
            {data.modules.map((setting) => {
              const { module, enabled, can_enable } = setting;
              const name = workspaceModuleLabels[module];
              return (
                <SwitchRow
                  key={module}
                  picture={<EmblemObject name={moduleObjects[module]} large />}
                  name={name}
                  value={setting}
                  state={
                    enabled
                      ? can_enable
                        ? "Attivo"
                        : "Sospeso"
                      : "Disattivato"
                  }
                  detail={can_enable ? undefined : requirements[module]}
                  effect={
                    enabled
                      ? (turnedOff[module] ??
                        "Nessuno potrà aprirlo finché non lo riattivi. I dati restano.")
                      : "Sarà disponibile per tutto il workspace, secondo i permessi di ciascuno."
                  }
                  locked={!enabled && !can_enable}
                  path={`${path}/${module}`}
                  messages={{
                    422: "Manca qualcosa di cui questo modulo ha bisogno.",
                  }}
                  done={setDone}
                />
              );
            })}
          </ul>
          {data.modules.some(({ module }) => module === "projects") && (
            <Features path={path + "/features"} done={setDone} />
          )}
        </>
      )}
    </AreaSection>
  );
}

function Features({
  path,
  done,
}: {
  path: string;
  done: (message: string) => void;
}) {
  const { revision } = useWorkspace();
  const { data, error, retry } = useResource<{
    features: (Switch & { feature: keyof typeof features })[];
  }>(path, revision);
  return (
    <section aria-labelledby="features-title">
      <div className="list-head">
        <h2 id="features-title">Funzioni dei progetti</h2>
      </div>
      {!data ? (
        <SectionStatus error={error} retry={retry} />
      ) : (
        <ul className="settings-list">
          {data.features.map((setting) => (
            <SwitchRow
              key={setting.feature}
              picture={<EmblemObject name={featureSolids[setting.feature]} />}
              name={features[setting.feature]}
              value={setting}
              state={setting.enabled ? "Attivo" : "Disattivato"}
              effect={
                setting.enabled
                  ? "Nessuno potrà più usarla finché non la riattivi."
                  : "Sarà disponibile nei progetti, secondo i permessi di ciascuno."
              }
              path={`${path}/${setting.feature}`}
              done={done}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

interface Publisher extends Switch {
  id: string;
  name: string;
  eligible: boolean;
}
/** Who may put events in everybody's calendar. */
export function Publishers() {
  const { id: workspace } = useWorkspace();
  const path = `workspaces/${workspace}/admin/calendar-publishers`;
  const { data, items, pager, error, retry } = usePages<
    { members: Publisher[]; next: string | null },
    Publisher
  >(path, ({ members }) => members, "after", "Mostra altre persone");
  const [done, setDone] = useState("");
  return (
    <AreaSection
      object="calendar"
      title="Eventi per tutti"
      summary="Chi può pubblicare appuntamenti nell’agenda di tutto il workspace"
    >
      <div role="status">{done && <p>{done}</p>}</div>
      {!data || error === 428 ? (
        <SectionStatus error={error} retry={retry} />
      ) : items.length ? (
        <ul className="settings-list" aria-label="Persone che puoi abilitare">
          {items.map((person) => (
            <SwitchRow
              key={person.id}
              picture={
                <Face person={{ name: person.name }} workspace={workspace} />
              }
              name={person.name}
              value={person}
              state={person.enabled ? "Può pubblicare" : "Non può pubblicare"}
              detail={person.eligible ? undefined : "Accesso non attivo"}
              effect={
                person.enabled
                  ? "Gli appuntamenti già pubblicati restano in agenda, ma non potrà più cambiarli o annullarli."
                  : "Potrà pubblicare, modificare e annullare i propri appuntamenti per tutti."
              }
              locked={!person.enabled && !person.eligible}
              words={["Abilita", "Togli il permesso a"]}
              path={`${path}/${person.id}`}
              result={(enabled) =>
                enabled
                  ? `${person.name} può pubblicare eventi per tutti.`
                  : `${person.name} non può più pubblicare eventi per tutti.`
              }
              done={setDone}
            />
          ))}
        </ul>
      ) : (
        <p role="status">Non ci sono persone che puoi abilitare.</p>
      )}
      {data && pager}
    </AreaSection>
  );
}

interface ZoneSetting {
  timezone: string;
  revision: number;
}
export function TimeZone() {
  const { id: workspace, revision } = useWorkspace();
  const path = `workspaces/${workspace}/admin/timezone`;
  const { data, error, retry } = useResource<ZoneSetting>(path, revision);
  return (
    <AreaSection
      object="globe"
      title="Fuso orario"
      summary="Vale per i nuovi appuntamenti. Quelli esistenti e l’orario di ciascuno non cambiano."
    >
      {!data || error === 428 ? (
        <SectionStatus error={error} retry={retry} />
      ) : (
        <ZoneForm path={path} setting={data} />
      )}
    </AreaSection>
  );
}

function ZoneForm({ path, setting }: { path: string; setting: ZoneSetting }) {
  const { refresh } = useWorkspace();
  const { run, busy, problem, fresh, clear } = useAction(refresh);
  const [text, setText] = useState(setting.timezone);
  const [base, setBase] = useState(setting);
  const [done, setDone] = useState(false);
  const options = useId();
  const typed = text.trim();
  // An untouched field follows the server.
  if (setting.revision > base.revision && typed === base.timezone) {
    setBase(setting);
    setText(setting.timezone);
  }
  async function save() {
    setDone(false);
    const saved = await run(
      () =>
        request<ZoneSetting>(path, {
          method: "PUT",
          body: JSON.stringify({
            timezone: typed,
            revision: setting.revision,
          }),
        }),
      {
        400: "Scegli un fuso orario dell’elenco, per esempio Europe/Rome.",
        409: "Nel frattempo qualcuno l’ha cambiato. Controlla il valore attuale e riprova.",
      },
    );
    if (!saved) return;
    setBase(saved.value);
    setText(saved.value.timezone);
    setDone(true);
  }
  return (
    <form
      className="zone-form"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <label className="field">
        Fuso orario del workspace
        <input
          className="input"
          required
          maxLength={80}
          autoComplete="off"
          list={options}
          value={text}
          onChange={({ target }) => {
            setText(target.value);
            setDone(false);
          }}
        />
      </label>
      <datalist id={options}>
        {["UTC", ...Intl.supportedValuesOf("timeZone")].map((zone) => (
          <option key={zone} value={zone} />
        ))}
      </datalist>
      {setting.timezone !== base.timezone && (
        <p>Il valore attuale è {setting.timezone}.</p>
      )}
      <Problem>{problem}</Problem>
      {fresh && <FreshSignIn reason={freshReason} confirmed={clear} />}
      {done && typed === setting.timezone && <p role="status">Salvato.</p>}
      <div className="actions">
        <button
          className="button primary"
          disabled={busy || !typed || typed === setting.timezone}
        >
          Salva il fuso orario
        </button>
      </div>
    </form>
  );
}
