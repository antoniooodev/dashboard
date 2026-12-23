import { useEffect, useState } from "react";
import { ApiError, request, type DashboardWidget, type Project } from "./model";
import { FreshLogin } from "./project-team";

type ProjectTemplate = {
  revision: number;
  widgets: DashboardWidget[] | null;
  can_publish: boolean;
};

export function ProjectDashboardTemplate({
  workspace,
  projects,
  widgets,
  apply,
  expire,
}: {
  workspace: string;
  projects: Project[];
  widgets: DashboardWidget[];
  apply: (widgets: DashboardWidget[]) => void;
  expire: () => void;
}) {
  const [project, selectProject] = useState("");
  const [template, setTemplate] = useState<ProjectTemplate | null>(null);
  const [issue, setIssue] = useState("");
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const [fresh, setFresh] = useState(false);
  const [reload, setReload] = useState(0);
  const path = project
    ? `workspaces/${workspace}/projects/${project}/overview-template`
    : "";

  useEffect(() => {
    if (!path) return;
    const abort = new AbortController();
    request<ProjectTemplate>(path, { signal: abort.signal }).then(
      (result) => {
        if (!abort.signal.aborted) setTemplate(result);
      },
      (reason) => {
        if (abort.signal.aborted) return;
        if (reason instanceof ApiError && reason.status === 401) expire();
        else setIssue("Impossibile caricare il modello del progetto.");
      },
    );
    return () => abort.abort();
  }, [path, expire, reload]);

  async function publish(next: DashboardWidget[] | null) {
    if (!template || busy) return;
    setBusy(true);
    setIssue("");
    setStatus("");
    setFresh(false);
    try {
      setTemplate(
        await request<ProjectTemplate>(path, {
          method: "PUT",
          body: JSON.stringify({ widgets: next, revision: template.revision }),
        }),
      );
      setStatus(
        next === null
          ? "Modello del progetto ritirato."
          : "Modello del progetto pubblicato.",
      );
    } catch (reason) {
      if (reason instanceof ApiError && reason.status === 401) expire();
      else if (reason instanceof ApiError && reason.status === 428)
        setFresh(true);
      else {
        setIssue(
          "Impossibile aggiornare il modello. Verifica la versione corrente e riprova.",
        );
        setTemplate(null);
        setReload((value) => value + 1);
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <fieldset disabled={busy}>
      <legend>Modello di panoramica del progetto</legend>
      <label>
        Progetto del modello
        <select
          value={project}
          onChange={(event) => {
            setTemplate(null);
            setIssue("");
            setStatus("");
            setFresh(false);
            selectProject(event.target.value);
          }}
        >
          <option value="">Seleziona un progetto</option>
          {projects.map(({ id, name }) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </select>
      </label>
      {path && !template && !issue && (
        <p role="status">Caricamento del modello…</p>
      )}
      {template?.widgets === null && <p>Nessun modello pubblicato.</p>}
      {template && (
        <div className="toolbar">
          {template.widgets !== null && (
            <button
              type="button"
              className="secondary"
              onClick={() => {
                if (!template.widgets) return;
                apply(template.widgets);
                setStatus(
                  "Modello caricato. Salva la panoramica per applicarlo.",
                );
              }}
            >
              Carica modello
            </button>
          )}
          {template.can_publish && (
            <button
              type="button"
              className="secondary"
              onClick={() => void publish(widgets)}
            >
              Pubblica modello del progetto
            </button>
          )}
          {template.can_publish && template.widgets !== null && (
            <button
              type="button"
              className="secondary"
              onClick={() => void publish(null)}
            >
              Ritira modello del progetto
            </button>
          )}
        </div>
      )}
      {status && <p role="status">{status}</p>}
      {issue && <p role="alert">{issue}</p>}
      {fresh && (
        <FreshLogin membership bindSession confirmed={() => setFresh(false)} />
      )}
    </fieldset>
  );
}
