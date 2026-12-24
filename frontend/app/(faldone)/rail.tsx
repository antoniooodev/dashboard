"use client";

import { useState } from "react";
import { request, type Overview, type Profile } from "../model";
import { Icon } from "./icons";
import { ScreenLink, SearchLink } from "./screen-link";
import { previousScreen } from "./workspace";

export function initials(name: string) {
  const words = name.trim().split(/\s+/);
  return (
    words.length > 1 ? words[0][0] + words[1][0] : name.trim().slice(0, 2)
  )
    .toUpperCase()
    .slice(0, 2);
}

const screens = {
  Settimana: "/settimana",
  Progetti: "/progetti",
  Agenda: "/agenda",
  Documenti: "/documenti",
  Spese: "/spese",
  Riunioni: "/riunioni",
  Messaggi: "/messaggi",
  Cerca: "/cerca",
  Amministrazione: "/amministrazione",
} as const;
/** The vault runs on its own origin and shares nothing but this link. */
const vaultScreen = (origin: string) => origin + "/en/dashboard/cassaforte";

interface RailProps {
  profile: Profile;
  workspace: string;
  overview: Overview;
  current: keyof typeof screens;
}

/** Areas follow the enabled modules. */
function areaLinks(workspace: string, { modules }: Overview) {
  return [
    ["Settimana", screens.Settimana + "?w=" + workspace, true],
    ["Progetti", screens.Progetti + "?w=" + workspace, modules.projects],
    [
      "Agenda",
      screens.Agenda + "?w=" + workspace,
      modules.calendar || modules.tasks,
    ],
    [
      "Documenti",
      screens.Documenti + "?w=" + workspace,
      modules.notes || modules.storage,
    ],
    ["Spese", screens.Spese + "?w=" + workspace, modules.finance],
    ["Riunioni", screens.Riunioni + "?w=" + workspace, modules.meetings],
    ["Messaggi", screens.Messaggi + "?w=" + workspace, modules.chat],
  ].filter(([, , available]) => available) as [string, string, true][];
}

/** One delegation is enough. The screen shows only the matching sections. */
const administers = (overview: Overview) =>
  overview.canReadMemberDirectory ||
  overview.canManageInvitations ||
  overview.canManageWorkspaceTeams ||
  overview.canManageWorkspaceModules ||
  overview.canManageCalendarPublishers ||
  overview.canManageWorkspaceTimezone ||
  overview.canReadMembershipAudit ||
  overview.canReadWorkspaceSettingsAudit;

function consoleLink(profile: Profile) {
  if (profile.platform_ownership_role === "owner")
    return "/panoramica-piattaforma";
  if (profile.platform_ownership_role) return "/ruoli-piattaforma";
  if (profile.can_manage_platform_workspaces) return "/gestione-workspace";
  if (profile.can_manage_platform_holdings) return "/gestione-holding";
  if (profile.can_read_platform_audit) return "/audit-piattaforma";
  if (profile.can_read_platform_recovery) return "/backup-e-ripristino";
  return null;
}

function WorkspaceItems({ profile, workspace, overview, current }: RailProps) {
  const platform = consoleLink(profile);
  return (
    <>
      {profile.workspaces.map(({ id, name }) => (
        <ScreenLink
          key={id}
          className="menu-item"
          href={screens[current] + "?w=" + id}
          aria-current={id === workspace ? "true" : undefined}
        >
          {name}
          {id === workspace && ", qui ora"}
        </ScreenLink>
      ))}
      {administers(overview) && (
        <ScreenLink
          className="menu-item divided"
          href={screens.Amministrazione + "?w=" + workspace}
          aria-current={current === "Amministrazione" ? "page" : undefined}
        >
          Amministrazione
        </ScreenLink>
      )}
      {platform && (
        <a className="menu-item divided" href={platform}>
          Console della piattaforma
        </a>
      )}
    </>
  );
}

