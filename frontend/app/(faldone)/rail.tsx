"use client";

import { useSearchParams } from "next/navigation";
import { useState } from "react";
import type { Overview, Profile } from "../model";
import { msg, t } from "../text";
import { AreaObject, ProjectSolid, type Area } from "./art";
import { Bell } from "./bell";
import { CreateButton, CreateMenu } from "./create-menu";
import { Finder } from "./finder";
import { Icon } from "./icons";
import { useDaySignals, type Signal } from "./day-signals";
import { useChatWindow, useWaitingChats } from "./messaggi/chat-window";
import { Face } from "./person";
import { usePreload } from "./preload";
import { Reminders } from "./reminders";
import {
  profileScreen,
  ScreenLink,
  SearchLink,
  searchScreen,
} from "./screen-link";
import { SignOut } from "./sign-out";
import { chooseTheme, useDark } from "./theme-choice";
import { useUpdates } from "./updates";

export function initials(name: string) {
  const words = name.trim().split(/\s+/);
  return (
    words.length > 1 ? words[0][0] + words[1][0] : name.trim().slice(0, 2)
  )
    .toUpperCase()
    .slice(0, 2);
}

const screens = {
  week: "/settimana",
  tasks: "/attivita",
  projects: "/progetti",
  calendar: "/agenda",
  documents: "/documenti",
  expenses: "/spese",
  warehouse: "/magazzino",
  meetings: "/riunioni",
  messages: "/messaggi",
  numbers: "/numeri",
  vault: "/cassaforte",
  search: "/cerca",
  administration: "/amministrazione",
  settings: "/profilo",
} as const;
type Screen = keyof typeof screens;
/** Areas that people can choose as the first one of a visit. */
export const areaScreens = (
  profile: Profile,
  workspace: string,
  overview: Overview,
) =>
  areaLinks(profile, workspace, overview).map(({ area, label }) => ({
    screen: screens[area],
    label,
  }));
const areaNames = {
  week: msg("Board"),
  tasks: msg("Tasks"),
  projects: msg("Projects"),
  calendar: msg("Calendar"),
  documents: msg("Documents"),
  expenses: msg("Expenses"),
  warehouse: msg("Warehouse"),
  numbers: msg("Numbers"),
  messages: msg("Messages"),
  meetings: msg("Meetings"),
  vault: msg("Vault"),
};
export const vaultOff = msg(
  "The password vault is off in this installation. If it should be there, tell the people who run Forma.",
);

interface RailProps {
  profile: Profile;
  workspace: string;
  overview: Overview;
  current: Screen;
}

/** Areas follow the enabled modules. The groups are work, archive and people. */
function areaLinks(profile: Profile, workspace: string, { modules }: Overview) {
  const areas: [
    Screen & Area & keyof typeof areaNames,
    boolean | undefined,
    apart?: boolean,
  ][] = [
    ["week", true],
    ["tasks", modules.tasks],
    ["projects", modules.projects],
    ["calendar", modules.calendar || modules.tasks],
    ["documents", modules.notes || modules.storage, true],
    ["expenses", modules.finance],
    ["warehouse", modules.warehouse],
    ["numbers", true],
    ["messages", modules.chat, true],
    ["meetings", modules.meetings],
    ["vault", Boolean(profile.personal_vault_preview_url)],
  ];
  return areas
    .filter(([, available]) => available)
    .map(([area, , apart]) => ({
      area,
      label: t(areaNames[area]),
      apart: apart ?? false,
      href: screens[area] + "?w=" + workspace,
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

/** The object of an area, its name and what it says about the day. */
function AreaLabel({
  area,
  label,
  signal,
}: {
  area: Area;
  label: string;
  signal?: Signal;
}) {
  return (
    <>
      {signal?.project ? (
        <ProjectSolid project={signal.project} />
      ) : (
        <AreaObject name={area} tone={signal?.tone} />
      )}
      {label}
      {signal && (
        <>
          {signal.note && (
            <span className="area-note" aria-hidden="true">
              {signal.note}
            </span>
          )}
          <span className="visually-hidden">
            {", "}
            {signal.says}
            {area === "tasks" && signal.note && ", " + signal.note}
          </span>
        </>
      )}
    </>
  );
}

/** Conversations count here once their button is out of the way. */
function useSignals(props: RailProps) {
  const chats = useWaitingChats();
  const signals = useDaySignals(props);
  if (chats)
    signals.messages = {
      tone: "red",
      note: String(chats),
      says: t("Conversations to read: {count}", { count: chats }),
    };
  return signals;
}

function WorkspaceItems({
  profile,
  workspace,
  current,
}: Omit<RailProps, "overview">) {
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
          {id === workspace && ", " + t("here now")}
        </ScreenLink>
      ))}
      {governs(profile) && (
        <ScreenLink className="menu-item divided" href="/piattaforma">
          {t("Platform console")}
        </ScreenLink>
      )}
    </>
  );
}

function AccountItems({ workspace }: { workspace: string }) {
  return (
    <>
      <ScreenLink className="menu-item" href={profileScreen(workspace)}>
        {t("Settings")}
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
      aria-label={
        dark ? t("Switch to the light theme") : t("Switch to the dark theme")
      }
      onClick={() => chooseTheme(dark ? "light" : "dark")}
    >
      <Icon name={dark ? "sun" : "moon"} />
    </button>
  );
}

