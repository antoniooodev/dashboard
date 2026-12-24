"use client";

import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { localEventDay, type Profile } from "../../model";
import { Stale } from "../progetti/stale";
import { ScreenLink } from "../screen-link";
import { FreshSignIn } from "../sheet";
import { SheetStack } from "../sheet-stack";
import {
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
const groups: [string, [string, string, (profile: Profile) => unknown][]][] = [
  [
    "Workspace",
    [
      ["workspaces", "Workspace", (own) => own.can_manage_platform_workspaces],
      ["holdings", "Holding", (own) => own.can_manage_platform_holdings],
      ["defaults", "Valori iniziali", isOwner],
    ],
  ],
  [
    "Ruoli e deleghe",
    [
      ["delegations", "Deleghe", isOwner],
      [
        "roles",
        "Ruoli nei workspace",
        (own) => isOwner(own) || own.delegated_workspaces?.length,
      ],
      ["handover", "Passaggio di consegne", isOwner],
      ["ownership", "Titolare", (own) => own.platform_ownership_role],
      ["passwords", "Password", isOwner],
    ],
  ],
  [
    "Salute e ripristini",
    [
      ["health", "Salute", isOwner],
      [
        "backups",
        "Backup e verifiche",
        (own) => own.can_read_platform_recovery,
      ],
    ],
  ],
  [
    "Registro",
    [
      ["log", "Piattaforma", isOwner],
      ["logs", "Affidati a te", (own) => own.can_read_platform_audit],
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
        <p role="status">Carico la console…</p>
      ) : (
        <>
          <p role="alert">Non riesco a caricare la console.</p>
          <button type="button" className="button" onClick={retry}>
            Riprova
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
  const spine = sheets.length > (wide ? 1 : 0);
  const reviewing = profile.can_review_platform_operations;
  const nominee = profile.platform_ownership_role === "nominee";
  return (
    <ScreenProvider value={context}>
      <div className="shell console">
        <header className="console-rail">
          <span className="console-name">Piattaforma</span>
          <nav aria-label="Console">
            {available.map(([title, list]) => (
              <button
                key={title}
                type="button"
                aria-current={title === group?.[0] ? "page" : undefined}
                onClick={() => choose(list[0][0])}
              >
                {title}
              </button>
            ))}
          </nav>
          <ScreenLink
            className="console-exit"
            href={profile.workspaces.length ? "/settimana" : "/"}
          >
            Esci dalla console
          </ScreenLink>
        </header>
        <main className={"shelf" + (sheets.length ? " with-sheet" : "")}>
          <section
            className="panel library"
            aria-label="Piattaforma"
            data-color="none"
            data-spine={spine || undefined}
          >
            {spine ? (
              <button type="button" className="spine" onClick={() => keep(0)}>
                <span className="visually-hidden">Torna a </span>
                <span className="spine-title">{group?.[0]}</span>
              </button>
            ) : (
              <div className="console-body" data-alone={!Section || undefined}>
                <div
                  className="library-main"
                  hidden={!Section && reviewing}
                  // A section of plain text still scrolls with the keyboard.
                  tabIndex={group && group[1].length > 1 ? undefined : 0}
                >
                  {stale && <Stale retry={refresh} />}
                  {group && group[1].length > 1 && (
                    <nav className="choices" aria-label={group[0]}>
                      {group[1].map(([id, label]) => (
                        <button
                          key={id}
                          type="button"
                          aria-pressed={id === section?.[0]}
                          onClick={() => choose(id)}
                        >
                          {label}
                        </button>
                      ))}
                    </nav>
                  )}
                  {Section ? (
                    <Section key={section[0]} />
                  ) : (
                    !reviewing && <p>Non hai deleghe sulla piattaforma.</p>
                  )}
                </div>
                {reviewing && awaiting.error === 428 ? (
                  <aside
                    className="signatures"
                    aria-label="Aspetta la tua firma"
                  >
                    <p>
                      {Section
                        ? "Conferma l’accesso per vedere se c’è qualcosa da firmare."
                        : "Per vedere che cosa c’è da firmare serve un accesso recente con doppia verifica."}
                    </p>
                    {!Section && <FreshSignIn reason="" confirmed={refresh} />}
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
              </div>
            )}
          </section>
          <SheetStack {...{ sheets, context, open, keep, content }} />
        </main>
      </div>
    </ScreenProvider>
  );
}
