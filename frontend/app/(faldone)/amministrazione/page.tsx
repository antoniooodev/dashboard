"use client";

import { useSearchParams } from "next/navigation";
import { useCallback } from "react";
import { localEventDay, type Overview } from "../../model";
import { msg, t } from "../../text";
import { AreaObject } from "../art";
import { useAttention } from "../attention";
import { PhoneNav } from "../phone-nav";
import { PlaceChoice, Places, readGroups } from "../places";
import { Stale } from "../progetti/stale";
import { Areas, Rail, useAreas } from "../rail";
import { WorkspaceSession, type Session } from "../session";
import { AreaPanel } from "../screen-head";
import { SheetStack } from "../sheet-stack";
import { ResourceSheet } from "../sheets";
import {
  beside,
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
    msg("People"),
    [
      ["people", msg("Everyone"), "canReadMemberDirectory"],
      ["invitations", msg("Invitations"), "canManageInvitations"],
      ["teams", msg("Teams and departments"), "canManageWorkspaceTeams"],
    ],
  ],
  [
    msg("Workspace"),
    [
      ["modules", msg("Modules"), "canManageWorkspaceModules"],
      ["publishers", msg("Events for everyone"), "canManageCalendarPublishers"],
      ["timezone", msg("Time zone"), "canManageWorkspaceTimezone"],
      ["workflow", msg("Task steps"), "taskWorkflow"],
    ],
  ],
  [
    msg("Log"),
    [
      ["access-log", msg("Access::log"), "canReadMembershipAudit"],
      ["settings-log", msg("Settings"), "canReadWorkspaceSettingsAudit"],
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
      subject={t("administration")}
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
  const [areas, setAreas] = useAreas();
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
    return <ResourceSheet kind={kind} id={id} />;
  }
  const choose = (next: Section) =>
    go({ section: next, ...noFilters, sheets: [] });
  const filter = {
    value: address.state,
    change: (state: string) => go({ state }, true),
  };
  const spine = beside(sheets) > (wide ? 1 : 0);
  return (
    <ScreenProvider value={context}>
      <div className="shell">
        <Rail {...{ profile, workspace, overview }} current="administration" />
        {areas ? (
          <Areas
            {...{ profile, workspace, overview }}
            current="administration"
          />
        ) : (
          <main className={"shelf" + (beside(sheets) ? " with-sheet" : "")}>
            {section && !spine && (
              <Places
                groups={readGroups(available)}
                current={section}
                choose={choose}
              />
            )}
            <AreaPanel
              label={t("Administration")}
              object="administration"
              spine={spine}
              reopen={() => keep(0)}
              key={section}
            >
              {section && (
                <PlaceChoice
                  groups={readGroups(available)}
                  current={section}
                  choose={choose}
                />
              )}
              {stale && <Stale retry={refresh} />}
              {!section && (
                <div className="empty">
                  <AreaObject name="administration" />
                  <p role="status">
                    {t(
                      "You have no administration delegations in this workspace.",
                    )}
                  </p>
                </div>
              )}
              {section === "people" && (
                <People
                  filters={address}
                  change={(filters) => go(filters, true)}
                  invite={
                    overview.canManageInvitations
                      ? () => choose("invitations")
                      : undefined
                  }
                />
              )}
              {section === "invitations" && (
                <Invitations state={address.state} change={filter.change} />
              )}
              {section === "teams" && <Teams />}
              {section === "modules" && <Modules />}
              {section === "publishers" && <Publishers />}
              {section === "timezone" && <TimeZone />}
              {section === "workflow" && <Workflow />}
              {section === "access-log" && <AccessRegister {...filter} />}
              {section === "settings-log" && <SettingsRegister {...filter} />}
            </AreaPanel>
            <SheetStack {...{ sheets, context, open, keep, content }} />
          </main>
        )}
        {(areas || beside(sheets) === 0) && (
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
