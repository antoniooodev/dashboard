"use client";

import { useSearchParams } from "next/navigation";
import { useCallback, useState } from "react";
import { localEventDay, type Overview } from "../../model";
import { useAttention } from "../attention";
import { PhoneNav } from "../phone-nav";
import { Stale } from "../progetti/stale";
import { Areas, Rail } from "../rail";
import { WorkspaceSession, type Session } from "../session";
import { SheetStack } from "../sheet-stack";
import { ResourceSheet } from "../sheets";
import {
  maximumSheets,
  splitSheet,
  useFocusReturn,
  useShelfKeys,
  useWide,
} from "../shelf";
import { ScreenProvider, type WorkspaceContext } from "../workspace";
import { HandoverSheet } from "./handover-sheet";
import { Invitations } from "./invitations";
import { MemberSheet } from "./member-sheet";
import { People, type PeopleFilters } from "./people";
import { AccessRegister, SettingsRegister } from "./register";
import { Modules, Publishers, TimeZone } from "./settings";
import { DepartmentSheet, Teams, TeamSheet } from "./teams";
import { Workflow } from "./workflow";

/** Every section needs its own delegation. The service checks it again. */
const groups = [
  [
    "Persone",
    [
      ["people", "Tutte le persone", "canReadMemberDirectory"],
      ["invitations", "Inviti", "canManageInvitations"],
      ["teams", "Team e reparti", "canManageWorkspaceTeams"],
    ],
  ],
  [
    "Workspace",
    [
      ["modules", "Moduli", "canManageWorkspaceModules"],
      ["publishers", "Eventi per tutti", "canManageCalendarPublishers"],
      ["timezone", "Fuso orario", "canManageWorkspaceTimezone"],
      ["workflow", "Passaggi delle attività", "taskWorkflow"],
    ],
  ],
  [
    "Registro",
    [
      ["access-log", "Accessi", "canReadMembershipAudit"],
      ["settings-log", "Impostazioni", "canReadWorkspaceSettingsAudit"],
    ],
  ],
] as const;
type Section = (typeof groups)[number][1][number][0];

const allowedGroups = (overview: Overview) =>
  groups
    .map(
      ([title, sections]) =>
        [
          title,
          sections.filter(([, , flag]) =>
            flag === "taskWorkflow"
              ? overview.taskWorkflow?.can_manage
              : overview[flag],
          ),
        ] as const,
    )
    .filter(([, sections]) => sections.length > 0);

