"use client";

import type { Overview, Profile } from "../model";
import { Icon } from "./icons";
import { Face } from "./person";
import { Reminders } from "./reminders";
import { profileScreen, ScreenLink, SearchLink } from "./screen-link";
import { SignOut } from "./sign-out";
import { chooseTheme, useDark } from "./theme-choice";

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
  Attività: "/attivita",
  Progetti: "/progetti",
  Agenda: "/agenda",
  Documenti: "/documenti",
  Spese: "/spese",
  Riunioni: "/riunioni",
  Messaggi: "/messaggi",
  Numeri: "/numeri",
  Cerca: "/cerca",
  Amministrazione: "/amministrazione",
  Profilo: "/profilo",
} as const;
/** The vault runs on its own origin and shares nothing but this link. */
const vaultScreen = (origin: string) => origin + "/en/dashboard/cassaforte";
const vaultOff =
  "La Cassaforte delle password è spenta in questa installazione. Se dovrebbe esserci, avvisa chi gestisce Forma.";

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
    ["Attività", screens.Attività + "?w=" + workspace, modules.tasks],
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
    ["Numeri", screens.Numeri + "?w=" + workspace, true],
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
  overview.taskWorkflow?.can_manage ||
  overview.canReadMembershipAudit ||
  overview.canReadWorkspaceSettingsAudit;

/** One grant is enough. The console shows only the matching sections. */
const governs = (profile: Profile) =>
  profile.platform_ownership_role ||
  profile.delegated_workspaces?.length ||
  profile.can_manage_platform_workspaces ||
  profile.can_manage_platform_holdings ||
  profile.can_read_platform_audit ||
  profile.can_read_platform_recovery ||
  profile.can_review_platform_operations;

function WorkspaceItems({ profile, workspace, overview, current }: RailProps) {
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
      {governs(profile) && (
        <ScreenLink className="menu-item divided" href="/piattaforma">
          Console della piattaforma
        </ScreenLink>
      )}
    </>
  );
}

function AccountItems({ workspace }: { workspace: string }) {
  const dark = useDark();
  return (
    <>
      <ScreenLink className="menu-item" href={profileScreen(workspace)}>
        Profilo e sicurezza
      </ScreenLink>
      <ScreenLink
        className="menu-item"
        href={profileScreen(workspace, { section: "inbox" })}
      >
        Avvisi ricevuti
      </ScreenLink>
      <button
        type="button"
        className="menu-item divided"
        onClick={() => chooseTheme(dark ? "light" : "dark")}
      >
        {dark ? "Passa al tema chiaro" : "Passa al tema scuro"}
      </button>
      <SignOut className="menu-item divided" />
    </>
  );
}

export function Rail({ profile, workspace, overview, current }: RailProps) {
  const name =
    profile.workspaces.find(({ id }) => id === workspace)?.name ?? "Workspace";
  return (
    <>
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
          {profile.personal_vault_preview_url ? (
            <a
              className="rail-vault"
              href={vaultScreen(profile.personal_vault_preview_url)}
              rel="noreferrer"
              title="Cassaforte"
            >
              <Icon name="vault" size={22} />
              <span>Cassaforte</span>
            </a>
          ) : (
            <>
              <button
                type="button"
                className="rail-vault"
                popoverTarget="vault-off"
                title="Cassaforte"
              >
                <Icon name="vault" size={22} />
                <span>Cassaforte</span>
              </button>
              <div id="vault-off" popover="auto" className="drawer right">
                <p className="menu-note">{vaultOff}</p>
              </div>
            </>
          )}
          <button type="button" className="avatar" popoverTarget="account-menu">
            <Face
              person={{
                id: profile.account_id,
                name: profile.name,
                photo: profile.photo,
              }}
              workspace={workspace}
            />
            <span className="visually-hidden">Profilo di {profile.name}</span>
          </button>
          <div id="account-menu" popover="auto" className="drawer right">
            <AccountItems workspace={workspace} />
          </div>
        </div>
      </header>
      <Reminders {...{ profile, workspace, overview }} />
    </>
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
      {!profile.personal_vault_preview_url && (
        <p className="menu-note">{vaultOff}</p>
      )}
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
