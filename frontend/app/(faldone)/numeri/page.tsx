"use client";

import { useSearchParams } from "next/navigation";
import { useCallback, useMemo } from "react";
import { localEventDay } from "../../model";
import { t } from "../../text";
import { useAttention } from "../attention";
import { PhoneNav } from "../phone-nav";
import { AreaPanel, ScreenHead } from "../screen-head";
import { Stale } from "../progetti/stale";
import { Areas, Rail, useAreas } from "../rail";
import { WorkspaceSession, type Session } from "../session";
import { SheetStack } from "../sheet-stack";
import { ResourceSheet } from "../sheets";
import {
  beside,
  maximumSheets,
  showSheets,
  splitSheet,
  useFocusReturn,
  useShelfKeys,
  useWide,
} from "../shelf";
import { isDay } from "../week";
import { ScreenProvider, type WorkspaceContext } from "../workspace";
import { Counts, Updated } from "./counts";
import { validPeriod } from "./activity";
import { ActivityReport, periods, type Scope } from "./report";

const initial: Scope = {
  project: "",
  team: "",
  from: "",
  through: "",
  days: "30",
  view: "",
};
const identifier = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;

/** The address holds the period and the filters, so a report can be shared. */
function useNumbersAddress() {
  const parameters = useSearchParams();
  const go = useCallback((change: Partial<Scope> & { workspace?: string }) => {
    const { workspace, ...scope } = change;
    const next = new URLSearchParams(location.search);
    if (workspace) next.set("w", workspace);
    for (const [key, value] of Object.entries(scope)) {
      if (value && value !== initial[key as keyof Scope]) next.set(key, value);
      else next.delete(key);
    }
    history.replaceState(null, "", "?" + next);
  }, []);
  const id = (name: string) => {
    const value = parameters.get(name) ?? "";
    return identifier.test(value) ? value : "";
  };
  const from = parameters.get("from");
  const through = parameters.get("through");
  const custom = isDay(from) && isDay(through) && validPeriod(from, through);
  const days = parameters.get("days") ?? "";
  const scope: Scope = {
    project: id("project"),
    team: id("team"),
    from: custom ? from : "",
    through: custom ? through : "",
    days: periods.includes(days) ? days : initial.days,
    view: parameters.get("view") === "table" ? "table" : "",
  };
  const sheets = parameters.getAll("sheet").slice(0, maximumSheets);
  return { workspace: parameters.get("w"), scope, sheets, go };
}

export default function NumbersPage() {
  const { workspace: wanted, scope, sheets, go } = useNumbersAddress();
  const choose = useCallback(
    (workspace: string) => go({ ...initial, workspace }),
    [go],
  );
  return (
    <WorkspaceSession
      wanted={wanted}
      choose={choose}
      subject={t("the numbers")}
    >
      {(session) => (
        <Numbers
          key={session.workspace}
          {...session}
          {...{ scope, sheets }}
          change={go}
        />
      )}
    </WorkspaceSession>
  );
}

function Numbers({
  workspace,
  profile,
  overview,
  stale,
  revision,
  refresh,
  scope,
  sheets,
  change,
}: Session & {
  scope: Scope;
  sheets: string[];
  change: (next: Partial<Scope>) => void;
}) {
  const wide = useWide();
  const [areas, setAreas] = useAreas();
  const attention = useAttention(workspace, revision);
  const zone = profile.timezone;
  const projects = useMemo(
    () => new Map(overview.projects.map((project) => [project.id, project])),
    [overview.projects],
  );
  const open = (sheet: string, after = -1) =>
    showSheets([...sheets.slice(0, after + 1), sheet].slice(-maximumSheets));
  const keep = (count: number) => showSheets(sheets.slice(0, count));
  useFocusReturn(sheets);
  useShelfKeys(workspace, sheets, keep);
  const context: WorkspaceContext = {
    id: workspace,
    profile,
    overview,
    projects,
    events: [],
    zone,
    today: localEventDay(new Date().toISOString(), zone),
    revision,
    refresh,
    open,
  };
  function content(sheet: string) {
    const [kind, id] = splitSheet(sheet);
    return <ResourceSheet kind={kind} id={id} />;
  }
  const rail = { profile, workspace, overview, current: "numbers" as const };
  return (
    <ScreenProvider value={context}>
      <div className="shell">
        <Rail {...rail} />
        {areas ? (
          <Areas {...rail} />
        ) : (
          <main className={"shelf" + (beside(sheets) ? " with-sheet" : "")}>
            <AreaPanel
              label={t("Numbers")}
              object="numbers"
              spine={beside(sheets) > (wide ? 1 : 0)}
              reopen={() => keep(0)}
            >
              <ScreenHead
                object="numbers"
                title={t("Numbers")}
                summary={<Updated />}
              />
              <div className="screen-body numbers">
                {stale && <Stale retry={refresh} />}
                <Counts />
                {overview.modules.tasks && overview.modules.projects && (
                  <ActivityReport scope={scope} change={change} />
                )}
              </div>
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
