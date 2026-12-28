"use client";

import { useCallback, useEffect, useState } from "react";
import { useAccountLanguage } from "../language";
import type { Overview, Profile } from "../model";
import { t } from "../text";
import { useFeedRefresh } from "./agenda/feeds";
import { Door, InvitationField, SolidScene } from "./door";
import { ScreenLink } from "./screen-link";
import { SignOut } from "./sign-out";
import { useKept } from "./workspace";

export interface Session {
  workspace: string;
  profile: Profile;
  overview: Overview;
  /** The last refresh failed and the data may be out of date. */
  stale: boolean;
  /** An answer is on its way, so something missing may still arrive. */
  waiting: boolean;
  revision: number;
  refresh: () => void;
}

/** Loads the profile and the workspace before it shows a screen. */
export function WorkspaceSession({
  wanted,
  choose,
  subject,
  children,
}: {
  wanted: string | null;
  /** Corrects the address when it names no available workspace. */
  choose: (workspace: string) => void;
  subject: string;
  children: (session: Session) => React.ReactNode;
}) {
  const [revision, setRevision] = useState(0);
  const refresh = useCallback(() => setRevision((count) => count + 1), []);
  useEffect(() => {
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [refresh]);

  const profile = useKept<Profile>("me", 0);
  useAccountLanguage(profile.data);
  const workspaces = profile.data?.workspaces;
  const workspace =
    workspaces?.find(({ id }) => id === wanted)?.id ?? workspaces?.[0]?.id;
  useEffect(() => {
    if (workspace && workspace !== wanted) choose(workspace);
  }, [workspace, wanted, choose]);
  const overview = useKept<Overview>(
    workspace ? `workspaces/${workspace}/overview` : null,
    revision,
  );

  useFeedRefresh(workspace, overview.data?.modules.calendar, refresh);

  if (profile.data && !workspace)
    return (
      <Door scene={<SolidScene shape="building" />}>
        <h1>{t("No workspace")}</h1>
        <p>
          {t(
            "You aren’t in an active workspace yet. Whoever manages it can invite you.",
          )}
        </p>
        <div className="door-ways">
          <InvitationField />
          <ScreenLink className="button large" href="/profilo">
            {t("Open your profile")}
          </ScreenLink>
          <SignOut className="button large" />
        </div>
      </Door>
    );
  if (profile.data && workspace && overview.data)
    return children({
      workspace,
      profile: profile.data,
      overview: overview.data,
      stale: overview.error !== undefined,
      waiting: overview.waiting,
      revision,
      refresh,
    });
  const failed = profile.error !== undefined ? profile : overview;
  return (
    <main className="notice-page">
      {failed.error === undefined ? (
        <p role="status" className="loading">
          {t("Loading {subject}…", { subject })}
        </p>
      ) : (
        <>
          <p role="alert">
            {failed.error === 403 || failed.error === 404
              ? t("This workspace isn’t available with your permissions.")
              : t("Couldn’t load {subject}.", { subject })}
          </p>
          <button type="button" className="button" onClick={failed.retry}>
            {t("Try again")}
          </button>
        </>
      )}
    </main>
  );
}
