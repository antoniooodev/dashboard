"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef } from "react";
import { localEventDay } from "../../model";
import { t } from "../../text";
import { AreaObject } from "../art";
import { useAttention } from "../attention";
import { PhoneNav } from "../phone-nav";
import { Stale } from "../progetti/stale";
import { Areas, Rail, useAreas } from "../rail";
import { screenBeforeSearch } from "../screen-link";
import { WorkspaceSession, type Session } from "../session";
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
import { useTypedQuery } from "../typed-query";
import { ScreenProvider, type WorkspaceContext } from "../workspace";
import { FoundList, moveThroughFound, useFound } from "./found";
import { kinds, target, type Kind, type Match } from "./matches";
import { SearchBar } from "./search-bar";

/** The address holds the text, the kind and the open sheets. */
function useSearchAddress() {
  const parameters = useSearchParams();
  const go = useCallback(
    (
      change: {
        workspace?: string;
        query?: string;
        kind?: Kind | "";
        sheets?: string[];
      },
      replace = false,
    ) => {
      const next = new URLSearchParams(location.search);
      for (const [key, value] of [
        ["w", change.workspace],
        ["q", change.query],
        ["type", change.kind],
      ] as const) {
        if (value) next.set(key, value);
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
  const kind = parameters.get("type") ?? "";
  return {
    workspace: parameters.get("w"),
    query: (parameters.get("q") ?? "").slice(0, 160),
    kind: (kind in kinds ? kind : "") as Kind | "",
    sheets: parameters.getAll("sheet").slice(0, maximumSheets),
    go,
  };
}
type Address = Omit<ReturnType<typeof useSearchAddress>, "workspace">;

export default function SearchPage() {
  const { workspace: wanted, ...address } = useSearchAddress();
  const { go } = address;
  const choose = useCallback(
    (workspace: string) => go({ workspace, kind: "", sheets: [] }, true),
    [go],
  );
  return (
    <WorkspaceSession wanted={wanted} choose={choose} subject={t("the search")}>
      {(session) => (
        <Search
          key={session.workspace}
          {...session}
          address={address}
          choose={choose}
        />
      )}
    </WorkspaceSession>
  );
}

function Search({
  workspace,
  profile,
  overview,
  stale,
  revision,
  refresh,
  address,
  choose,
}: Session & { address: Address; choose: (workspace: string) => void }) {
  const { query, kind, sheets, go } = address;
  const router = useRouter();
  const wide = useWide();
  const [areas, setAreas] = useAreas();
  const attention = useAttention(workspace, revision);
  const zone = profile.timezone;
  const today = localEventDay(new Date().toISOString(), zone);
  const projects = useMemo(
    () => new Map(overview.projects.map((project) => [project.id, project])),
    [overview.projects],
  );
  const open = (sheet: string, after = -1) =>
    go({
      sheets: [...sheets.slice(0, after + 1), sheet].slice(-maximumSheets),
    });
  const keep = (count: number) => go({ sheets: sheets.slice(0, count) });
  const leave = () => router.push(screenBeforeSearch(workspace));
  const field = useRef<HTMLInputElement>(null);
  useFocusReturn(sheets);
  useShelfKeys(workspace, sheets, keep, {
    focus: () => field.current?.select(),
    leave,
  });

  // The field and the first matches follow every letter. The address and the
  // server wait for a pause in the typing.
  const [text, setText] = useTypedQuery(query, (next) =>
    go({ query: next }, true),
  );
  const found = useFound(
    { id: workspace, overview, revision },
    text.trim(),
    query,
  );
  useEffect(() => {
    if (!sheets.length) field.current?.focus();
    // Only when the screen opens.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const context: WorkspaceContext = {
    id: workspace,
    profile,
    overview,
    projects,
    events: [],
    zone,
    today,
    revision,
    refresh,
    open,
  };
  function content(sheet: string) {
    const [type, id] = splitSheet(sheet);
    const match = found.groups
      .flatMap<Match>(({ items }) => items)
      .find((item) => target(item, workspace).sheet === sheet);
    return (
      <ResourceSheet
        kind={type}
        id={id}
        project={projects.get(match?.project_id ?? "")}
      />
    );
  }

  const spine = beside(sheets) > (wide ? 1 : 0);
  return (
    <ScreenProvider value={context}>
      <div
        className="shell"
        onKeyDown={(event) => moveThroughFound(event, field.current)}
      >
        <Rail {...{ profile, workspace, overview }} current="search" />
        {areas ? (
          <Areas {...{ profile, workspace, overview }} current="search" />
        ) : (
          <main className="shelf">
            <AreaPanel
              label={t("Results")}
              title={t("Search")}
              object="search"
              aria-busy={found.query !== "" && !found.complete}
              spine={spine}
              reopen={() => keep(0)}
            >
              <header className="screen-head search-head">
                <AreaObject name="search" />
                <div className="screen-title">
                  <h1 className="visually-hidden">{t("Search")}</h1>
                  {profile.workspaces.length > 1 ? (
                    <label className="search-place">
                      {t("Search in")}
                      <select
                        aria-label={t("Workspace to search")}
                        value={workspace}
                        onChange={({ target }) => choose(target.value)}
                      >
                        {profile.workspaces.map(({ id, name }) => (
                          <option key={id} value={id}>
                            {name}
                          </option>
                        ))}
                      </select>
                    </label>
                  ) : (
                    <p>
                      {t("Search in {name}", {
                        name: profile.workspaces[0]?.name,
                      })}
                    </p>
                  )}
                  <SearchBar
                    field={field}
                    text={text}
                    change={setText}
                    busy={found.query !== "" && !found.complete}
                    close={leave}
                  />
                </div>
              </header>
              <div className="screen-body">
                {stale && <Stale retry={refresh} />}
                <FoundList
                  found={found}
                  kind={kind}
                  choose={(type) => go({ kind: type }, true)}
                  current={sheets[0]}
                />
              </div>
            </AreaPanel>
            <SheetStack {...{ sheets, context, open, keep, content }} />
          </main>
        )}
        {(areas || beside(sheets) === 0) && (
          <PhoneNav
            workspace={workspace}
            count={attention.data?.total ?? 0}
            current={areas ? "areas" : "search"}
            areas={() => setAreas(!areas)}
            search={() => setAreas(false)}
          />
        )}
      </div>
    </ScreenProvider>
  );
}
