"use client";

import { useRouter } from "next/navigation";
import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { ApiError, request, type CalendarEvent } from "../../model";
import { keep } from "../../answers";
import { language, msg, t, type Message } from "../../text";
import { openFinder, projectScreen } from "../screen-link";
import { useDark } from "../theme-choice";
import { nearDayLabel, timeLabel } from "../week";
import { useWorkspace } from "../workspace";
import { sendChanges } from "./board-changes";
import { readExtras } from "./extras";
import {
  growTrees,
  joinArrangements,
  Names,
  noArrangement,
  onlyOwnWork,
  readArrangement,
  readChanges,
  sameBoard,
  type Arrangement,
  type Board as BoardData,
  type Refusal,
  type Tree,
} from "./forest";
import { boardWords } from "./phrases";

interface SavedLayout {
  content: Partial<Arrangement>;
  revision: number;
}
interface FromBoard {
  ready?: true;
  search?: true;
  tidy?: true;
  open?: string;
  kind?: "project" | "task";
  trees?: Tree[];
  saved?: { trees: Tree[]; templates: unknown[] } & Record<string, unknown>;
  changed?: boolean;
  count?: number;
}
const reasons: Record<Refusal, Message> = {
  project: msg("The name and the end of a project change on its own page."),
  date: msg("Every task keeps a due date."),
  start: msg("A task starts before it is due."),
  others: msg("Only who has the task can change it."),
  own: msg("A task stays in its project."),
  note: msg("This description is long: change it in the task."),
};

/**
 * ToDoTree, the project of the same authors, as the board of the workspace. It
 * runs in a frame without session and network. This side gives it one tree for
 * each project, and turns what happens there into changes of the tasks.
 */
