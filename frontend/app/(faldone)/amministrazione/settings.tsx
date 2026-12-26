import { useId, useState } from "react";
import {
  request,
  workspaceModuleLabels,
  type WorkspaceModule,
} from "../../model";
import { type Message, msg, t } from "../../text";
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
  words: [on, off] = [t("Turn on"), t("Turn off")],
  path,
  messages,
  result = (enabled) => `${name}: ${enabled ? t("now on") : t("now off")}.`,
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
  messages?: Record<number, Message>;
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
          label={t("{action} {name}?", { action, name })}
          effect={effect}
          action={t("{action} {name}", { action, name })}
          busy={busy}
          confirm={() => void save()}
          cancel={() => {
            clear();
            setAsking(false);
          }}
        />
      )}
      <Problem>{problem}</Problem>
      {fresh && <FreshSignIn reason={t(freshReason)} confirmed={clear} />}
    </li>
  );
}

interface ModuleSetting extends Switch {
  module: WorkspaceModule;
  can_enable: boolean;
}
const requirements: Partial<Record<WorkspaceModule, Message>> = {
  calendar: msg("Needs Projects"),
  chat: msg("Needs the chat service"),
  meetings: msg("Needs Calendar and the audio and video service"),
  storage: msg("Needs space assigned to the workspace"),
  tasks: msg("Needs Projects"),
};
const turnedOff: Partial<Record<WorkspaceModule, Message>> = {
  projects: msg(
    "Tasks, Calendar and Meetings also stop for everyone. The data stays.",
  ),
  calendar: msg("Meetings also stop for everyone. The data stays."),
  storage: msg(
    "Attachments of notes and tasks also stop for everyone. The files stay.",
  ),
};
const featureSolids = {
  project_guests: "globe",
  project_dashboard_templates: "puzzle",
} as const;
const features = {
  project_guests: msg("Guests in projects"),
  project_dashboard_templates: msg("Project dashboard templates"),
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
      title={t("Modules")}
      summary={t(
        "A module that is off disappears for everyone, but its data stays",
      )}
    >
      <div role="status">{done && <p>{done}</p>}</div>
      {!data || error === 428 ? (
        <SectionStatus error={error} retry={retry} />
      ) : (
        <>
          <ul className="module-cards" aria-label={t("Workspace modules")}>
            {data.modules.map((setting) => {
              const { module, enabled, can_enable } = setting;
              const name = workspaceModuleLabels[module];
              return (
                <SwitchRow
                  key={module}
                  picture={<EmblemObject name={moduleObjects[module]} large />}
                  name={t(name)}
                  value={setting}
                  state={
                    enabled
                      ? can_enable
                        ? t("Active")
                        : t("Suspended")
                      : t("Off::module")
                  }
                  detail={
                    can_enable || !requirements[module]
                      ? undefined
                      : t(requirements[module])
                  }
                  effect={
                    enabled
                      ? t(
                          turnedOff[module] ??
                            msg(
                              "No one can open it until you turn it on again. The data stays.",
                            ),
                        )
                      : t(
                          "It will be available to the whole workspace, according to everyone’s permissions.",
                        )
                  }
                  locked={!enabled && !can_enable}
                  path={`${path}/${module}`}
                  messages={{
                    422: msg("Something that this module needs is missing."),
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
        <h2 id="features-title">{t("Project features")}</h2>
      </div>
      {!data ? (
        <SectionStatus error={error} retry={retry} />
      ) : (
        <ul className="settings-list">
          {data.features.map((setting) => (
            <SwitchRow
              key={setting.feature}
              picture={<EmblemObject name={featureSolids[setting.feature]} />}
              name={t(features[setting.feature])}
              value={setting}
              state={setting.enabled ? t("Active") : t("Off::module")}
              effect={
                setting.enabled
                  ? t("No one can use it until you turn it on again.")
                  : t(
                      "It will be available in projects, according to everyone’s permissions.",
                    )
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
  >(path, ({ members }) => members, "after", t("Show more people"));
  const [done, setDone] = useState("");
  return (
    <AreaSection
      object="calendar"
      title={t("Events for everyone")}
      summary={t(
        "Who can publish events in the calendar of the whole workspace",
      )}
    >
      <div role="status">{done && <p>{done}</p>}</div>
      {!data || error === 428 ? (
        <SectionStatus error={error} retry={retry} />
      ) : items.length ? (
        <ul className="settings-list" aria-label={t("People you can allow")}>
          {items.map((person) => (
            <SwitchRow
              key={person.id}
              picture={
                <Face person={{ name: person.name }} workspace={workspace} />
              }
              name={person.name}
              value={person}
              state={person.enabled ? t("Can publish") : t("Can’t publish")}
              detail={person.eligible ? undefined : t("Access not active")}
              effect={
                person.enabled
                  ? t(
                      "Published events stay in the calendar, but this person can no longer change or cancel them.",
                    )
                  : t(
                      "They can publish, change and cancel their own events for everyone.",
                    )
              }
              locked={!person.enabled && !person.eligible}
              words={[t("Allow"), t("Remove the permission from")]}
              path={`${path}/${person.id}`}
              result={(enabled) =>
                enabled
                  ? t("{name} can publish events for everyone.", {
                      name: person.name,
                    })
                  : t("{name} can no longer publish events for everyone.", {
                      name: person.name,
                    })
              }
              done={setDone}
            />
          ))}
        </ul>
      ) : (
        <p role="status">{t("There is no one you can allow.")}</p>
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
      title={t("Time zone")}
      summary={t(
        "It applies to new events. Existing events and everyone’s own time don’t change.",
      )}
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
        400: msg("Choose a time zone from the list, for example Europe/Rome."),
        409: msg(
          "Someone has changed it meanwhile. Check the current value and try again.",
        ),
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
        {t("Workspace time zone")}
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
        <p>
          {t("The current value is {timezone}.", {
            timezone: setting.timezone,
          })}
        </p>
      )}
      <Problem>{problem}</Problem>
      {fresh && <FreshSignIn reason={t(freshReason)} confirmed={clear} />}
      {done && typed === setting.timezone && <p role="status">{t("Saved.")}</p>}
      <div className="actions">
        <button
          className="button primary"
          disabled={busy || !typed || typed === setting.timezone}
        >
          {t("Save the time zone")}
        </button>
      </div>
    </form>
  );
}
