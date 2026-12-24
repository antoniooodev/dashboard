"use client";

import { useSearchParams } from "next/navigation";
import { useCallback, useState } from "react";
import { localEventDay } from "../../model";
import { useAttention } from "../attention";
import { PhoneNav } from "../phone-nav";
import { Areas, Rail } from "../rail";
import { WorkspaceSession, type Session } from "../session";
import { SheetStack } from "../sheet-stack";
import { ResourceSheet } from "../sheets";
import { CreateSheet } from "../sheets/create-sheet";
import {
  maximumSheets,
  splitSheet,
  useFocusReturn,
  useShelfKeys,
  useWide,
} from "../shelf";
import { isDay } from "../week";
import { WorkspaceProvider, type WorkspaceContext } from "../workspace";
import { PeopleSheet } from "./people-sheet";
import { PlanSheet } from "./plan-sheet";
import { EditProjectSheet, NewProjectSheet } from "./project-form";
import { ProjectList } from "./project-list";
import { isView, ProjectView, type View } from "./project-view";
import { Stale } from "./stale";

/** The address holds the project, its view and the open sheets. */
function useProjectAddress() {
  const parameters = useSearchParams();
  const go = useCallback(
    (
      change: {
        workspace?: string;
        project?: string | null;
        view?: View;
        sheets?: string[];
      },
      replace = false,
    ) => {
      const next = new URLSearchParams(location.search);
      if (change.workspace) next.set("w", change.workspace);
      if (change.project) next.set("project", change.project);
      if (change.project === null) next.delete("project");
      if (change.view) next.set("view", change.view);
      if (change.sheets) {
        next.delete("sheet");
        for (const sheet of change.sheets) next.append("sheet", sheet);
      }
      const url = "?" + next;
      if (replace) history.replaceState(null, "", url);
      else history.pushState(null, "", url);
    },
    [],
  );
  const view = parameters.get("view");
  return {
    workspace: parameters.get("w"),
    project: parameters.get("project"),
    view: isView(view) ? view : ("story" as const),
    sheets: parameters.getAll("sheet").slice(0, maximumSheets),
    go,
  };
}

export default function ProjectsPage() {
  const { workspace: wanted, ...address } = useProjectAddress();
  const { go } = address;
  const choose = useCallback(
    (workspace: string) => go({ workspace, project: null, sheets: [] }, true),
    [go],
  );
  return (
    <WorkspaceSession wanted={wanted} choose={choose} subject="i progetti">
      {(session) => (
        <Projects key={session.workspace} {...session} address={address} />
      )}
    </WorkspaceSession>
  );
}

function Projects({
  workspace,
  profile,
  overview,
  stale,
  revision,
  refresh,
  address,
}: Session & {
  address: Omit<ReturnType<typeof useProjectAddress>, "workspace">;
}) {
  const { project: chosen, view, sheets, go } = address;
  const wide = useWide();
  const [areas, setAreas] = useState(false);
  // A project just created is not in the loaded list yet.
  const [awaited, setAwaited] = useState("");
  const attention = useAttention(workspace, revision);
  const zone = profile.timezone;
  const today = localEventDay(new Date().toISOString(), zone);
  const projects = new Map(
    overview.projects.map((project) => [project.id, project]),
  );
  const project = projects.get(chosen ?? "");
  const open = (sheet: string, after = -1) =>
    go({
      sheets: [...sheets.slice(0, after + 1), sheet].slice(-maximumSheets),
    });
  const keep = (count: number) => go({ sheets: sheets.slice(0, count) });
  useFocusReturn(sheets);
  useShelfKeys(workspace, sheets, keep);

  const context: WorkspaceContext = {
    id: workspace,
    profile,
    overview,
    projects,
    events: [],
    zone,
    today,
    revision,
    refresh,
    open,
  };
  function content(sheet: string, index: number) {
    const [kind, id] = splitSheet(sheet);
    const [target, day] = id.split("/");
    if (kind === "new" && isDay(day ?? null))
      return (
        <CreateSheet
          project={target}
          day={day}
          // The finished form must not come back with the Back button.
          created={(next) =>
            go({ sheets: [...sheets.slice(0, index), next] }, true)
          }
        />
      );
    if (kind === "project-new")
      return (
        <NewProjectSheet
          created={(project) => {
            setAwaited(project);
            go({ project, view: "story", sheets: [] }, true);
          }}
        />
      );
    // These sheets belong to the project behind them.
    if (kind.startsWith("project-")) {
      if (!project) return null;
      if (kind === "project-edit") return <EditProjectSheet id={project.id} />;
      if (kind === "project-people") return <PeopleSheet id={project.id} />;
      if (kind === "project-plan") return <PlanSheet project={project} />;
    }
    return (
      <ResourceSheet kind={kind} id={id} color={project?.color ?? "none"} />
    );
  }
  // One sheet fits beside the project on wide screens.
  const spine = sheets.length > (wide ? 1 : 0);

  return (
    <WorkspaceProvider value={context}>
      <div className="shell">
        <Rail {...{ profile, workspace, overview }} current="Progetti" />
        {areas ? (
          <Areas {...{ profile, workspace, overview }} current="Progetti" />
        ) : (
          <main className={"shelf" + (sheets.length ? " with-sheet" : "")}>
            <section
              className="panel project"
              aria-label={project?.name ?? "Progetti"}
              data-color={project?.color ?? "none"}
              data-spine={spine || undefined}
            >
              {spine ? (
                <button type="button" className="spine" onClick={() => keep(0)}>
                  <span className="visually-hidden">Torna a </span>
                  <span className="spine-title">
                    {project?.name ?? "Progetti"}
                  </span>
                </button>
              ) : !overview.modules.projects ? (
                <p className="project-wait">
                  I progetti non sono attivi in questo workspace.
                </p>
              ) : chosen && !project && chosen === awaited ? (
                <div className="project-wait">
                  {stale ? (
                    <Stale retry={refresh} />
                  ) : (
                    <p role="status">Apro il progetto…</p>
                  )}
                </div>
              ) : chosen && !project ? (
                <div className="project-wait">
                  <p role="alert">
                    Questo progetto non è disponibile con i tuoi permessi,
                    oppure non esiste più.
                  </p>
                  <button
                    type="button"
                    className="button"
                    onClick={() => go({ project: null, sheets: [] })}
                  >
                    Vedi tutti i progetti
                  </button>
                </div>
              ) : project ? (
                <ProjectView
                  key={project.id}
                  project={project}
                  view={view}
                  choose={(next) => go({ view: next }, true)}
                  back={() => go({ project: null, sheets: [] })}
                  stale={stale}
                />
              ) : (
                <ProjectList stale={stale} />
              )}
            </section>
            <SheetStack {...{ sheets, context, open, keep, content }} />
          </main>
        )}
        {(areas || sheets.length === 0) && (
          <PhoneNav
            workspace={workspace}
            count={attention.data?.total ?? 0}
            current={areas ? "areas" : null}
            areas={() => setAreas(!areas)}
          />
        )}
      </div>
    </WorkspaceProvider>
  );
}
