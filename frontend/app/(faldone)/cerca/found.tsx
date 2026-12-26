import { useMemo, useState } from "react";
import { isOpenTask, type Overview } from "../../model";
import { t } from "../../text";
import { AreaObject, ProjectSolid } from "../art";
import { projectScreen, ScreenLink } from "../screen-link";
import { newKinds, newSheet } from "../sheets/new-sheet";
import { dayMonthLabel } from "../week";
import { useKept, useWorkspace, type WorkspaceContext } from "../workspace";
import {
  find,
  kinds,
  type Groups,
  type Kind,
  type Match,
  type Page,
} from "./matches";
import { ResultGroup } from "./results";

/** What the browser already knows about the typed text, before the server answers. */
function known(overview: Overview, earlier: Groups | undefined, query: string) {
  const local: Partial<Record<Kind, Match[]>> = {
    projects: overview.projects.map((project) => ({
      kind: "project",
      id: project.id,
      title: project.name,
      code: project.code,
    })),
    tasks: overview.tasks.map((task) => ({
      kind: "task",
      id: task.id,
      title: task.title,
      project_id: task.project_id,
      due: task.due,
      done: !isOpenTask(task),
      status: task.status,
    })),
  };
  const fits = ({ title, excerpt }: Match) =>
    find(title, query) >= 0 || find(excerpt ?? "", query) >= 0;
  return (Object.keys(kinds) as Kind[]).map((type) => {
    const before = earlier?.groups.find((group) => group.type === type)?.items;
    const items = [...(local[type] ?? []), ...(before ?? [])].filter(fits);
    return {
      type,
      items: [...new Map(items.map((item) => [item.id, item])).values()],
      next: null,
    };
  });
}

/**
 * Finds the typed text. The first matches come from what is already loaded, so
 * the list follows every letter, and the answer of the server takes their place.
 */
export function useFound(
  {
    id,
    overview,
    revision,
  }: Pick<WorkspaceContext, "id" | "overview" | "revision">,
  text: string,
  /** The text that the server is asked for, after a pause in the typing. */
  asked: string,
) {
  const { data, error, retry } = useKept<Groups>(
    asked
      ? `workspaces/${id}/search/groups?` + new URLSearchParams({ q: asked })
      : null,
    revision,
  );
  const [earlier, setEarlier] = useState<Groups>();
  if (data && data !== earlier) setEarlier(data);
  const answer = text === asked ? data : undefined;
  return {
    query: text,
    groups: useMemo(
      () => answer?.groups ?? known(overview, earlier, text),
      [answer, overview, earlier, text],
    ),
    /** Only the server knows whether nothing was found. */
    complete: answer !== undefined,
    failed: text === asked && error !== undefined && !data,
    retry,
  };
}
export type Found = ReturnType<typeof useFound>;

/** Everything below the field: kinds, results and what the text can become. */
export function FoundList({
  found,
  kind,
  choose,
  current,
}: {
  found: Found;
  kind: Kind | "";
  choose: (kind: Kind | "") => void;
  current?: string;
}) {
  const { query, groups, complete, failed } = found;
  const filled = groups.filter(
    ({ type, items }) => items.length > 0 || type === kind,
  );
  return (
    <div className="found" onPointerOver={highlight} onFocus={highlight}>
      {query && filled.length > 0 && (
        <div className="choices" role="group" aria-label={t("What::filter")}>
          <button type="button" aria-pressed={!kind} onClick={() => choose("")}>
            {t("Everything")}
          </button>
          {(Object.keys(kinds) as Kind[]).map((type) => {
            const group = filled.find((entry) => entry.type === type);
            return (
              group && (
                <button
                  key={type}
                  type="button"
                  aria-pressed={kind === type}
                  onClick={() => choose(type)}
                >
                  {t(kinds[type][0])}{" "}
                  {complete && (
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
                  )}
                </button>
              )
            );
          })}
        </div>
      )}
      {!query ? (
        <Start />
      ) : failed ? (
        <p className="problem" role="alert">
          {t("The search isn’t answering.")}{" "}
          <button type="button" className="link" onClick={found.retry}>
            {t("Try again")}
          </button>
        </p>
      ) : (
        <Results {...{ query, groups, kind, choose, current, complete }} />
      )}
      {query && <Create title={query} />}
      <p className="quiet">
        {t(
          "You see only what you can open. The vault never appears here: search it from inside.",
        )}
      </p>
    </div>
  );
}

