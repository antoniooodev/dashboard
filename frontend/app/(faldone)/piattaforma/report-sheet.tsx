import { useState } from "react";
import { request } from "../../model";
import { SectionStatus } from "../amministrazione/parts";
import { Outdated, useDraft } from "../draft";
import { download } from "../download";
import { Problem, SheetStatus } from "../sheet";
import { useResource, useScreen } from "../workspace";
import { countLabel, useChange } from "./parts";
import { SubjectSheet } from "./subject-sheet";

interface Report {
  workspace_count: string;
  allocation_count: string;
  planned_minutes: string;
}
const figures = {
  workspaces: "Workspace con Progetti",
  allocations: "Assegnazioni di ore",
  planned_time: "Ore pianificate",
};
type Figure = keyof typeof figures;
interface Template {
  revision: number;
  sections: Figure[];
}
const all = Object.keys(figures) as Figure[];

/** Totals only: no name of a person, a project or a workspace. */
export function ReportSheet({ holding }: { holding: string }) {
  const { revision, today } = useScreen();
  const [from, setFrom] = useState(today.slice(0, 7) + "-01");
  const [through, setThrough] = useState(today);
  const base = "platform/holdings/" + holding;
  const template = useResource<Template>(
    base + "/dashboard-template",
    revision,
  );
  const days = (Date.parse(through) - Date.parse(from)) / 86400000;
  const valid = days >= 0 && days <= 365;
  const path =
    base + "/resource-report?" + new URLSearchParams({ from, through });
  const report = useResource<Report>(valid ? path : null, revision);
  const [problem, setProblem] = useState("");
  const value = (figure: Figure, data: Report) =>
    figure === "workspaces"
      ? countLabel(data.workspace_count)
      : figure === "allocations"
        ? countLabel(data.allocation_count)
        : new Intl.NumberFormat("it-IT", { maximumFractionDigits: 1 }).format(
            Number(data.planned_minutes) / 60,
          );
  return (
    <SubjectSheet
      title="Ore pianificate"
      object="chart"
      kind="holding"
      workspace={holding}
      resource={template}
    >
      {(layout) => (
        <>
          <p className="quiet">
            Solo totali dei workspace collegati, senza nomi di persone o
            progetti.
          </p>
          <div className="period">
            <label className="field">
              Dal
              <input
                className="input"
                type="date"
                value={from}
                onChange={({ target }) => setFrom(target.value)}
              />
            </label>
            <label className="field">
              Al
              <input
                className="input"
                type="date"
                value={through}
                onChange={({ target }) => setThrough(target.value)}
              />
            </label>
          </div>
          {!valid ? (
            <p>Scegli un periodo di un anno al massimo.</p>
          ) : report.error === 428 ? (
            <SectionStatus error={428} retry={report.retry} />
          ) : !report.data ? (
            <SheetStatus error={report.error} retry={report.retry} />
          ) : (
            <>
              <dl className="figures">
                {layout.sections.map((figure) => (
                  <div key={figure}>
                    <dt>{figures[figure]}</dt>
                    <dd>{value(figure, report.data!)}</dd>
                  </div>
                ))}
              </dl>
              <Problem>{problem}</Problem>
              <div className="actions">
                <button
                  type="button"
                  className="button"
                  onClick={() => {
                    setProblem("");
                    download(path, `holding-${from}-${through}.json`).catch(
                      () =>
                        setProblem("Non riesco a scaricare il file. Riprova."),
                    );
                  }}
                >
                  Scarica in JSON
                </button>
              </div>
            </>
          )}
          <TemplateForm path={base + "/dashboard-template"} template={layout} />
        </>
      )}
    </SubjectSheet>
  );
}

function TemplateForm({
  path,
  template,
}: {
  path: string;
  template: Template;
}) {
  const change = useChange({
    409: "La scelta è cambiata nel frattempo. Controlla e riprova.",
  });
  const { draft, setDraft, base, dirty, outdated, adopt } = useDraft(template);
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void change
          .save(
            () =>
              request<Template>(path, {
                method: "PUT",
                body: JSON.stringify({
                  sections: draft.sections,
                  revision: base.revision,
                }),
              }),
            "Scelta salvata.",
          )
          .then((saved) => saved && adopt(saved.value));
      }}
    >
      <fieldset>
        <legend>Totali da mostrare</legend>
        {all.map((figure) => (
          <label key={figure} className="check">
            <input
              type="checkbox"
              checked={draft.sections.includes(figure)}
              onChange={({ target }) =>
                setDraft({
                  ...draft,
                  sections: all.filter((other) =>
                    other === figure
                      ? target.checked
                      : draft.sections.includes(other),
                  ),
                })
              }
            />
            {figures[figure]}
          </label>
        ))}
      </fieldset>
      {change.feedback}
      {outdated && <Outdated adopt={() => adopt()} />}
      <div className="actions">
        <button
          className="button"
          disabled={change.busy || !dirty || !draft.sections.length}
        >
          Salva la scelta
        </button>
      </div>
    </form>
  );
}