/** The menu of every screen: areas on the side, tools above. */
export function Rail({ profile, workspace, overview, current }: RailProps) {
  const name =
    profile.workspaces.find(({ id }) => id === workspace)?.name ??
    t("Workspace");
  const vault = profile.personal_vault_preview_url;
  const areas = areaLinks(profile, workspace, overview);
  const signals = useSignals({ profile, workspace, overview, current });
  const ready = useUpdates()?.phase === "ready";
  useChatWindow({ profile, workspace, overview, current });
  usePreload(profile, workspace, overview, [
    ...areas.map(({ href }) => href),
    profileScreen(workspace),
    searchScreen(workspace),
    ...(administers(overview)
      ? [screens.administration + "?w=" + workspace]
      : []),
  ]);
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
            current={current}
          />
        </div>
        <nav aria-label={t("Areas")}>
          {areas.map(({ area, label, href, apart }) => (
            <ScreenLink
              key={area}
              className={"rail-area" + (apart ? " apart" : "")}
              href={href}
              aria-current={area === current ? "page" : undefined}
            >
              <AreaLabel area={area} label={label} signal={signals[area]} />
            </ScreenLink>
          ))}
          {!vault && (
            <button
              type="button"
              className="rail-area"
              popoverTarget="vault-off"
            >
              <AreaObject name="vault" />
              {t("Vault")}
            </button>
          )}
        </nav>
        <div className="rail-foot">
          {administers(overview) && (
            <ScreenLink
              href={screens.administration + "?w=" + workspace}
              aria-current={current === "administration" ? "page" : undefined}
              aria-label={t("Administration")}
              title={t("Administration")}
            >
              <AreaObject name="people" />
            </ScreenLink>
          )}
          <ScreenLink
            href={profileScreen(workspace, ready ? { section: "version" } : {})}
            aria-current={current === "settings" ? "page" : undefined}
            aria-label={
              t("Settings") + (ready ? ", " + t("a new version is ready") : "")
            }
            title={ready ? t("A new version is ready") : t("Settings")}
          >
            <AreaObject name="settings" tone={ready ? "green" : undefined} />
          </ScreenLink>
        </div>
        {!vault && (
          <div id="vault-off" popover="auto" className="drawer">
            <p className="menu-note">{t(vaultOff)}</p>
          </div>
        )}
        <div className="rail-tools">
          <SearchLink className="rail-search" workspace={workspace}>
            <Icon name="search" />
            <span>{t("Search")}</span>
            <kbd aria-hidden="true">⌘K</kbd>
          </SearchLink>
          <CreateButton />
          <ThemeButton />
          <Bell overview={overview} />
          <button type="button" className="avatar" popoverTarget="account-menu">
            <Face
              person={{
                id: profile.account_id,
                name: profile.name,
                photo: profile.photo,
              }}
              workspace={workspace}
            />
            <span className="visually-hidden">
              {t("Profile of {name}", { name: profile.name })}
            </span>
          </button>
          <div id="account-menu" popover="auto" className="drawer right">
            <AccountItems workspace={workspace} />
          </div>
        </div>
      </header>
      <CreateMenu {...{ workspace, overview }} />
      {/* The page of the search has its own field. */}
      {current !== "search" && <Finder {...{ profile, workspace, overview }} />}
      <Reminders {...{ profile, workspace, overview }} />
    </>
  );
}

/** Whether a phone shows the areas. Whatever opens next takes their place. */
export function useAreas() {
  const address = useSearchParams().toString();
  const [shown, setShown] = useState<string | null>(null);
  return [
    shown === address,
    (areas: boolean) => setShown(areas ? address : null),
  ] as const;
}

/** Phones show the areas on a screen of their own. The bar above keeps the rest. */
export function Areas(props: RailProps) {
  const { profile, workspace, overview, current } = props;
  const signals = useSignals(props);
  return (
    <main className="areas">
      <h1>{t("Areas")}</h1>
      <nav aria-label={t("Areas")}>
        {areaLinks(profile, workspace, overview).map(
          ({ area, label, href }) => (
            <ScreenLink
              key={area}
              className="tile-link"
              href={href}
              aria-current={area === current ? "page" : undefined}
            >
              <AreaLabel area={area} label={label} signal={signals[area]} />
            </ScreenLink>
          ),
        )}
        {administers(overview) && (
          <ScreenLink
            className="tile-link row"
            href={screens.administration + "?w=" + workspace}
            aria-current={current === "administration" ? "page" : undefined}
          >
            <AreaObject name="people" />
            {t("Administration")}
            <Icon name="forward" />
          </ScreenLink>
        )}
        <ScreenLink
          className="tile-link row"
          href={profileScreen(workspace)}
          aria-current={current === "settings" ? "page" : undefined}
        >
          <AreaObject name="settings" />
          {t("Settings")}
          <Icon name="forward" />
        </ScreenLink>
      </nav>
      {!profile.personal_vault_preview_url && (
        <p className="menu-note quiet">{t(vaultOff)}</p>
      )}
    </main>
  );
}
