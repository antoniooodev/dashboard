"use client";

import { useSearchParams } from "next/navigation";
import { useCallback, useMemo } from "react";
import { localEventDay } from "../../model";
import { t } from "../../text";
import { useAttention } from "../attention";
import { PhoneNav } from "../phone-nav";
import { Areas, Rail, useAreas, vaultOff } from "../rail";
import { AreaPanel, ScreenHead } from "../screen-head";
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
import { ScreenProvider, type WorkspaceContext } from "../workspace";
import { VaultSlot } from "./frame";

export default function VaultPage() {
  const parameters = useSearchParams();
  const choose = useCallback((workspace: string) => {
    history.replaceState(null, "", "?" + new URLSearchParams({ w: workspace }));
  }, []);
  return (
    <WorkspaceSession
      wanted={parameters.get("w")}
      choose={choose}
      subject={t("the vault")}
    >
      {(session) => (
        <VaultScreen
          key={session.workspace}
          {...session}
          sheets={parameters.getAll("sheet").slice(0, maximumSheets)}
        />
      )}
    </WorkspaceSession>
  );
}

/** The vault belongs to the person, so it is the same in every workspace. */
function VaultScreen({
  workspace,
  profile,
  overview,
  revision,
  refresh,
  sheets,
}: Session & { sheets: string[] }) {
  const wide = useWide();
  const [areas, setAreas] = useAreas();
  const attention = useAttention(workspace, revision);
  const zone = profile.timezone;
  const origin = profile.personal_vault_preview_url;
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
  const rail = { profile, workspace, overview, current: "vault" as const };
  return (
    <ScreenProvider value={context}>
      <div className="shell">
        <Rail {...rail} />
        {areas ? (
          <Areas {...rail} />
        ) : (
          <main className={"shelf" + (beside(sheets) ? " with-sheet" : "")}>
            <AreaPanel
              label={t("Vault")}
              object="vault"
              className={origin ? "vault-panel" : ""}
              spine={beside(sheets) > (wide ? 1 : 0)}
              reopen={() => keep(0)}
            >
              {origin ? (
                <VaultSlot origin={origin} />
              ) : (
                <>
                  <ScreenHead object="vault" title={t("Vault")} />
                  <div className="screen-body">
                    <p>{t(vaultOff)}</p>
                  </div>
                </>
              )}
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
