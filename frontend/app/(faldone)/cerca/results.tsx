import { useEffect, useState } from "react";
import { request } from "../../model";
import { t } from "../../text";
import { AreaObject, ProjectSolid, Solid, type Area } from "../art";
import { articleShape } from "../magazzino/model";
import { ScreenLink } from "../screen-link";
import { useWorkspace } from "../workspace";
import {
  arrange,
  facts,
  find,
  kinds,
  target,
  type Kind,
  type Match,
  type Page,
} from "./matches";

const kindAreas: Record<Match["kind"], Area> = {
  project: "projects",
  task: "tasks",
  note: "documents",
  file: "documents",
  event: "calendar",
  meeting: "meetings",
  message: "messages",
  article: "warehouse",
};
/** Results of each kind that show together before the reader picks one. */
const shown = 5;

function Marked({ text, query }: { text: string; query: string }) {
  const at = find(text, query);
  if (at < 0) return text;
  const end = at + query.length;
  return (
    <>
      {text.slice(0, at)}
      <mark>{text.slice(at, end)}</mark>
      {text.slice(end)}
    </>
  );
}

function Result({
  match,
  query,
  current,
}: {
  match: Match;
  query: string;
  /** The first open sheet. */
  current: string | undefined;
}) {
  const { id, projects, today, zone, open } = useWorkspace();
  const project = projects.get(
    match.kind === "project" ? match.id : (match.project_id ?? ""),
  );
  const { sheet, href, download } = target(match, id);
  // A project conversation has the name of its project.
  const details = [
    ...new Set([
      ...facts(match, today, zone),
      match.kind !== "project" && project?.name,
    ]),
  ]
    .filter(Boolean)
    .join(", ");
  const content = (
    <>
      {project && (match.kind === "project" || match.kind === "task") ? (
        <ProjectSolid project={project} />
      ) : match.kind === "article" ? (
        <Solid shape={articleShape(match)} color={project?.color} />
      ) : (
        <AreaObject name={kindAreas[match.kind]} />
      )}
      <span className="result-text">
        <strong>
          <Marked text={match.title} query={query} />
        </strong>
        {match.excerpt && find(match.title, query) < 0 && (
          <span>
            <Marked text={match.excerpt} query={query} />
          </span>
        )}
        {details && <span className="quiet">{details}</span>}
      </span>
    </>
  );
  return (
    <li data-color={project?.color ?? "none"}>
      {sheet ? (
        <button
          type="button"
          className="result"
          data-opens={sheet}
          aria-current={sheet === current ? "true" : undefined}
          onClick={() => open(sheet)}
        >
          {content}
        </button>
      ) : href ? (
        <ScreenLink className="result" href={href}>
          {content}
        </ScreenLink>
      ) : (
        <a className="result" href={download} download={match.title}>
          {content}
        </a>
      )}
    </li>
  );
}

/** One kind of result: the first few, or all of them page by page. */
export function ResultGroup({
  type,
  page,
  query,
  whole,
  choose,
  current,
}: {
  type: Kind;
  page: Page;
  query: string;
  whole: boolean;
  choose: () => void;
  current: string | undefined;
}) {
  const { id } = useWorkspace();
  // Later pages belong to one first page and leave with it.
  const [more, setMore] = useState<Page | null>(null);
  const [state, setState] = useState<"" | "busy" | "failed">("");
  useEffect(() => {
    setMore(null);
    setState("");
  }, [page]);
  const next = more ? more.next : page.next;
  async function load() {
    if (!next) return;
    setState("busy");
    try {
      const loaded = await request<Page>(
        `workspaces/${id}/search?` +
          new URLSearchParams({ q: query, type, after: next }),
      );
      setMore((previous) => ({
        items: [...(previous?.items ?? []), ...loaded.items],
        next: loaded.next,
      }));
      setState("");
    } catch {
      setState("failed");
    }
  }
  const [name, all] = kinds[type];
  const items = arrange([...page.items, ...(more?.items ?? [])], query);
  const visible = whole ? items : items.slice(0, shown);
  return (
    <section aria-label={t(name)}>
      <h2>{t(name)}</h2>
      <ul>
        {visible.map((match) => (
          <Result key={match.id} {...{ match, query, current }} />
        ))}
      </ul>
      {!whole && (items.length > shown || next) && (
        <button type="button" className="link" onClick={choose}>
          {t(all)}
          {next ? "" : `, ${items.length}`}
        </button>
      )}
      {whole && next && (
        <button
          type="button"
          className="button"
          disabled={state === "busy"}
          onClick={() => void load()}
        >
          {state === "busy" ? t("Loading…") : t("Show more results")}
        </button>
      )}
      {state === "failed" && (
        <p className="problem" role="alert">
          {t("Couldn’t load the others. Try again.")}
        </p>
      )}
    </section>
  );
}
