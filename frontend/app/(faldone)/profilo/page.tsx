"use client";

import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { useAccountLanguage } from "../../language";
import { localEventDay, type Overview, type Profile } from "../../model";
import { msg, t } from "../../text";
import { useAttention } from "../attention";
import { PhoneNav } from "../phone-nav";
import { PlaceChoice, Places, readGroups } from "../places";
import { PlainRail } from "../plain-rail";
import { Stale } from "../progetti/stale";
import { Areas, Rail, useAreas } from "../rail";
import { ScreenLink } from "../screen-link";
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
import {
  ScreenProvider,
  useKept,
  type ScreenContext,
  type WorkspaceContext,
} from "../workspace";
import { CardSection } from "./card";
import { FigureSheet } from "./figure-sheet";
import { Inbox } from "./inbox";
import { Personal } from "./personal";
import { DeliveryChoices, NoticeChoices } from "./preferences";
import { AccountActivity, Credentials, Devices } from "./security";

const groups = [
  [
    msg("You"),
    [
      ["personal", msg("Personal data")],
      ["card", msg("Your profile")],
    ],
  ],
  [
    msg("Alerts"),
    [
      ["inbox", msg("Received")],
      ["notices", msg("What to receive")],
      ["delivery", msg("Email and browser")],
    ],
  ],
  [
    msg("Security"),
    [
      ["access", msg("Sign-in")],
      ["devices", msg("Devices")],
      ["activity", msg("Account activity")],
    ],
  ],
] as const;
type Section = (typeof groups)[number][1][number][0];