/** Tells the list where the row is that the pointer or the focus reached. */
function highlight({
  currentTarget: list,
  target,
}: React.SyntheticEvent<HTMLElement>) {
  const row = (target as Element).closest<HTMLElement>("li");
  if (!row || row.closest(".found-projects")) return;
  list.style.setProperty("--row-top", row.offsetTop + "px");
  list.style.setProperty("--row-height", row.offsetHeight + "px");
}

function Results({
  query,
  groups,
  kind,
  choose,
  current,
  complete,
}: {
  query: string;
  groups: ({ type: Kind } & Page)[];
  kind: Kind | "";
  choose: (kind: Kind) => void;
  current: string | undefined;
  complete: boolean;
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
      {!total && complete && (
        <div className="empty">
          <AreaObject name="search" />
        </div>
      )}
      <p role="status" className={total ? "visually-hidden" : "found-none"}>
        {!complete
          ? t("Searching…")
          : total === 0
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
          whole={
            kind === group.type ||
            (complete && visible.length === 1 && !group.next)
          }
          choose={() => choose(group.type)}
          current={current}
        />
      ))}
    </>
  );
}

/** Before any text: the projects, and what the reader has to do next. */
function Start() {
  const { id, overview, projects, open } = useWorkspace();
  const next = overview.tasks
    .filter(isOpenTask)
    .toSorted((a, b) => a.due.localeCompare(b.due))
    .slice(0, 4);
  if (!overview.projects.length && !next.length)
    return <p>{t("Type a word to search titles and texts.")}</p>;
  return (
    <>
      {overview.modules.projects && overview.projects.length > 0 && (
        <section aria-label={t("Go to a project")}>
          <h2>{t("Go to a project")}</h2>
          <ul className="found-projects">
            {overview.projects.map((project) => (
              <li key={project.id} data-color={project.color}>
                <ScreenLink
                  className="result"
                  href={projectScreen(id, project.id)}
                >
                  <ProjectSolid project={project} />
                  <strong>{project.name}</strong>
                </ScreenLink>
              </li>
            ))}
          </ul>
        </section>
      )}
      {next.length > 0 && (
        <section aria-label={t("Your next tasks")}>
          <h2>{t("Your next tasks")}</h2>
          <ul>
            {next.map((task) => {
              const project = projects.get(task.project_id);
              const sheet = "task:" + task.id;
              return (
                <li key={task.id} data-color={project?.color ?? "none"}>
                  <button
                    type="button"
                    className="result"
                    data-opens={sheet}
                    onClick={() => open(sheet)}
                  >
                    {project ? (
                      <ProjectSolid project={project} />
                    ) : (
                      <AreaObject name="tasks" />
                    )}
                    <span className="result-text">
                      <strong>{task.title}</strong>
                      <span className="quiet">
                        {t("due {day}", { day: dayMonthLabel(task.due) })}
                      </span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </>
  );
}

function Create({ title }: { title: string }) {
  const { overview, open } = useWorkspace();
  const available = newKinds.filter(([, , , allows]) => allows(overview));
  if (!available.length) return null;
  return (
    <section aria-label={t("Create")}>
      <h2>{t("Create “{title}” as", { title })}</h2>
      <div className="found-create">
        {available.map(([kind, label, area]) => (
          <button
            key={kind}
            type="button"
            onClick={() => open(newSheet(kind, title))}
          >
            <AreaObject name={area} />
            {t(label)}
          </button>
        ))}
      </div>
    </section>
  );
}

/**
 * Arrows move through the results from the field and back, and Enter in the
 * field opens the first one. Typing on a result goes on in the field.
 */
export function moveThroughFound(
  event: React.KeyboardEvent<HTMLElement>,
  field: HTMLInputElement | null,
) {
  const { key, currentTarget, target } = event;
  const rows = [
    ...currentTarget.querySelectorAll<HTMLElement>(
      ".result, .found-create button",
    ),
  ];
  const at = rows.indexOf(target as HTMLElement);
  if (at < 0 && target !== field) return;
  if (key === "Enter") {
    if (at < 0 && rows[0]?.matches(".result")) rows[0].click();
    return;
  }
  if (key === "ArrowDown" || key === "ArrowUp") {
    event.preventDefault();
    const next = at + (key === "ArrowDown" ? 1 : -1);
    if (next === -1) field?.focus();
    else rows[next]?.focus();
  } else if (
    at >= 0 &&
    key.length === 1 &&
    key !== " " &&
    !(event.metaKey || event.ctrlKey || event.altKey)
  )
    field?.focus();
}