export function Board({
  data,
  layout,
  mine,
  coming,
  sheets,
}: {
  data: BoardData;
  layout: SavedLayout;
  mine: boolean;
  coming: { event: CalendarEvent; day: string }[];
  sheets: string[];
}) {
  const { id, overview, projects, today, zone, refresh, open } = useWorkspace();
  const router = useRouter();
  const base = `workspaces/${id}`;
  const dark = useDark();
  const frame = useRef<HTMLIFrameElement>(null);
  const [arrangement, arrange] = useState<Arrangement>(() => ({
    ...noArrangement,
    ...layout.content,
  }));
  const [names] = useState(() => new Names());
  const [shown, setShown] = useState(false);
  const [round, setRound] = useState(0);
  /** What the frame shows now, as it says itself. */
  const held = useRef<Tree[] | null>(null);
  const state = useRef({
    count: 0,
    number: 0,
    sent: "",
    made: new Set<string>(),
    deleted: new Set<string>(),
    versions: new Map<string, number>(),
    revision: layout.revision,
    busy: Promise.resolve(),
    working: 0,
    /** The tasks as they were before the last work: too old to show. */
    old: null as BoardData | null,
    force: false,
  });

  const tasks = useMemo(
    () => new Map(data.tasks.map((task) => [task.id, task])),
    [data.tasks],
  );
  const ids = useMemo(() => new Set(projects.keys()), [projects]);
  const events = useMemo(() => {
    const next = new Map<string, { text: string; title: string }>();
    for (const { event, day } of coming)
      if (event.project_id && !next.has(event.project_id))
        next.set(event.project_id, {
          text: [
            nearDayLabel(day, today),
            ...(event.starts_at ? [timeLabel(event.starts_at, zone)] : []),
          ].join(" "),
          title: event.title,
        });
    return next;
  }, [coming, today, zone]);

  const tell = (message: object) =>
    // The frame has no origin of its own, so it can only be named by itself.
    frame.current?.contentWindow?.postMessage({ forma: message }, "*");
  const grow = () => ({
    trees: growTrees(data, overview.projects, arrangement, names, mine),
    extras: readExtras(tasks, overview.projects, events, names),
  });

  /** Gives the board what changed elsewhere, or puts back what was refused. */
  const bring = useEffectEvent((again = false) => {
    const now = state.current;
    if (!held.current || now.working || now.old === data) return;
    const force = again || now.force;
    now.force = false;
    const { trees, extras } = grow();
    const known = JSON.stringify(extras);
    const equal = sameBoard(held.current, trees);
    if (equal && !force && now.sent === known) return;
    now.sent = known;
    tell({
      news: {
        number: ++now.number,
        count: now.count,
        extras,
        ...((!equal || force) && {
          trees,
          templates: arrangement.templates,
          own: onlyOwnWork(held.current, trees, now.made),
        }),
      },
    });
  });
  useEffect(() => bring(), [data, overview, events, mine, round, shown]);
  useEffect(() => tell({ theme: dark ? "dark" : "light" }), [dark]);

  const work = useEffectEvent((trees: Tree[]) => {
    const before = held.current!;
    held.current = trees;
    const { changes, refused } = readChanges(
      before,
      trees,
      names,
      tasks,
      ids,
      state.current.deleted,
    );
    if (refused.size) {
      const [first] = refused;
      tell({ tell: t(reasons[first]) });
    }
    if (!changes.length) return refused.size > 0;
    const now = state.current;
    now.working++;
    now.old = data;
    const relation = (kind: string, task: string, target?: string) =>
      data.relations.find(
        (entry) =>
          entry.kind === kind &&
          entry.task_id === task &&
          (!target || entry.target_id === target),
      )?.id ?? null;
    now.busy = now.busy.then(async () => {
      const failed = await sendChanges(changes, {
        base,
        today,
        tasks: new Map(tasks),
        names,
        relation,
        made: now.made,
        deleted: now.deleted,
        versions: now.versions,
      });
      now.working--;
      // What was refused returns to its place.
      if (failed !== null || refused.size) now.force = true;
      if (failed !== null)
        tell({
          tell:
            failed === 409
              ? t("Somebody changed it meanwhile: the board shows it as it is.")
              : failed === 422
                ? t("The steps of this workspace don’t allow it.")
                : failed
                  ? t("This change isn’t possible here.")
                  : t("Connection failed. Try again."),
        });
      refresh();
    });
    return false;
  });

  const listen = useEffectEvent((message: FromBoard) => {
    if (message.ready) {
      const { trees, extras } = grow();
      const { templates, screen } = arrangement;
      state.current.sent = JSON.stringify(extras);
      tell({
        start: {
          data: {
            all: true,
            numbers: false,
            style: "forma",
            ...screen,
            theme: dark ? "dark" : "light",
            trees,
            templates,
          },
          onlyOpen: screen.onlyOpen ?? true,
          extras,
          ...boardWords(language()),
        },
      });
    } else if (message.search) openFinder();
    else if (message.open && message.kind === "project")
      router.push(projectScreen(id, message.open));
    else if (message.open) open("task:" + names.task(message.open));
    else if (message.trees) {
      held.current = message.trees;
      setShown(true);
    } else if (message.tidy) {
      arrange((last) => ({ ...last, order: {} }));
      setRound((count) => count + 1);
    } else if (message.saved && held.current) {
      const { trees, templates, ...screen } = message.saved;
      state.current.count = message.count ?? 0;
      const before = held.current;
      arrange((last) => ({
        ...last,
        ...readArrangement(before, trees, last, names, ids),
        templates,
        screen,
      }));
      if (message.changed && work(trees)) bring(true);
    }
  });
  useEffect(() => {
    const hear = (event: MessageEvent) => {
      if (event.source === frame.current?.contentWindow && event.data?.todotree)
        listen(event.data.todotree);
    };
    addEventListener("message", hear);
    tell({ hello: true });
    return () => removeEventListener("message", hear);
  }, []);

  // The arrangement follows after a moment, and at the latest on the way out.
  const written = useRef(JSON.stringify(arrangement));
  const write = useEffectEvent(async () => {
    const path = `${base}/board/layout`;
    const now = state.current;
    const last = written.current;
    const save = async (content: Arrangement) => {
      const text = JSON.stringify(content);
      written.current = text;
      const { revision } = await request<{ revision: number }>(path, {
        method: "PUT",
        body: `{"content":${text},"revision":${now.revision}}`,
      });
      now.revision = revision;
      // Coming back to the board starts from here.
      keep("/api/v1/" + path, { content, revision });
    };
    if (JSON.stringify(arrangement) === last) return;
    try {
      await save(arrangement).catch(async (reason: unknown) => {
        if (!(reason instanceof ApiError && reason.status === 409))
          throw reason;
        const theirs = await request<SavedLayout>(path);
        now.revision = theirs.revision;
        arrange((mine) => joinArrangements(mine, theirs.content));
        setRound((count) => count + 1);
        await save(joinArrangements(arrangement, theirs.content));
      });
    } catch {
      written.current = last;
    }
  });
  /** What another window saved, when this one has nothing to add. */
  const take = useEffectEvent(() => {
    if (
      layout.revision <= state.current.revision ||
      JSON.stringify(arrangement) !== written.current
    )
      return;
    const theirs = { ...noArrangement, ...layout.content };
    state.current.revision = layout.revision;
    written.current = JSON.stringify(theirs);
    arrange(theirs);
    setRound((count) => count + 1);
  });
  useEffect(() => take(), [layout]);
  useEffect(() => {
    const timer = setTimeout(() => void write(), 1200);
    return () => clearTimeout(timer);
  }, [arrangement]);
  useEffect(() => () => void write(), []);

  return (
    <div className="board-frame" data-shown={shown || undefined}>
      <iframe
        ref={frame}
        src="/todotree"
        title={t("Board")}
        sandbox="allow-scripts allow-downloads allow-modals"
        // A click beside an open window reaches this page, which closes it.
        style={sheets.length ? { pointerEvents: "none" } : undefined}
      />
    </div>
  );
}
