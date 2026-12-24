import { useState } from "react";
import {
  request,
  workspaceModuleLabels,
  type WorkspaceModule,
} from "../../model";
import { SectionStatus } from "../amministrazione/parts";
import { Outdated, useDraft } from "../draft";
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
];
const path = "platform/workspace-defaults";
const gigabyte = 1024 ** 3;

export function WorkspaceDefaults() {
  const { revision } = useScreen();
  const { data, error, retry } = useResource<Defaults>(path, revision);
  return (
    <>
      <h1>Valori iniziali</h1>
      <p className="quiet">
        Ogni nuovo workspace parte così. Quelli esistenti non cambiano.
      </p>
      {!data || error === 428 ? (
        <SectionStatus error={error} retry={retry} />
      ) : (
        <DefaultsForm defaults={data} />
      )}
    </>
  );
}

function DefaultsForm({ defaults }: { defaults: Defaults }) {
  const change = useChange({
    409: "I valori sono cambiati nel frattempo. Controlla e riprova.",
    422: "Controlla moduli, spazio e giorni di conservazione.",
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
      "Valori iniziali salvati.",
    );
    if (!saved) return;
    adopt(saved.value);
    setSize(null);
  }
  return (
    <form
      className="zone-form"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <fieldset>
        <legend>Moduli attivi</legend>
        {offered.map((module) => (
          <label key={module} className="check">
            <input
              type="checkbox"
              checked={modules.includes(module)}
              onChange={({ target }) => toggle(module, target.checked)}
            />
            {workspaceModuleLabels[module]}
          </label>
        ))}
      </fieldset>
      <p className="quiet">Riunioni e Chat si attivano in ogni workspace.</p>
      <label className="check">
        <input
          type="checkbox"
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
        Assegna uno spazio per i file
      </label>
      {storage && (
        <>
          <label className="field">
            Spazio in GB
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
            Giorni nel cestino prima dell’eliminazione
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
      {missingProjects && (
        <p>Attività e Calendario hanno bisogno di Progetti.</p>
      )}
      {missingStorage && <p>Il modulo File ha bisogno di uno spazio.</p>}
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
          Salva
        </button>
      </div>
    </form>
  );
}
