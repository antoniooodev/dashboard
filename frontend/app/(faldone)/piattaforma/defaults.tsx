import { useState } from "react";
import {
  request,
  workspaceModuleLabels,
  type WorkspaceModule,
} from "../../model";
import { msg, t } from "../../text";
import { moduleObjects, SectionStatus } from "../amministrazione/parts";
import { EmblemObject } from "../art";
import { Outdated, useDraft } from "../draft";
import { AreaSection } from "../places";
import { useReceipt, useResource, useScreen } from "../workspace";
import { useChange } from "./parts";

interface Defaults {
  revision: number;
  modules: WorkspaceModule[];
  storage: { quota_bytes: string; retention_days: number } | null;
}
/** Meetings and chat need their own services, so each workspace turns them on. */
const offered: WorkspaceModule[] = [
  "projects",
  "tasks",
  "calendar",
  "notes",
  "finance",
  "storage",
  "warehouse",
];
const path = "platform/workspace-defaults";
const gigabyte = 1024 ** 3;

export function WorkspaceDefaults() {
  const { revision } = useScreen();
  const { data, error, retry } = useResource<Defaults>(path, revision);
  return (
    <AreaSection
      object="gear"
      title={t("Starting values")}
      summary={t(
        "Every new workspace starts like this. Existing ones don’t change.",
      )}
    >
      {!data || error === 428 ? (
        <SectionStatus error={error} retry={retry} />
      ) : (
        <DefaultsForm defaults={data} />
      )}
    </AreaSection>
  );
}

function DefaultsForm({ defaults }: { defaults: Defaults }) {
  const change = useChange({
    409: msg("The values have changed meanwhile. Check and try again."),
    422: msg("Check modules, space and retention days."),
  });
  const receipt = useReceipt();
  const { draft, setDraft, base, dirty, outdated, adopt } = useDraft(defaults);
  const { modules, storage } = draft;
  // Text of the field while it does not match the stored amount.
  const [size, setSize] = useState<string | null>(null);
  const gigabytes =
    size ??
    (storage ? String(Number(BigInt(storage.quota_bytes)) / gigabyte) : "");
  const missingProjects =
    !modules.includes("projects") &&
    (modules.includes("tasks") || modules.includes("calendar"));
  const missingStorage = modules.includes("storage") && !storage;
  const invalidSize = storage !== null && !(Number(gigabytes) > 0);
  function toggle(module: WorkspaceModule, on: boolean) {
    setDraft({
      ...draft,
      modules: offered.filter((other) =>
        other === module ? on : modules.includes(other),
      ),
    });
  }
  async function save() {
    const body = JSON.stringify({ modules, storage, revision: base.revision });
    const saved = await change.save(
      () =>
        request<Defaults>(path, {
          method: "PUT",
          headers: receipt(body),
          body,
        }),
      t("Starting values saved."),
    );
    if (!saved) return;
    adopt(saved.value);
    setSize(null);
  }
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <fieldset>
        <legend>{t("Active modules")}</legend>
        <ul className="module-cards">
          {offered.map((module) => (
            <li key={module}>
              <EmblemObject name={moduleObjects[module]} large />
              <div>
                <strong>{t(workspaceModuleLabels[module])}</strong>
              </div>
              <input
                type="checkbox"
                role="switch"
                aria-label={t(workspaceModuleLabels[module])}
                checked={modules.includes(module)}
                onChange={({ target }) => toggle(module, target.checked)}
              />
            </li>
          ))}
        </ul>
      </fieldset>
      <p className="quiet">
        {t("Meetings and Chat are turned on in each workspace.")}
      </p>
      <label className="check">
        <input
          type="checkbox"
          role="switch"
          checked={storage !== null}
          onChange={({ target }) => {
            setSize(null);
            setDraft({
              ...draft,
              storage: target.checked
                ? (base.storage ?? {
                    quota_bytes: String(10 * gigabyte),
                    retention_days: 30,
                  })
                : null,
            });
          }}
        />
        {t("Assign space for files")}
      </label>
      {storage && (
        <>
          <label className="field">
            {t("Space in GB")}
            <input
              className="input"
              type="number"
              required
              min={0.001}
              max={8_000_000_000}
              step="any"
              value={gigabytes}
              onChange={({ target }) => {
                setSize(target.value);
                const bytes = Math.round(Number(target.value) * gigabyte);
                if (bytes > 0)
                  setDraft({
                    ...draft,
                    storage: { ...storage, quota_bytes: String(BigInt(bytes)) },
                  });
              }}
            />
          </label>
          <label className="field">
            {t("Days in the trash before deletion")}
            <input
              className="input"
              type="number"
              required
              min={0}
              max={36500}
              value={storage.retention_days}
              onChange={({ target }) =>
                setDraft({
                  ...draft,
                  storage: {
                    ...storage,
                    retention_days: Number(target.value),
                  },
                })
              }
            />
          </label>
        </>
      )}
      {missingProjects && <p>{t("Tasks and Calendar need Projects.")}</p>}
      {missingStorage && <p>{t("The Files module needs space.")}</p>}
      {change.feedback}
      {outdated && (
        <Outdated
          adopt={() => {
            adopt();
            setSize(null);
          }}
        />
      )}
      <div className="actions">
        <button
          className="button primary"
          disabled={
            change.busy ||
            !dirty ||
            missingProjects ||
            missingStorage ||
            invalidSize
          }
        >
          {t("Save")}
        </button>
      </div>
    </form>
  );
}
