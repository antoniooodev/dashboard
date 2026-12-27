"use client";

import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { useAccountLanguage } from "../../language";
import { localEventDay, type Profile } from "../../model";
import { type Message, msg, t } from "../../text";
import { AreaObject } from "../art";
import { SectionTabs } from "../places";
import { Stale } from "../progetti/stale";
import { ScreenLink } from "../screen-link";
import { FreshSignIn } from "../sheet";
import { AreaPanel } from "../screen-head";
import { SheetStack } from "../sheet-stack";
import {
  beside,
  maximumSheets,
  splitSheet,
  useFocusReturn,
  useShelfKeys,
  useWide,
} from "../shelf";
import { ScreenProvider, useResource, type ScreenContext } from "../workspace";
import { CopySheet } from "./copy-sheet";
import { WorkspaceDefaults } from "./defaults";
import { Delegations, HandoverDelegation } from "./delegations";
import { DomainSheet } from "./domain-sheet";
import { Backups, Health } from "./health";
import { KeysSheet } from "./keys-sheet";
import { GovernanceLog, LogSheet, ScopedLogs } from "./logs";
import { LookSheet } from "./look-sheet";
import {
  OperationsSheet,
  Signatures,
  type AwaitingOperation,
} from "./operations";
import { OwnershipSection, PasswordHelp } from "./ownership";
import { CreatePlace, Places, PlaceSheet } from "./places";
import { ReportSheet } from "./report-sheet";
import { CustomRoleSheet, RolesSheet, RoleWorkspaces } from "./roles";

const isOwner = (profile: Profile) =>
  profile.platform_ownership_role === "owner";
/** Every section needs its own grant. The service checks it again. */
const groups: [Message, [string, Message, (profile: Profile) => unknown][]][] =
  [
    [
      msg("Workspace"),
      [
        [
          "workspaces",
          msg("Workspaces"),
          (own) => own.can_manage_platform_workspaces,
        ],
        [
          "holdings",
          msg("Holdings"),
          (own) => own.can_manage_platform_holdings,
        ],
        ["defaults", msg("Starting values"), isOwner],
      ],
    ],
    [
      msg("Roles and delegations"),
      [
        ["delegations", msg("Delegations"), isOwner],
        [
          "roles",
          msg("Roles in workspaces"),
          (own) => isOwner(own) || own.delegated_workspaces?.length,
        ],
        ["handover", msg("Handover"), isOwner],
        ["ownership", msg("Owner"), (own) => own.platform_ownership_role],
        ["passwords", msg("Password"), isOwner],
      ],
    ],
    [
      msg("Health and restores"),
      [
        ["health", msg("Health"), isOwner],
        [
          "backups",
          msg("Backups and checks"),
          (own) => own.can_read_platform_recovery,
        ],
      ],
    ],
    [
      msg("Log"),
      [
        ["log", msg("Platform"), isOwner],
        ["logs", msg("Entrusted to you"), (own) => own.can_read_platform_audit],
      ],
    ],
  ];
const sections: Record<string, React.ComponentType> = {
  workspaces: () => <Places kind="workspace" />,
  holdings: () => <Places kind="holding" />,
  defaults: WorkspaceDefaults,
  delegations: Delegations,
  roles: RoleWorkspaces,
  handover: HandoverDelegation,
  ownership: OwnershipSection,
  passwords: PasswordHelp,
  health: Health,
  backups: Backups,
  log: GovernanceLog,
  logs: ScopedLogs,
};

