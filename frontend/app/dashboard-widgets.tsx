import { Fragment, useState, type ReactNode } from "react";
import { ArrowDown, ArrowUp, SlidersHorizontal } from "./icons";
import {
  ApiError,
  dashboardWidgetLabels,
  request,
  type DashboardLayout,
  type DashboardWidget,
  type Project,
} from "./model";
import { PopoverButton } from "./menu";
import { ProjectDashboardTemplate } from "./project-dashboard-template";

export function DashboardWidgets({
  workspace,
  layout,
  projects,
  widgets,
  saved,
  reload,
  expire,
}: {
  workspace: string;
  layout: DashboardLayout;
  projects: Project[];
  widgets: Record<DashboardWidget, ReactNode>;
  saved: (next: DashboardLayout) => void;
  reload: () => void;
  expire: () => void;
}) {
  const [draft, setDraft] = useState<DashboardLayout | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const selection = draft?.widgets ?? layout.widgets;
  const available = (Object.keys(widgets) as DashboardWidget[]).filter(
    (widget) => Boolean(widgets[widget]),
  );
  const selected = selection.filter((widget) => available.includes(widget));
  const choices = [
    ...selected,
    ...available.filter((widget) => !selected.includes(widget)),
  ];

  function change(widgets: DashboardWidget[]) {
    setMessage("");
    setError("");
    setDraft({ widgets, revision: draft?.revision ?? layout.revision });
  }

  function move(widget: DashboardWidget, adjacent: DashboardWidget) {
    const reordered = selection.slice();
    reordered[selection.indexOf(widget)] = adjacent;
    reordered[selection.indexOf(adjacent)] = widget;
    change(reordered);
  }

  return (
    <>
      <div className="grid">
        {layout.widgets.map((key) => (
          <Fragment key={key}>{widgets[key]}</Fragment>
        ))}
      </div>
      {available.length > 0 && (
        <div className="dashboard-layout-settings">
          <PopoverButton
            label="Personalizza panoramica"
            className="secondary"
            placement="top-end"
            panelClassName="layout-panel"
            content={() => (
              <form
                onSubmit={async (event) => {
                  event.preventDefault();
                  if (!draft || busy) return;
                  setBusy(true);
                  setMessage("");
                  setError("");
                  try {
                    const next = await request<DashboardLayout>(
                      `workspaces/${workspace}/overview/layout`,
                      {
                        method: "PUT",
                        body: JSON.stringify(draft),
                      },
                    );
                    saved(next);
                    setDraft(null);
                    setMessage("Panoramica aggiornata.");
                  } catch (reason) {
                    if (reason instanceof ApiError && reason.status === 401)
                      expire();
                    else if (
                      reason instanceof ApiError &&
                      reason.status === 409
                    ) {
                      reload();
                      setDraft(null);
                      setError(
                        "La panoramica è cambiata in un'altra scheda. Rivedi le impostazioni.",
                      );
                    } else setError("Impossibile salvare la panoramica.");
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                <ul className="dashboard-widget-options">
                  {choices.map((widget, index) => {
                    const label = dashboardWidgetLabels[widget];
                    const shown = selected.includes(widget);
                    return (
                      <li key={widget}>
                        <label className="checkbox-row">
                          <input
                            type="checkbox"
                            checked={shown}
                            disabled={busy}
                            onChange={(event) =>
                              change(
                                event.target.checked
                                  ? [...selection, widget]
                                  : selection.filter((key) => key !== widget),
                              )
                            }
                          />
                          {label}
                        </label>
                        <button
                          className="icon-btn"
                          type="button"
                          aria-label={`Sposta ${label} in alto`}
                          disabled={busy || !shown || index === 0}
                          onClick={() => move(widget, selected[index - 1])}
                        >
                          <ArrowUp size={16} aria-hidden="true" />
                        </button>
                        <button
                          className="icon-btn"
                          type="button"
                          aria-label={`Sposta ${label} in basso`}
                          disabled={
                            busy || !shown || index >= selected.length - 1
                          }
                          onClick={() => move(widget, selected[index + 1])}
                        >
                          <ArrowDown size={16} aria-hidden="true" />
                        </button>
                      </li>
                    );
                  })}
                </ul>
                <button
                  type="submit"
                  className="secondary"
                  disabled={busy || !draft}
                >
                  Salva panoramica
                </button>
                {projects.length > 0 && (
                  <ProjectDashboardTemplate
                    workspace={workspace}
                    projects={projects}
                    widgets={selection}
                    apply={change}
                    expire={expire}
                  />
                )}
                {message && <p role="status">{message}</p>}
                {error && <p role="alert">{error}</p>}
              </form>
            )}
          >
            <SlidersHorizontal size={16} aria-hidden="true" />
            Personalizza panoramica
          </PopoverButton>
        </div>
      )}
    </>
  );
}