/** The address holds the section, its filters and the open sheets. */
function useAdministrationAddress() {
  const parameters = useSearchParams();
  const go = useCallback(
    (
      change: Partial<PeopleFilters> & {
        workspace?: string;
        section?: string;
        sheets?: string[];
      },
      replace = false,
    ) => {
      const next = new URLSearchParams(location.search);
      if (change.workspace) next.set("w", change.workspace);
      for (const [key, value] of Object.entries({
        section: change.section,
        q: change.query,
        state: change.state,
        role: change.role,
        team: change.team,
      })) {
        if (value) next.set(key, value);
        else if (value === "") next.delete(key);
      }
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
  const team = parameters.get("team") ?? "";
  return {
    workspace: parameters.get("w"),
    section: parameters.get("section") ?? "",
    query: (parameters.get("q") ?? "").slice(0, 160),
    state: parameters.get("state") ?? "",
    role: parameters.get("role") ?? "",
    team: /^[0-9a-f-]{36}$/i.test(team) ? team : "",
    sheets: parameters.getAll("sheet").slice(0, maximumSheets),
    go,
  };
}
const noFilters = { query: "", state: "", role: "", team: "" };

export default function AdministrationPage() {
  const { workspace: wanted, ...address } = useAdministrationAddress();
  const { go } = address;
  const choose = useCallback(
    (workspace: string) => go({ workspace, ...noFilters, sheets: [] }, true),
    [go],
  );
  return (
    <WorkspaceSession
      wanted={wanted}
      choose={choose}
      subject="l’amministrazione"
    >
      {(session) => (
        <Administration
          key={session.workspace}
          {...session}
          address={address}
        />
      )}
    </WorkspaceSession>
  );
}

function Administration({
  workspace,
  profile,
  overview,
  stale,
  revision,
  refresh,
  address,
}: Session & {
  address: Omit<ReturnType<typeof useAdministrationAddress>, "workspace">;
}) {
  const { sheets, go } = address;
  const wide = useWide();
  const [areas, setAreas] = useState(false);
  const attention = useAttention(workspace, revision);
  const zone = profile.timezone;
  const available = allowedGroups(overview);
  const sections = available.flatMap(([, list]) => list);
  const section: Section | undefined = (sections.find(
    ([id]) => id === address.section,
  ) ?? sections[0])?.[0];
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
    projects: new Map(
      overview.projects.map((project) => [project.id, project]),
    ),
    events: [],
    zone,
    today: localEventDay(new Date().toISOString(), zone),
    revision,
    refresh,
    open,
  };
  function content(sheet: string, index: number) {
    const [kind, id] = splitSheet(sheet);
    // A finished form must not come back with the Back button.
    const created = (next: string) =>
      go({ sheets: [...sheets.slice(0, index), next] }, true);
    if (kind === "member") return <MemberSheet key={id} id={id} />;
    if (kind === "handover") return <HandoverSheet key={id} id={id} />;
    if (kind === "team") return <TeamSheet key={id} {...{ id, created }} />;
    if (kind === "department")
      return <DepartmentSheet key={id} {...{ id, created }} />;
    return <ResourceSheet kind={kind} id={id} color="none" />;
  }
  const choose = (next: string) =>
    go({ section: next, ...noFilters, sheets: [] });
  const filter = {
    value: address.state,
    change: (state: string) => go({ state }, true),
  };
  const spine = sheets.length > (wide ? 1 : 0);
  return (
    <ScreenProvider value={context}>
      <div className="shell">
        <Rail {...{ profile, workspace, overview }} current="Amministrazione" />
        {areas ? (
          <Areas
            {...{ profile, workspace, overview }}
            current="Amministrazione"
          />
        ) : (
          <main className={"shelf" + (sheets.length ? " with-sheet" : "")}>
            <section
              className="panel library"
              aria-label="Amministrazione"
              data-color="none"
              data-spine={spine || undefined}
            >
              {spine ? (
                <button type="button" className="spine" onClick={() => keep(0)}>
                  <span className="visually-hidden">Torna a </span>
                  <span className="spine-title">Amministrazione</span>
                </button>
              ) : !section ? (
                <p className="project-wait">
                  In questo workspace non hai deleghe di amministrazione.
                </p>
              ) : (
                <div className="library-body">
                  <nav className="places" aria-label="Sezioni">
                    {available.map(([title, list]) => (
                      <section key={title}>
                        <h2>{title}</h2>
                        <ul>
                          {list.map(([id, label]) => (
                            <li key={id} data-color="none">
                              <button
                                type="button"
                                aria-current={
                                  id === section ? "true" : undefined
                                }
                                onClick={() => choose(id)}
                              >
                                {label}
                              </button>
                            </li>
                          ))}
                        </ul>
                      </section>
                    ))}
                  </nav>
                  <div className="library-main" key={section}>
                    <label className="places-choice">
                      <span className="visually-hidden">Sezione</span>
                      <select
                        className="input"
                        value={section}
                        onChange={({ target }) => choose(target.value)}
                      >
                        {available.map(([title, list]) => (
                          <optgroup key={title} label={title}>
                            {list.map(([id, label]) => (
                              <option key={id} value={id}>
                                {label}
                              </option>
                            ))}
                          </optgroup>
                        ))}
                      </select>
                    </label>
                    {stale && <Stale retry={refresh} />}
                    {section === "people" && (
                      <People
                        filters={address}
                        change={(filters) => go(filters, true)}
                      />
                    )}
                    {section === "invitations" && (
                      <Invitations
                        state={address.state}
                        change={filter.change}
                      />
                    )}
                    {section === "teams" && <Teams />}
                    {section === "modules" && <Modules />}
                    {section === "publishers" && <Publishers />}
                    {section === "timezone" && <TimeZone />}
                    {section === "workflow" && <Workflow />}
                    {section === "access-log" && <AccessRegister {...filter} />}
                    {section === "settings-log" && (
                      <SettingsRegister {...filter} />
                    )}
                  </div>
                </div>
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
    </ScreenProvider>
  );
}
