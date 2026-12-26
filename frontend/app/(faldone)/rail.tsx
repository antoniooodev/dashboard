"use client";

import type { Overview, Profile } from "../model";
import { AreaObject, type Area } from "./art";
import { CreateButton, CreateMenu } from "./create-menu";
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
  Magazzino: "/magazzino",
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

/** Areas follow the enabled modules. The groups are work, archive and people. */
function areaLinks(workspace: string, { modules }: Overview) {
  const areas: [
    keyof typeof screens,
    Area,
    boolean | undefined,
    apart?: boolean,
  ][] = [
    ["Settimana", "week", true],
    ["Attività", "tasks", modules.tasks],
    ["Progetti", "projects", modules.projects],
    ["Agenda", "calendar", modules.calendar || modules.tasks],
    ["Documenti", "documents", modules.notes || modules.storage, true],
    ["Spese", "expenses", modules.finance],
    ["Magazzino", "warehouse", modules.warehouse],
    ["Numeri", "numbers", true],
    ["Messaggi", "messages", modules.chat, true],
    ["Riunioni", "meetings", modules.meetings],
  ];
  return areas
    .filter(([, , available]) => available)
    .map(([label, object, , apart]) => ({
      label,
      object,
      apart: apart ?? false,
      href: screens[label] + "?w=" + workspace,
    }));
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
      <SignOut className="menu-item divided" />
    </>
  );
}

export function ThemeButton() {
  const dark = useDark();
  return (
    <button
      type="button"
      className="square bare"
      aria-label={dark ? "Passa al tema chiaro" : "Passa al tema scuro"}
      onClick={() => chooseTheme(dark ? "light" : "dark")}
    >
      <Icon name={dark ? "sun" : "moon"} />
    </button>
  );
}

/** The menu of every screen: areas on the side, tools above. */
export function Rail({ profile, workspace, overview, current }: RailProps) {
  const name =
    profile.workspaces.find(({ id }) => id === workspace)?.name ?? "Workspace";
  const vault = profile.personal_vault_preview_url;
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
          <Icon name="chevronDown" size={16} />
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
          {areaLinks(workspace, overview).map(
            ({ label, object, href, apart }) => (
              <ScreenLink
                key={label}
                className={"rail-area" + (apart ? " apart" : "")}
                href={href}
                aria-current={label === current ? "page" : undefined}
              >
                <AreaObject name={object} />
                {label}
              </ScreenLink>
            ),
          )}
          {vault ? (
            <a className="rail-area" href={vaultScreen(vault)} rel="noreferrer">
              <AreaObject name="vault" />
              Cassaforte
            </a>
          ) : (
            <button
              type="button"
              className="rail-area"
              popoverTarget="vault-off"
            >
              <AreaObject name="vault" />
              Cassaforte
            </button>
          )}
        </nav>
        {!vault && (
          <div id="vault-off" popover="auto" className="drawer">
            <p className="menu-note">{vaultOff}</p>
          </div>
        )}
        <div className="rail-tools">
          <SearchLink className="rail-search" workspace={workspace}>
            <Icon name="search" />
            <span>Cerca</span>
            <kbd aria-hidden="true">⌘K</kbd>
          </SearchLink>
          <CreateButton />
          <CreateMenu {...{ profile, workspace, overview }} />
          <ThemeButton />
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

/** Phones show the areas on a screen of their own. The bar above keeps the rest. */
export function Areas({ profile, workspace, overview, current }: RailProps) {
  const vault = profile.personal_vault_preview_url;
  return (
    <main className="areas">
      <h1>Aree</h1>
      <nav aria-label="Aree">
        {areaLinks(workspace, overview).map(({ label, object, href }) => (
          <ScreenLink
            key={label}
            className="tile-link"
            href={href}
            aria-current={label === current ? "page" : undefined}
          >
            <AreaObject name={object} />
            {label}
          </ScreenLink>
        ))}
        {vault && (
          <a className="tile-link" href={vaultScreen(vault)} rel="noreferrer">
            <AreaObject name="vault" />
            Cassaforte
          </a>
        )}
        {administers(overview) && (
          <ScreenLink
            className="tile-link row"
            href={screens.Amministrazione + "?w=" + workspace}
            aria-current={current === "Amministrazione" ? "page" : undefined}
          >
            <AreaObject name="administration" />
            Amministrazione
            <Icon name="forward" />
          </ScreenLink>
        )}
      </nav>
      {!vault && <p className="menu-note quiet">{vaultOff}</p>}
    </main>
  );
}
