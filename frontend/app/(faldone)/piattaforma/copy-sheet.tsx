import { useState } from "react";
import {
  request,
  workspaceModuleLabels,
  type WorkspaceModule,
} from "../../model";
import { Confirm } from "../amministrazione/parts";
import { useReceipt, useResource, useScreen } from "../workspace";
import { sizeLabel, useChange, type Place } from "./parts";
import { SubjectSheet } from "./subject-sheet";

const parts = {
  modules: "Moduli attivi",
  timezone: "Fuso orario",
  structure: "Team e reparti, senza persone",
  storage: "Spazio e conservazione dei file",
};
type Part = keyof typeof parts;
const allParts = Object.keys(parts) as Part[];

interface Configuration {
  modules: WorkspaceModule[];
  team_count: number;
  department_count: number;
  timezone: string;
  quota_bytes: string | null;
  retention_days: number | null;
  /** Fingerprint of what the reader saw before confirming. */
  snapshot: string;
}
interface Template {
  id: string;
  name: string;
  sections: Part[];
  preview: Configuration;
}

export function CopySheet({
  workspace,
  created,
}: {
  workspace: string;
  created: (sheet: string) => void;
}) {
  const { revision } = useScreen();
  const path = `platform/workspaces/${workspace}`;
  const current = useResource<Configuration>(path + "/clone", revision);
  const templates = useResource<Template[]>(path + "/templates", revision);
  return (
    <SubjectSheet
      title="Duplica la configurazione"
      object="stack"
      workspace={workspace}
      resource={current}
    >
      {(configuration) => (
        <CopyForm
          {...{ path, configuration, created }}
          templates={templates.data ?? []}
        />
      )}
    </SubjectSheet>
  );
}

const describe: Record<Part, (from: Configuration) => string> = {
  modules: ({ modules }) =>
    modules.map((module) => workspaceModuleLabels[module]).join(", ") ||
    "Nessuno",
  timezone: ({ timezone }) => timezone,
  structure: ({ team_count, department_count }) =>
    `${team_count} team, ${department_count} ${department_count === 1 ? "reparto" : "reparti"}`,
  storage: ({ quota_bytes, retention_days }) =>
    quota_bytes === null
      ? "Non configurati"
      : `${sizeLabel(quota_bytes)}, ${retention_days} giorni nel cestino`,
};

function CopyForm({
  path,
  configuration,
  templates,
  created,
}: {
  path: string;
  configuration: Configuration;
  templates: Template[];
  created: (sheet: string) => void;
}) {
  const receipt = useReceipt();
  const change = useChange({
    404: "Il modello non c’è più. Scegli un’altra configurazione.",
    409: "La configurazione è cambiata nel frattempo. L’ho ricaricata: controllala e riprova.",
    422: "Controlla le parti scelte. I modelli attivi possono essere al massimo 50.",
  });
  const [chosen, setChosen] = useState("");
  const [kept, setKept] = useState<Part[]>(allParts);
  const [name, setName] = useState("");
  const [title, setTitle] = useState("");
  const [removing, setRemoving] = useState(false);
  const template = templates.find(({ id }) => id === chosen);
  const source = template?.preview ?? configuration;
  const sections = template?.sections ?? kept;
  const missing =
    sections.includes("modules") &&
    source.modules.includes("storage") &&
    (!sections.includes("storage") || source.quota_bytes === null);
  const ready = sections.length > 0 && !missing && !change.busy;
  function post<T>(route: string, label: string, message: string) {
    const body = JSON.stringify({
      name: label.trim(),
      snapshot: source.snapshot,
      sections,
      ...(template && { template_id: template.id }),
    });
    return change.save(
      () =>
        request<T>(path + route, {
          method: "POST",
          headers: receipt(route + body),
          body,
        }),
      message,
    );
  }
  return (
    <>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void post<Place>("/clone", name, "").then(
            (saved) => saved && created("workspace:" + saved.value.id),
          );
        }}
      >
        {templates.length > 0 && (
          <label className="field">
            Parti da
            <select
              className="input"
              value={template?.id ?? ""}
              onChange={({ target }) => {
                change.clear();
                setRemoving(false);
                setChosen(target.value);
              }}
            >
              <option value="">La configurazione attuale</option>
              {templates.map((item) => (
                <option key={item.id} value={item.id}>
                  Modello: {item.name}
                </option>
              ))}
            </select>
          </label>
        )}
        <fieldset disabled={Boolean(template)} className="switches">
          <legend>Che cosa copiare</legend>
          {allParts.map((part) => (
            <label key={part} className="check">
              <input
                type="checkbox"
                role="switch"
                checked={sections.includes(part)}
                onChange={({ target }) =>
                  setKept(
                    allParts.filter((other) =>
                      other === part ? target.checked : kept.includes(other),
                    ),
                  )
                }
              />
              <span>
                {parts[part]}
                <span className="quiet">{describe[part](source)}</span>
              </span>
            </label>
          ))}
        </fieldset>
        {missing && (
          <p>
            Il modulo File ha bisogno di uno spazio assegnato: copia anche
            quello, se è configurato.
          </p>
        )}
        <label className="field">
          Nome del nuovo workspace
          <input
            className="input"
            required
            maxLength={120}
            value={name}
            onChange={({ target }) => setName(target.value)}
          />
        </label>
        <p className="quiet">
          Nasce in bozza, senza persone e senza contenuti.
        </p>
        {change.feedback}
        <div className="actions">
          <button className="button primary" disabled={!ready || !name.trim()}>
            Crea la copia
          </button>
        </div>
      </form>
      {template ? (
        <section>
          {removing ? (
            <Confirm
              label={`Archivia il modello ${template.name}?`}
              effect="Non comparirà più tra le scelte. I workspace già creati non cambiano."
              action="Archivia il modello"
              busy={change.busy}
              confirm={() =>
                void change
                  .save(
                    () =>
                      request(`${path}/templates/${template.id}`, {
                        method: "DELETE",
                      }),
                    "Modello archiviato.",
                  )
                  .then((saved) => {
                    if (!saved) return;
                    setRemoving(false);
                    setChosen("");
                  })
              }
              cancel={() => setRemoving(false)}
            />
          ) : (
            <div className="actions">
              <button
                type="button"
                className="button"
                onClick={() => setRemoving(true)}
              >
                Archivia questo modello
              </button>
            </div>
          )}
        </section>
      ) : (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void post("/templates", title, "Modello salvato.").then(
              (saved) => saved && setTitle(""),
            );
          }}
        >
          <div className="with-button">
            <label className="field">
              Salva queste scelte come modello
              <input
                className="input"
                required
                maxLength={120}
                placeholder="Nome del modello"
                value={title}
                onChange={({ target }) => setTitle(target.value)}
              />
            </label>
            <button className="button" disabled={!ready || !title.trim()}>
              Salva il modello
            </button>
          </div>
        </form>
      )}
    </>
  );
}
