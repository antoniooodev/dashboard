"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { localEventDay, request } from "../../model";
import { t } from "../../text";
import { AreaObject, ProjectSolid, type Area } from "../art";
import { useAttention } from "../attention";
import { IconButton } from "../form-parts";
import { PhoneNav } from "../phone-nav";
import { NewProjectSheet } from "../progetti/project-form";
import { Stale } from "../progetti/stale";
import { Areas, Rail } from "../rail";
import { ScheduleSheet } from "../riunioni/schedule-sheet";
import {
  meetingScreen,
  projectScreen,
  ScreenLink,
  screenBeforeSearch,
} from "../screen-link";
import { WorkspaceSession, type Session } from "../session";
import { AreaPanel } from "../screen-head";
import { SheetStack } from "../sheet-stack";
import { ResourceSheet } from "../sheets";
import { NewTaskSheet } from "../sheets/task-form";
import { AppointmentSheet } from "../sheets/event-form";
import { NewExpenseSheet } from "../sheets/expense-sheet";
import {
  maximumSheets,
  splitSheet,
  useFocusReturn,
  useShelfKeys,
  useWide,
} from "../shelf";
import {
  useAction,
  useReceipt,
  useResource,
  useWorkspace,
  ScreenProvider,
  type WorkspaceContext,
} from "../workspace";
import { kinds, target, type Groups, type Kind } from "./matches";
import { ResultGroup } from "./results";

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
  const [areas, setAreas] = useState(false);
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

  // The field answers at once. The search waits for a pause in the typing.
  const [text, setText] = useState(query);
  const typed = useRef(query);
  useEffect(() => {
    // Back and forward change the address, not the typed text.
    if (query !== typed.current) setText((typed.current = query));
  }, [query]);
  useEffect(() => {
    if (text.trim() === typed.current) return;
    const timer = setTimeout(() => {
      typed.current = text.trim();
      go({ query: typed.current }, true);
    }, 200);
    return () => clearTimeout(timer);
  }, [text, go]);
  useEffect(() => {
    if (!sheets.length) field.current?.focus();
    // Only when the screen opens.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const found = useResource<Groups>(
    query
      ? `workspaces/${workspace}/search/groups?` +
          new URLSearchParams({ q: query })
      : null,
    revision,
  );
  // Earlier results stay until the next ones arrive.
  const [kept, setKept] = useState<{ query: string; data: Groups }>();
  if (found.data && found.data !== kept?.data)
    setKept({ query, data: found.data });
  const results = query && found.error === undefined ? kept : undefined;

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
  function content(sheet: string, index: number) {
    const [type, id] = splitSheet(sheet);
    // A finished form must not come back with the Back button.
    const created = (next: string) =>
      go({ sheets: [...sheets.slice(0, index), next] }, true);
    const title = text.trim();
    if (type === "project-new")
      return (
        <NewProjectSheet
          title={title}
          created={(project) => router.push(projectScreen(workspace, project))}
        />
      );
    if (type === "task-new")
      return <NewTaskSheet title={title} created={created} />;
    if (type === "appointment")
      return <AppointmentSheet title={title} day={today} created={created} />;
    if (type === "expense-new")
      return (
        <NewExpenseSheet
          description={title}
          project=""
          day={today}
          created={created}
        />
      );
    if (type === "meeting-new")
      return (
        <ScheduleSheet
          title={title}
          saved={(meeting) =>
            router.push(meetingScreen(workspace, { meeting: meeting.id }))
          }
        />
      );
    const match = kept?.data.groups
      .flatMap(({ items }) => items)
      .find((item) => target(item, workspace).sheet === sheet);
    return (
      <ResourceSheet
        kind={type}
        id={type === "article-new" ? title : id}
        project={projects.get(match?.project_id ?? "")}
        created={created}
      />
    );
  }

  /** Arrows move through the results, and Enter in the field opens the first. */
  function move(event: React.KeyboardEvent<HTMLElement>) {
    const { key, currentTarget, target: from } = event;
    if (!["ArrowDown", "ArrowUp", "Enter"].includes(key)) return;
    const rows = [...currentTarget.querySelectorAll<HTMLElement>(".result")];
    const at = rows.indexOf(from as HTMLElement);
    if (at < 0 && from !== field.current) return;
    if (key === "Enter") {
      // Results of an earlier text must not open by surprise.
      if (at < 0 && results?.query === text.trim()) rows[0]?.click();
      return;
    }
    event.preventDefault();
    const next = at + (key === "ArrowDown" ? 1 : -1);
    if (next === -1) field.current?.focus();
    else rows[next]?.focus();
  }

  const spine = sheets.length > (wide ? 1 : 0);
  return (
    <ScreenProvider value={context}>
      <div className="shell" onKeyDown={move}>
        <Rail {...{ profile, workspace, overview }} current="search" />
        {areas ? (
          <Areas {...{ profile, workspace, overview }} current="search" />
        ) : (
          <main className="shelf">
            <AreaPanel
              label={t("Results")}
              title={t("Search")}
              object="search"
              aria-busy={Boolean(query) && results?.query !== query}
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
                  <input
                    ref={field}
                    type="text"
                    role="searchbox"
                    aria-label={t("Search or create")}
                    placeholder={t("Search or create")}
                    enterKeyHint="search"
                    autoComplete="off"
                    maxLength={160}
                    value={text}
                    onChange={({ target }) => setText(target.value)}
                  />
                </div>
                <IconButton
                  icon="close"
                  label={t("Close")}
                  bare={false}
                  onClick={leave}
                />
              </header>
              <div className="screen-body found">
                {stale && <Stale retry={refresh} />}
                {results && (
                  <div
                    className="choices"
                    role="group"
                    aria-label={t("What::filter")}
                  >
                    <button
                      type="button"
                      aria-pressed={!kind}
                      onClick={() => go({ kind: "" }, true)}
                    >
                      {t("Everything")}
                    </button>
                    {(Object.keys(kinds) as Kind[]).map((type) => {
                      const group = results.data.groups.find(
                        (entry) => entry.type === type,
                      );
                      return (
                        group && (
                          <button
                            key={type}
                            type="button"
                            aria-pressed={kind === type}
                            onClick={() => go({ kind: type }, true)}
                          >
                            {t(kinds[type][0])}{" "}
                            <span className="result-count">
                              {group.items.length}
                              {group.next && (
                                <>
                                  <span aria-hidden="true">+</span>
                                  <span className="visually-hidden">
                                    {" "}
                                    {t("or more")}
                                  </span>
                                </>
                              )}
                            </span>
                          </button>
                        )
                      );
                    })}
                  </div>
                )}
                {!query ? (
                  <Projects />
                ) : found.error !== undefined && !found.data ? (
                  <p className="problem" role="alert">
                    {t("The search isn’t answering.")}{" "}
                    <button
                      type="button"
                      className="link"
                      onClick={found.retry}
                    >
                      {t("Try again")}
                    </button>
                  </p>
                ) : !results ? (
                  <p role="status">{t("Searching…")}</p>
                ) : (
                  <Results
                    query={results.query}
                    groups={results.data.groups}
                    kind={kind}
                    choose={(type) => go({ kind: type }, true)}
                    current={sheets[0]}
                  />
                )}
                {text.trim() && <Create title={text.trim()} />}
                <p className="quiet">
                  {t(
                    "You see only what you can open. The vault never appears here: search it from inside.",
                  )}
                </p>
              </div>
            </AreaPanel>
            <SheetStack {...{ sheets, context, open, keep, content }} />
          </main>
        )}
        {(areas || sheets.length === 0) && (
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

function Results({
  query,
  groups,
  kind,
  choose,
  current,
}: {
  query: string;
  groups: Groups["groups"];
  kind: Kind | "";
  choose: (kind: Kind) => void;
  current: string | undefined;
}) {
  const visible = (Object.keys(kinds) as Kind[]).flatMap((type) =>
    groups.filter(
      (group) =>
        group.type === type &&
        group.items.length > 0 &&
        (!kind || kind === type),
    ),
  );
  const total = visible.reduce((sum, { items }) => sum + items.length, 0);
  const more = visible.some(({ next }) => next);
  return (
    <>
      {!total && (
        <div className="empty">
          <AreaObject name="search" />
        </div>
      )}
      <p role="status" className={total ? "visually-hidden" : "found-none"}>
        {total === 0
          ? kind
            ? t("No results of this kind.")
            : t("No results.")
          : more
            ? t("{total} results or more.", { total })
            : total === 1
              ? t("One result.")
              : t("{total} results.", { total })}
      </p>
      {visible.map((group) => (
        <ResultGroup
          key={group.type}
          type={group.type}
          page={group}
          query={query}
          whole={kind === group.type || (visible.length === 1 && !group.next)}
          choose={() => choose(group.type)}
          current={current}
        />
      ))}
    </>
  );
}

/** Before any text, the projects are the shortest way in. */
function Projects() {
  const { id, overview } = useWorkspace();
  if (!overview.modules.projects || !overview.projects.length)
    return <p>{t("Type a word to search titles and texts.")}</p>;
  return (
    <section aria-label={t("Go to a project")}>
      <h2>{t("Go to a project")}</h2>
      <ul>
        {overview.projects.map((project) => (
          <li key={project.id} data-color={project.color}>
            <ScreenLink className="result" href={projectScreen(id, project.id)}>
              <ProjectSolid project={project} />
              <span className="result-text">
                <strong>{project.name}</strong>
                <span className="quiet">{project.category}</span>
              </span>
            </ScreenLink>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Create({ title }: { title: string }) {
  const { id, overview, open, refresh } = useWorkspace();
  const { modules } = overview;
  const { run, busy, problem } = useAction(refresh);
  const receipt = useReceipt();
  async function createNote() {
    const body = JSON.stringify({
      parent_id: null,
      title,
      content: "",
      tags: [],
    });
    const created = await run(() =>
      request<{ id: string }>(`workspaces/${id}/notes`, {
        method: "POST",
        headers: receipt(body),
        body,
      }),
    );
    if (!created) return;
    // Another note with the same title must not repeat this request.
    receipt("");
    open("note:" + created.value.id);
  }
  const forms = [
    [t("Project"), "project-new:", overview.canCreateProject, "projects"],
    [t("Tasks"), "task-new:", modules.tasks && modules.projects, "tasks"],
    [t("Event"), "appointment:", modules.calendar, "calendar"],
    [t("Meeting"), "meeting-new:", overview.canScheduleMeeting, "meetings"],
    [t("Expense"), "expense-new:", modules.finance, "expenses"],
    [
      t("Item"),
      "article-new:",
      overview.warehouseLevel === "manage",
      "warehouse",
    ],
  ] as const satisfies [string, string, boolean | undefined, Area][];
  return (
    <section aria-label={t("Create")}>
      <h2>{t("Create “{title}” as", { title })}</h2>
      <div className="found-create">
        {forms.map(
          ([label, sheet, available, area]) =>
            available && (
              <button
                key={sheet}
                type="button"
                data-opens={sheet}
                onClick={() => open(sheet)}
              >
                <AreaObject name={area} />
                {label}
              </button>
            ),
        )}
        {modules.notes && (
          <button
            type="button"
            disabled={busy}
            onClick={() => void createNote()}
          >
            <AreaObject name="documents" />
            {t("Note")}
          </button>
        )}
      </div>
      {problem && (
        <p className="problem" role="alert">
          {problem}
        </p>
      )}
    </section>
  );
}
