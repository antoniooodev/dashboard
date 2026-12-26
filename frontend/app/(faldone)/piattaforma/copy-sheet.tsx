import { useState } from "react";
import {
  request,
  workspaceModuleLabels,
  type WorkspaceModule,
} from "../../model";
import { msg, t } from "../../text";
import { Confirm } from "../amministrazione/parts";
import { useReceipt, useResource, useScreen } from "../workspace";
import { sizeLabel, useChange, type Place } from "./parts";
import { SubjectSheet } from "./subject-sheet";

const parts = {
  modules: msg("Active modules"),
  timezone: msg("Time zone"),
  structure: msg("Teams and departments, without people"),
  storage: msg("File space and retention"),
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
      title={t("Duplicate the configuration")}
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
    modules.map((module) => t(workspaceModuleLabels[module])).join(", ") ||
    t("None"),
  timezone: ({ timezone }) => timezone,
  structure: ({ team_count, department_count }) =>
    t("Teams: {teams}, departments: {departments}", {
      teams: team_count,
      departments: department_count,
    }),
  storage: ({ quota_bytes, retention_days }) =>
    quota_bytes === null
      ? t("Not configured")
      : t("{size}, {days} days in the trash", {
          size: sizeLabel(quota_bytes),
          days: retention_days!,
        }),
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
    404: msg("The template is gone. Choose another configuration."),
    409: msg(
      "The configuration has changed meanwhile and was loaded again. Check it and try again.",
    ),
    422: msg(
      "Check the chosen parts. There can be at most 50 active templates.",
    ),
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
            {t("Start from")}
            <select
              className="input"
              value={template?.id ?? ""}
              onChange={({ target }) => {
                change.clear();
                setRemoving(false);
                setChosen(target.value);
              }}
            >
              <option value="">{t("The current configuration")}</option>
              {templates.map((item) => (
                <option key={item.id} value={item.id}>
                  {t("Template: {name}", { name: item.name })}
                </option>
              ))}
            </select>
          </label>
        )}
        <fieldset disabled={Boolean(template)} className="switches">
          <legend>{t("What to copy")}</legend>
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
                {t(parts[part])}
                <span className="quiet">{describe[part](source)}</span>
              </span>
            </label>
          ))}
        </fieldset>
        {missing && (
          <p>
            {t(
              "The Files module needs assigned space: copy that too, if it’s configured.",
            )}
          </p>
        )}
        <label className="field">
          {t("Name of the new workspace")}
          <input
            className="input"
            required
            maxLength={120}
            value={name}
            onChange={({ target }) => setName(target.value)}
          />
        </label>
        <p className="quiet">
          {t("It starts as a draft, without people and without content.")}
        </p>
        {change.feedback}
        <div className="actions">
          <button className="button primary" disabled={!ready || !name.trim()}>
            {t("Create the copy")}
          </button>
        </div>
      </form>
      {template ? (
        <section>
          {removing ? (
            <Confirm
              label={t("Archive the template {name}?", { name: template.name })}
              effect={t(
                "It no longer appears among the choices. Workspaces already created don’t change.",
              )}
              action={t("Archive the template")}
              busy={change.busy}
              confirm={() =>
                void change
                  .save(
                    () =>
                      request(`${path}/templates/${template.id}`, {
                        method: "DELETE",
                      }),
                    t("Template archived."),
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
                {t("Archive this template")}
              </button>
            </div>
          )}
        </section>
      ) : (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void post("/templates", title, t("Template saved.")).then(
              (saved) => saved && setTitle(""),
            );
          }}
        >
          <div className="with-button">
            <label className="field">
              {t("Save these choices as a template")}
              <input
                className="input"
                required
                maxLength={120}
                placeholder={t("Template name")}
                value={title}
                onChange={({ target }) => setTitle(target.value)}
              />
            </label>
            <button className="button" disabled={!ready || !title.trim()}>
              {t("Save the template")}
            </button>
          </div>
        </form>
      )}
    </>
  );
}