/** The address holds the section and the open sheets. */
function useConsoleAddress() {
  const parameters = useSearchParams();
  const go = useCallback(
    (change: { section?: string; sheets?: string[] }, replace = false) => {
      const next = new URLSearchParams(location.search);
      if (change.section) next.set("section", change.section);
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
  return {
    section: parameters.get("section") ?? "",
    sheets: parameters.getAll("sheet").slice(0, maximumSheets),
    go,
  };
}

/** Governance needs no workspace: some operators belong to none. */
export default function PlatformPage() {
  const [revision, setRevision] = useState(0);
  const refresh = useCallback(() => setRevision((count) => count + 1), []);
  useEffect(() => {
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [refresh]);
  const { data, error, retry } = useResource<Profile>("me", revision);
  useAccountLanguage(data);
  if (data)
    return (
      <Console
        profile={data}
        stale={error !== undefined}
        {...{ revision, refresh }}
      />
    );
  return (
    <main className="notice-page">
      {error === undefined ? (
        <p role="status" className="loading">
          {t("Loading the console…")}
        </p>
      ) : (
        <>
          <p role="alert">{t("Couldn’t load the console.")}</p>
          <button type="button" className="button" onClick={retry}>
            {t("Try again")}
          </button>
        </>
      )}
    </main>
  );
}

const noSearch = { focus() {}, leave() {} };

function Console({
  profile,
  stale,
  revision,
  refresh,
}: {
  profile: Profile;
  stale: boolean;
  revision: number;
  refresh: () => void;
}) {
  const { section: wanted, sheets, go } = useConsoleAddress();
  const wide = useWide();
  const available = groups
    .map(
      ([title, list]) =>
        [title, list.filter(([, , allowed]) => allowed(profile))] as const,
    )
    .filter(([, list]) => list.length > 0);
  const group =
    available.find(([, list]) => list.some(([id]) => id === wanted)) ??
    available[0];
  const section = group?.[1].find(([id]) => id === wanted) ?? group?.[1][0];
  const awaiting = useResource<{ items: AwaitingOperation[] }>(
    profile.can_review_platform_operations
      ? "platform/operations/awaiting"
      : null,
    revision,
  );
  const open = (sheet: string, after = -1) =>
    go({
      sheets: [...sheets.slice(0, after + 1), sheet].slice(-maximumSheets),
    });
  const keep = (count: number) => go({ sheets: sheets.slice(0, count) });
  const choose = (next: string) => go({ section: next, sheets: [] });
  useFocusReturn(sheets);
  // The search belongs to a workspace, so its keys do nothing here.
  useShelfKeys("", sheets, keep, noSearch);

  const context: ScreenContext = {
    profile,
    zone: profile.timezone,
    today: localEventDay(new Date().toISOString(), profile.timezone),
    revision,
    refresh,
    open,
  };
  function content(sheet: string, index: number) {
    const [kind, id] = splitSheet(sheet);
    // A finished form must not come back with the Back button.
    const created = (next: string) =>
      go({ sheets: [...sheets.slice(0, index), next] }, true);
    if (kind === "workspace" || kind === "holding")
      return id === "new" ? (
        <CreatePlace {...{ kind, created }} />
      ) : (
        <PlaceSheet key={id} {...{ kind, id }} />
      );
    const workspace = id;
    if (kind === "roles") return <RolesSheet key={id} workspace={id} />;
    if (kind === "look") return <LookSheet key={id} workspace={id} />;
    if (kind === "domain") return <DomainSheet key={id} workspace={id} />;
    if (kind === "operations")
      return <OperationsSheet key={id} workspace={id} />;
    if (kind === "keys") return <KeysSheet key={id} workspace={id} />;
    if (kind === "copy")
      return <CopySheet key={id} {...{ workspace, created }} />;
    if (kind === "report") return <ReportSheet key={id} holding={id} />;
    const [first, second] = splitSheet(id);
    if (kind === "custom")
      return (
        <CustomRoleSheet
          key={second}
          workspace={first}
          id={second}
          created={created}
        />
      );
    if (kind === "log" && (first === "workspace" || first === "holding"))
      return <LogSheet key={second} kind={first} id={second} />;
    return null;
  }

  const Section = section && sections[section[0]];
  const spine = beside(sheets) > (wide ? 1 : 0);
  const reviewing = profile.can_review_platform_operations;
  const nominee = profile.platform_ownership_role === "nominee";
  const tabs = group && group[1].length > 1 && (
    <nav className="choices section-tabs" aria-label={t(group[0])}>
      {group[1].map(([id, label]) => (
        <button
          key={id}
          type="button"
          aria-pressed={id === section?.[0]}
          onClick={() => choose(id)}
        >
          {t(label)}
        </button>
      ))}
    </nav>
  );
  return (
    <ScreenProvider value={context}>
      <div className="shell plain night">
        <header className="plain-rail">
          <AreaObject name="platform" />
          <span>{t("Platform")}</span>
          {available.length > 0 && (
            <nav className="choices track" aria-label={t("Console")}>
              {available.map(([title, list]) => (
                <button
                  key={t(title)}
                  type="button"
                  aria-current={title === group?.[0] ? "page" : undefined}
                  onClick={() => choose(list[0][0])}
                >
                  {t(title)}
                </button>
              ))}
            </nav>
          )}
          <ScreenLink
            className="button"
            href={profile.workspaces.length ? "/settimana" : "/"}
          >
            {t("Leave the console")}
          </ScreenLink>
        </header>
        <main className={"shelf" + (beside(sheets) ? " with-sheet" : "")}>
          {/* Somebody who only signs sees nothing else. */}
          {(Section || !reviewing) && (
            <AreaPanel
              label={t("Platform")}
              title={group && t(group[0])}
              object="platform"
              spine={spine}
              reopen={() => keep(0)}
              key={section?.[0]}
            >
              {stale && <Stale retry={refresh} />}
              {Section ? (
                <SectionTabs value={tabs}>
                  <Section />
                </SectionTabs>
              ) : (
                <div className="empty">
                  <AreaObject name="platform" />
                  <p role="status">
                    {t("You have no delegations on the platform.")}
                  </p>
                </div>
              )}
            </AreaPanel>
          )}
          {reviewing && awaiting.error === 428 ? (
            <aside
              className="signatures"
              aria-label={t("Waiting for your signature")}
            >
              <div className="queue-card">
                <p>
                  {Section
                    ? t(
                        "Confirm your sign-in to see if there is anything to sign.",
                      )
                    : t(
                        "To see what there is to sign, you need a recent sign-in with two-step verification.",
                      )}
                </p>
                {!Section && <FreshSignIn reason="" confirmed={refresh} />}
              </div>
            </aside>
          ) : (
            <Signatures
              items={awaiting.data?.items ?? []}
              offer={
                nominee && section?.[0] !== "ownership"
                  ? () => choose("ownership")
                  : undefined
              }
            />
          )}
          <SheetStack {...{ sheets, context, open, keep, content }} />
        </main>
      </div>
    </ScreenProvider>
  );
}
