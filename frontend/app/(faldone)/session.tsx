"use client";

import { useCallback, useEffect, useState } from "react";
import type { Overview, Profile } from "../model";
import { ScreenLink } from "./screen-link";
import { useResource } from "./workspace";

export interface Session {
  workspace: string;
  profile: Profile;
  overview: Overview;
  /** The last refresh failed and the data may be out of date. */
  stale: boolean;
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

  const profile = useResource<Profile>("me", 0);
  const workspaces = profile.data?.workspaces;
  const workspace =
    workspaces?.find(({ id }) => id === wanted)?.id ?? workspaces?.[0]?.id;
  useEffect(() => {
    if (workspace && workspace !== wanted) choose(workspace);
  }, [workspace, wanted, choose]);
  const overview = useResource<Overview>(
    workspace ? `workspaces/${workspace}/overview` : null,
    revision,
  );

  if (profile.data && !workspace)
    return (
      <main className="notice-page">
        <h1>Nessun workspace</h1>
        <p>Non fai ancora parte di un workspace attivo.</p>
        <div className="actions">
          <ScreenLink className="button" href="/profilo">
            Apri il tuo profilo
          </ScreenLink>
          <a className="button" href="/">
            Torna all’ingresso
          </a>
        </div>
      </main>
    );
  if (profile.data && workspace && overview.data)
    return children({
      workspace,
      profile: profile.data,
      overview: overview.data,
      stale: overview.error !== undefined,
      revision,
      refresh,
    });
  const failed = profile.error !== undefined ? profile : overview;
  return (
    <main className="notice-page">
      {failed.error === undefined ? (
        <p role="status">Carico {subject}…</p>
      ) : (
        <>
          <p role="alert">
            {failed.error === 403 || failed.error === 404
              ? "Questo workspace non è disponibile con i tuoi permessi."
              : `Non riesco a caricare ${subject}.`}
          </p>
          <button type="button" className="button" onClick={failed.retry}>
            Riprova
          </button>
        </>
      )}
    </main>
  );
}
