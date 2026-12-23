import { useEffect, useRef, useState } from "react";
import {
  ApiError,
  request,
  workspaceModuleLabels,
  type WorkspaceModule,
} from "./model";
import { FreshLogin } from "./project-team";

const sectionLabels = {
  modules: "Moduli",
  timezone: "Fuso orario",
  structure: "Struttura organizzativa",
  storage: "Quota e conservazione file",
};
type Section = keyof typeof sectionLabels;
const allSections = Object.keys(sectionLabels) as Section[];

interface Preview {
  modules: WorkspaceModule[];
  team_count: number;
  department_count: number;
  timezone: string;
  quota_bytes: string | null;
  retention_days: number | null;
  snapshot: string;
}

interface ConfigurationTemplate {
  id: string;
  name: string;
  sections: Section[];
  preview: Preview;
}

export function WorkspaceConfigurationClone({
  source,
  close,
  created,
}: {
  source: { id: string; name: string };
  close: () => void;
  created: () => void;
}) {
  const [preview, setPreview] = useState<Preview | null>(null);
  const [templates, setTemplates] = useState<ConfigurationTemplate[]>([]);
  const [templateId, setTemplateId] = useState("");
  const [sections, setSections] = useState<Section[]>(allSections);
  const [reload, setReload] = useState(0);
  const [name, setName] = useState("");
  const [templateName, setTemplateName] = useState("");
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [problem, setProblem] = useState(0);
  const [feedback, setFeedback] = useState("");
  const scope = useRef<AbortController | null>(null);
  const receipt = useRef<{ signature: string; key: string } | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const workspacePath = `platform/workspaces/${source.id}`;
  const clonePath = workspacePath + "/clone";
  const templatePath = workspacePath + "/templates";

  useEffect(() => {
    const abort = new AbortController();
    scope.current = abort;
    setLoading(true);
    setPreview(null);
    setProblem(0);
    Promise.all([
      request<Preview>(clonePath, { signal: abort.signal }),
      request<ConfigurationTemplate[]>(templatePath, { signal: abort.signal }),
    ]).then(
      ([configuration, saved]) => {
        if (abort.signal.aborted) return;
        setPreview(configuration);
        setTemplates(saved);
        setTemplateId((id) => (saved.some((item) => item.id === id) ? id : ""));
        setLoading(false);
      },
      (reason) => {
        if (abort.signal.aborted) return;
        setProblem(reason instanceof ApiError ? reason.status : 500);
        setLoading(false);
      },
    );
    return () => abort.abort();
  }, [clonePath, templatePath, reload]);

  useEffect(() => {
    if (preview) input.current?.focus();
  }, [preview]);

  const refresh = () => setReload((value) => value + 1);
  const template = templates.find((item) => item.id === templateId);
  const configuration = template?.preview ?? preview;
  const selection = template?.sections ?? sections;
  const needsStorage =
    selection.includes("modules") &&
    configuration?.modules.includes("storage") &&
    (!selection.includes("storage") || configuration.quota_bytes === null);
  const needsRefresh = [401, 403, 404, 409, 428].includes(problem);
  const canUseSelection =
    configuration && selection.length > 0 && !needsStorage && !needsRefresh;

  async function submit(action: "clone" | "save" | "retire") {
    const signal = scope.current?.signal;
    if (!configuration || busy || !signal || needsRefresh) return;
    if (action === "retire" && !template) return;
    if (action !== "retire" && !canUseSelection) return;

    const path =
      action === "clone"
        ? clonePath
        : action === "save"
          ? templatePath
          : templatePath + "/" + template?.id;
    const body = JSON.stringify({
      name: (action === "save" ? templateName : name).trim(),
      snapshot: configuration.snapshot,
      sections: selection,
      ...(template && { template_id: template.id }),
    });
    const signature = path + body;
    if (receipt.current?.signature !== signature)
      receipt.current = { signature, key: crypto.randomUUID() };

    setBusy(true);
    setProblem(0);
    setFeedback("");
    try {
      if (action === "retire") {
        await request(path, { method: "DELETE", signal });
        if (signal.aborted) return;
        setTemplates((items) =>
          items.filter((item) => item.id !== template?.id),
        );
        setTemplateId("");
        setFeedback("Modello archiviato.");
      } else {
        const saved = await request<{ id: string }>(path, {
          method: "POST",
          signal,
          headers: { "Idempotency-Key": receipt.current.key },
          body,
        });
        if (signal.aborted) return;
        if (action === "clone") {
          created();
          return;
        }
        setTemplateName("");
        setTemplateId(saved.id);
        setFeedback("Modello salvato.");
        refresh();
      }
    } catch (reason) {
      if (!signal.aborted)
        setProblem(reason instanceof ApiError ? reason.status : 500);
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (name.trim()) void submit("clone");
      }}
    >
      <fieldset disabled={busy || loading}>
        <legend>Duplica configurazione di {source.name}</legend>
        {loading && <p role="status">Caricamento configurazione…</p>}
        {configuration && (
          <>
            {templates.length > 0 && (
              <label>
                Modello di workspace
                <select
                  aria-label="Modello di workspace"
                  value={templateId}
                  onChange={(event) => setTemplateId(event.target.value)}
                >
                  <option value="">Configurazione attuale</option>
                  {templates.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <fieldset disabled={Boolean(template)}>
              <legend>Impostazioni da copiare</legend>
              {allSections.map((section) => (
                <label key={section}>
                  <input
                    type="checkbox"
                    checked={selection.includes(section)}
                    onChange={(event) => {
                      setSections(
                        event.target.checked
                          ? allSections.filter(
                              (item) =>
                                item === section || sections.includes(item),
                            )
                          : sections.filter((item) => item !== section),
                      );
                    }}
                  />
                  {sectionLabels[section]}
                </label>
              ))}
            </fieldset>
            <dl className="dashboard-report-results">
              {selection.includes("modules") && (
                <div>
                  <dt>Moduli</dt>
                  <dd>
                    {configuration.modules
                      .map((module) => workspaceModuleLabels[module])
                      .join(", ") || "Nessuno"}
                  </dd>
                </div>
              )}
              {selection.includes("timezone") && (
                <div>
                  <dt>Fuso orario</dt>
                  <dd>{configuration.timezone}</dd>
                </div>
              )}
              {selection.includes("structure") && (
                <div>
                  <dt>Struttura</dt>
                  <dd>
                    {configuration.team_count} team ·{" "}
                    {configuration.department_count} reparti
                  </dd>
                </div>
              )}
              {selection.includes("storage") &&
                configuration.quota_bytes !== null && (
                  <div>
                    <dt>Quota file</dt>
                    <dd>
                      {BigInt(configuration.quota_bytes).toLocaleString(
                        "it-IT",
                      )}{" "}
                      byte
                    </dd>
                  </div>
                )}
              {selection.includes("storage") &&
                configuration.retention_days !== null && (
                  <div>
                    <dt>Conservazione file</dt>
                    <dd>{configuration.retention_days} giorni</dd>
                  </div>
                )}
            </dl>
            {needsStorage && (
              <p role="status">
                Il modulo File richiede una quota e una durata di conservazione
                configurate.
              </p>
            )}
            <p>
              La bozza avrà un nuovo ID e partirà senza membri e dati operativi.
            </p>
            <label>
              Nome del nuovo workspace
              <input
                ref={input}
                required
                maxLength={120}
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
            </label>
            <button
              type="submit"
              className="primary"
              disabled={!canUseSelection || !name.trim()}
            >
              Crea copia in bozza
            </button>
            {template ? (
              <button
                type="button"
                className="secondary"
                disabled={needsRefresh}
                onClick={() => void submit("retire")}
              >
                Archivia modello
              </button>
            ) : (
              <details>
                <summary>Salva come modello</summary>
                <label>
                  Nome del modello
                  <input
                    maxLength={120}
                    value={templateName}
                    onChange={(event) => setTemplateName(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key !== "Enter") return;
                      event.preventDefault();
                      if (templateName.trim()) void submit("save");
                    }}
                  />
                </label>
                <button
                  type="button"
                  className="secondary"
                  disabled={!canUseSelection || !templateName.trim()}
                  onClick={() => void submit("save")}
                >
                  Salva modello
                </button>
              </details>
            )}
          </>
        )}
        {feedback && <p role="status">{feedback}</p>}
        {problem === 428 ? (
          <FreshLogin
            membership
            newTab
            confirmed={refresh}
            description="Verifica nuovamente la tua identità per proseguire."
          />
        ) : (
          problem !== 0 && (
            <p role="alert">
              {problem === 409
                ? "La configurazione del workspace è cambiata. Ricaricala prima di confermare."
                : problem === 404
                  ? "Il modello non è più disponibile. Ricarica la configurazione."
                  : problem === 403
                    ? "La delega per duplicare questo workspace non è più disponibile."
                    : problem === 401
                      ? "Accedi a Forma per continuare."
                      : problem === 422
                        ? "Verifica le impostazioni selezionate e il limite di 50 modelli attivi."
                        : "Operazione non disponibile."}
            </p>
          )
        )}
        {([404, 409].includes(problem) || (problem >= 500 && !preview)) && (
          <button className="secondary" type="button" onClick={refresh}>
            Ricarica configurazione
          </button>
        )}
      </fieldset>
      <button
        className="secondary"
        type="button"
        disabled={busy}
        onClick={close}
      >
        Annulla
      </button>
    </form>
  );
}