function AccountItems({ workspace }: { workspace: string }) {
  // Rendered only after the profile loads, so the document is available.
  const [dark, setDark] = useState(
    () => document.documentElement.dataset.theme === "dark",
  );
  const [problem, setProblem] = useState("");
  function switchTheme() {
    const next = dark ? "light" : "dark";
    localStorage.setItem("theme", next);
    document.documentElement.dataset.theme = next;
    setDark(!dark);
  }
  async function signOut() {
    setProblem("");
    try {
      const result = await request<
        { providerLogoutUrl: string | null } | undefined
      >("auth/logout", {
        method: "POST",
        body: JSON.stringify({ provider: true }),
      });
      sessionStorage.setItem("signed-out", "1");
      location.assign(
        result
          ? (result.providerLogoutUrl ?? "/?logout=provider-unavailable")
          : "/",
      );
    } catch {
      setProblem("Disconnessione non riuscita. Riprova.");
    }
  }
  return (
    <>
      <button type="button" className="menu-item" onClick={switchTheme}>
        {dark ? "Passa al tema chiaro" : "Passa al tema scuro"}
      </button>
      <a className="menu-item" href={previousScreen(workspace, {})}>
        Interfaccia precedente
      </a>
      <button
        type="button"
        className="menu-item divided"
        onClick={() => void signOut()}
      >
        Esci
      </button>
      {problem && (
        <p className="menu-item" role="alert">
          {problem}
        </p>
      )}
    </>
  );
}

export function Rail({ profile, workspace, overview, current }: RailProps) {
  const name =
    profile.workspaces.find(({ id }) => id === workspace)?.name ?? "Workspace";
  return (
    <header className="rail">
      <button
        type="button"
        className="rail-workspace"
        popoverTarget="workspace-menu"
      >
        <span className="monogram" aria-hidden="true">
          {overview.branding?.monogram ?? initials(name)}
        </span>
        <span>{name}</span>
        <Icon name="chevronDown" size={12} />
      </button>
      <div id="workspace-menu" popover="auto" className="drawer">
        <WorkspaceItems
          profile={profile}
          workspace={workspace}
          overview={overview}
          current={current}
        />
      </div>
      <nav aria-label="Aree">
        {areaLinks(workspace, overview).map(([label, href]) => (
          <ScreenLink
            key={label}
            href={href}
            aria-current={label === current ? "page" : undefined}
          >
            {label}
          </ScreenLink>
        ))}
      </nav>
      <div className="rail-tools">
        <SearchLink className="rail-search" workspace={workspace}>
          <Icon name="search" />
          <span>Cerca</span>
          <kbd aria-hidden="true">⌘K</kbd>
        </SearchLink>
        {profile.personal_vault_preview_url && (
          <a
            className="square"
            href={vaultScreen(profile.personal_vault_preview_url)}
            rel="noreferrer"
            aria-label="Apri la cassaforte"
          >
            <Icon name="vault" size={22} />
          </a>
        )}
        <button type="button" className="avatar" popoverTarget="account-menu">
          <span aria-hidden="true">{initials(profile.name)}</span>
          <span className="visually-hidden">Profilo di {profile.name}</span>
        </button>
        <div id="account-menu" popover="auto" className="drawer right">
          <AccountItems workspace={workspace} />
        </div>
      </div>
    </header>
  );
}

/** Phone replacement for the rail: areas, workspaces and account. */
export function Areas({ profile, workspace, overview, current }: RailProps) {
  return (
    <main className="areas">
      <h1>Aree</h1>
      <nav aria-label="Aree">
        {areaLinks(workspace, overview).map(([label, href]) => (
          <ScreenLink
            key={label}
            className="menu-item"
            href={href}
            aria-current={label === current ? "page" : undefined}
          >
            {label}
          </ScreenLink>
        ))}
        {profile.personal_vault_preview_url && (
          <a
            className="menu-item"
            href={vaultScreen(profile.personal_vault_preview_url)}
            rel="noreferrer"
          >
            Cassaforte
          </a>
        )}
      </nav>
      <h2>Workspace</h2>
      <WorkspaceItems
        profile={profile}
        workspace={workspace}
        overview={overview}
        current={current}
      />
      <h2>{profile.name}</h2>
      <AccountItems workspace={workspace} />
    </main>
  );
}