/** The address holds the section, the notice filters and the open sheets. */
function useProfileAddress() {
  const parameters = useSearchParams();
  const go = useCallback(
    (
      change: {
        section?: string;
        source?: string;
        unread?: boolean;
        sheets?: string[];
      },
      replace = false,
    ) => {
      const next = new URLSearchParams(location.search);
      for (const [key, value] of Object.entries({
        section: change.section,
        source: change.source,
        unread: change.unread === undefined ? undefined : +change.unread || "",
      })) {
        if (value) next.set(key, String(value));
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
  return {
    workspace: parameters.get("w"),
    section: parameters.get("section") ?? "",
    source: parameters.get("source") ?? "",
    unread: parameters.get("unread") === "1",
    sheets: parameters.getAll("sheet").slice(0, maximumSheets),
    go,
  };
}

/**
 * The account is global. A workspace adds its menu and its notices, but the
 * profile also opens for guests and when the workspace does not answer.
 */
export default function ProfilePage() {
  const [revision, setRevision] = useState(0);
  const refresh = useCallback(() => setRevision((count) => count + 1), []);
  useEffect(() => {
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [refresh]);
  const { workspace: wanted, ...address } = useProfileAddress();
  const profile = useKept<Profile>("me", revision);
  useAccountLanguage(profile.data);
  const workspaces = profile.data?.workspaces;
  const workspace = (
    workspaces?.find(({ id }) => id === wanted) ?? workspaces?.[0]
  )?.id;
  const overview = useKept<Overview>(
    workspace ? `workspaces/${workspace}/overview` : null,
    revision,
  );
  const waiting = workspace && !overview.data && overview.error === undefined;
  if (profile.data && !waiting)
    return (
      <ProfileScreen
        key={workspace}
        profile={profile.data}
        place={
          workspace && overview.data
            ? { workspace, overview: overview.data }
            : null
        }
        stale={profile.error !== undefined || overview.error !== undefined}
        {...{ revision, refresh, address }}
      />
    );
  return (
    <main className="notice-page">
      {profile.error === undefined ? (
        <p role="status" className="loading">
          {t("Loading the profile…")}
        </p>
      ) : (
        <>
          <p role="alert">{t("Couldn’t load the profile.")}</p>
          <button type="button" className="button" onClick={profile.retry}>
            {t("Try again")}
          </button>
        </>
      )}
    </main>
  );
}

function PhoneMenu({
  workspace,
  revision,
  areas,
  toggle,
}: {
  workspace: string;
  revision: number;
  areas: boolean;
  toggle: () => void;
}) {
  const attention = useAttention(workspace, revision);
  return (
    <PhoneNav
      workspace={workspace}
      count={attention.data?.total ?? 0}
      current={areas ? "areas" : null}
      areas={toggle}
    />
  );
}

function ProfileScreen({
  profile,
  place,
  stale,
  revision,
  refresh,
  address,
}: {
  profile: Profile;
  place: { workspace: string; overview: Overview } | null;
  stale: boolean;
  revision: number;
  refresh: () => void;
  address: Omit<ReturnType<typeof useProfileAddress>, "workspace">;
}) {
  const { sheets, go } = address;
  const wide = useWide();
  const [areas, setAreas] = useAreas();
  const zone = profile.timezone;
  const available = groups.map(
    ([title, list]) =>
      [
        title,
        list.filter(([id]) => place || !["delivery", "card"].includes(id)),
      ] as const,
  );
  const section: Section =
    available
      .flatMap(([, list]) => list)
      .find(([id]) => id === address.section)?.[0] ?? "personal";
  const open = (sheet: string, after = -1) =>
    go({
      sheets: [...sheets.slice(0, after + 1), sheet].slice(-maximumSheets),
    });
  const keep = (count: number) => go({ sheets: sheets.slice(0, count) });
  useFocusReturn(sheets);
  useShelfKeys(
    place?.workspace ?? "",
    sheets,
    keep,
    place ? undefined : noSearch,
  );

  const screen: ScreenContext = {
    profile,
    zone,
    today: localEventDay(new Date().toISOString(), zone),
    revision,
    refresh,
    open,
  };
  const context: ScreenContext | WorkspaceContext = place
    ? {
        ...screen,
        id: place.workspace,
        overview: place.overview,
        projects: new Map(
          place.overview.projects.map((project) => [project.id, project]),
        ),
        events: [],
      }
    : screen;
  function content(sheet: string) {
    const [kind, id] = splitSheet(sheet);
    if (kind === "figure") return place && <FigureSheet />;
    // The other sheets show resources of the workspace.
    return place && <ResourceSheet kind={kind} id={id} />;
  }
  const choose = (next: Section) =>
    go({ section: next, source: "", unread: false, sheets: [] });
  const spine = beside(sheets) > (wide ? 1 : 0);
  const rail = place && { profile, ...place, current: "profile" as const };
  return (
    <ScreenProvider value={context}>
      <div className={"shell" + (rail ? "" : " plain")}>
        {rail ? (
          <Rail {...rail} />
        ) : (
          <PlainRail title={t("Profile")} object="profile">
            {profile.has_guest_projects && (
              <ScreenLink className="button" href="/accessi-ospite">
                {t("Shared with you")}
              </ScreenLink>
            )}
          </PlainRail>
        )}
        {areas && rail ? (
          <Areas {...rail} />
        ) : (
          <main className={"shelf" + (beside(sheets) ? " with-sheet" : "")}>
            {!spine && (
              <Places
                groups={readGroups(available)}
                current={section}
                choose={choose}
              />
            )}
            <AreaPanel
              label={t("Profile")}
              object="profile"
              spine={spine}
              reopen={() => keep(0)}
              key={section}
            >
              <PlaceChoice
                groups={readGroups(available)}
                current={section}
                choose={choose}
              />
              {stale && <Stale retry={refresh} />}
              {section === "personal" && <Personal />}
              {section === "card" && <CardSection />}
              {section === "inbox" && (
                <Inbox
                  workspace={place?.workspace}
                  modules={place?.overview.modules}
                  source={address.source}
                  unread={address.unread}
                  change={(filters) => go(filters, true)}
                />
              )}
              {section === "notices" && <NoticeChoices />}
              {section === "delivery" && <DeliveryChoices />}
              {section === "access" && <Credentials />}
              {section === "devices" && <Devices />}
              {section === "activity" && <AccountActivity />}
            </AreaPanel>
            <SheetStack {...{ sheets, context, open, keep, content }} />
          </main>
        )}
        {place && (areas || beside(sheets) === 0) && (
          <PhoneMenu
            workspace={place.workspace}
            {...{ revision, areas }}
            toggle={() => setAreas(!areas)}
          />
        )}
      </div>
    </ScreenProvider>
  );
}

// The search belongs to a workspace.
const noSearch = { focus() {}, leave() {} };
