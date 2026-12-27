import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { request } from "../../model";
import { msg, t } from "../../text";
import { Icon } from "../icons";
import { FreshSignIn, Problem } from "../sheet";
import { useAction, useWorkspace } from "../workspace";
import { CardBody } from "./board-card";
import { calm, useCanvas } from "./canvas";
import {
  canHold,
  countBelow,
  shownCards,
  type BoardTask,
  type Card,
  type TaskCard,
  type Trees,
} from "./tree";
import { arrows, branch, placeTrees, type Box } from "./tree-layout";

/** With more cards than these, each one keeps only its title and its facts. */
const roomy = 45;

/** The last change, which can be taken back. */
type Change =
  | { kind: "moved"; task: TaskCard; target: Card; relation: string | null }
  | { kind: "done"; task: BoardTask };

/** The trees of the projects, on a surface that moves or as a list on phones. */
export function Board({
  trees,
  closed,
  toggle,
  list,
  sheets,
}: {
  trees: Trees;
  /** Cards whose branch is folded. */
  closed: Set<string>;
  toggle: (key: string) => void;
  list: boolean;
  sheets: string[];
}) {
  const { id: workspace, today, overview, open, refresh } = useWorkspace();
  const canvas = useCanvas(!list);
  const { stage, world, view, content, area, reveal, fit } = canvas;
  const { run, busy, problem, fresh, clear } = useAction(refresh);
  const [change, setChange] = useState<Change | null>(null);
  const shown = useMemo(() => shownCards(trees, closed), [trees, closed]);
  const visible = useMemo(
    () => new Set(shown.map(({ card }) => card.key)),
    [shown],
  );
  const lines = trees.arrows.filter(
    ({ from, to }) => visible.has(from) && visible.has(to),
  );
  const tip = useId();
  const compact = shown.length > roomy;

  const elements = useRef(new Map<string, HTMLElement>());
  const paths = useRef(new Map<string, SVGPathElement>());
  const boxes = useRef(new Map<string, Box>());
  const targets = useRef(new Map<string, Box>());
  const trunks = useRef(new Set<string>());
  const gliding = useRef(0);

  const paint = useCallback(() => {
    for (const [key, box] of boxes.current) {
      const element = elements.current.get(key);
      if (element) element.style.transform = `translate(${box.x}px,${box.y}px)`;
      const parent = element?.dataset.parent;
      const above = parent && boxes.current.get(parent);
      if (above)
        paths.current
          .get(key)
          ?.setAttribute("d", branch(above, box, trunks.current.has(key)));
    }
  }, []);
  /** Arrows look for a free way, so they wait until the cards stand still. */
  const drawArrows = useCallback(() => {
    const route = arrows(boxes.current);
    for (const [key, path] of paths.current) {
      const [from, to] = key.split(">").map((end) => boxes.current.get(end));
      if (from && to) path.setAttribute("d", route(from, to));
    }
    stage.current?.removeAttribute("data-gliding");
  }, [stage]);
  const glide = useCallback(() => {
    cancelAnimationFrame(gliding.current);
    const from = new Map(boxes.current);
    const started = performance.now();
    stage.current?.setAttribute("data-gliding", "");
    const step = (now: number) => {
      const part = calm() ? 1 : Math.min(1, (now - started) / 320);
      const eased = 1 - (1 - part) ** 3;
      for (const [key, to] of targets.current) {
        const start = from.get(key) ?? to;
        boxes.current.set(key, {
          ...to,
          x: start.x + (to.x - start.x) * eased,
          y: start.y + (to.y - start.y) * eased,
        });
      }
      paint();
      if (part < 1) gliding.current = requestAnimationFrame(step);
      else drawArrows();
    };
    step(started);
  }, [drawArrows, paint, stage]);
  useEffect(() => () => cancelAnimationFrame(gliding.current), []);

  // The cards take their places before they are painted.
  useLayoutEffect(() => {
    if (list || !area) return;
    const size = new Map(
      [...elements.current].map(([key, { offsetWidth, offsetHeight }]) => [
        key,
        { w: offsetWidth, h: offsetHeight },
      ]),
    );
    const placed = placeTrees(
      trees.roots,
      (key) => (closed.has(key) ? [] : (trees.cards.get(key)?.children ?? [])),
      size,
      area.w - 56,
    );
    const first = !boxes.current.size;
    for (const [key, target] of placed.boxes) {
      if (boxes.current.has(key)) continue;
      // A new card comes out of the one above it.
      const above = boxes.current.get(trees.cards.get(key)?.parent ?? "");
      boxes.current.set(
        key,
        above && !first
          ? { ...target, x: above.x + (above.w - target.w) / 2, y: above.y }
          : target,
      );
    }
    for (const key of boxes.current.keys())
      if (!placed.boxes.has(key)) boxes.current.delete(key);
    targets.current = placed.boxes;
    trunks.current = placed.trunks;
    content.current = { w: placed.w, h: placed.h };
    glide();
    if (!canvas.moved.current)
      fit(false, !first, placed.boxes.get(trees.roots[0]));
  }, [
    area,
    canvas.moved,
    closed,
    compact,
    content,
    fit,
    glide,
    list,
    shown,
    trees,
  ]);

  // The card of the open sheet stays in sight beside it.
  const opened = sheets.find((sheet) => visible.has(sheet));
  useEffect(() => {
    if (list || !opened || !area) return;
    const timer = setTimeout(() => {
      const box = targets.current.get(opened);
      if (box) reveal(box);
    }, 280);
    return () => clearTimeout(timer);
  }, [area, list, opened, reveal]);

  async function finish(task: BoardTask) {
    setChange(null);
    const done = task.status !== "done";
    const saved = await run(
      () =>
        request<{ version: number }>(
          `workspaces/${workspace}/tasks/${task.id}`,
          {
            method: "PATCH",
            body: JSON.stringify({
              status: done ? "done" : "todo",
              version: task.version,
            }),
          },
        ),
      { 422: msg("The rules of this workspace don’t allow this step.") },
    );
    if (saved && done)
      setChange({
        kind: "done",
        task: { ...task, status: "done", version: saved.value.version },
      });
  }
  async function move(task: TaskCard, target: Card, undo?: string | null) {
    const saved = await run(
      () =>
        request<{ id: string | null }>(
          `workspaces/${workspace}/tasks/${task.value.id}/relationships/parent`,
          {
            method: "PUT",
            body: JSON.stringify({
              parent_id: target.kind === "task" ? target.value.id : null,
              expected_relationship_id:
                undo === undefined ? task.relation : undo,
            }),
          },
        ),
      { 409: msg("This task can’t go under that one.") },
    );
    if (!saved) return glide();
    setChange(
      undo === undefined
        ? { kind: "moved", task, target, relation: saved.value.id }
        : null,
    );
  }

  function undo() {
    if (change?.kind === "done") return void finish(change.task);
    const back = trees.cards.get(change?.task.parent ?? "");
    if (change && back) void move(change.task, back, change.relation);
  }

  /** A mouse picks up a card with its branch and leaves it on another card. */
  function pickUp(event: React.PointerEvent<HTMLElement>, card: Card) {
    if (
      list ||
      busy ||
      event.button ||
      event.pointerType !== "mouse" ||
      card.kind !== "task" ||
      !card.value.own
    )
      return;
    const surface = stage.current!;
    const branchOf = (key: string): string[] => [
      key,
      ...(trees.cards.get(key)?.children ?? []).flatMap(branchOf),
    ];
    const held = branchOf(card.key).filter((key) => boxes.current.has(key));
    const start = { x: event.clientX, y: event.clientY };
    let from: Map<string, Box> | null = null;
    let over: Card | null = null;
    const mark = (next: Card | null) => {
      if (over) elements.current.get(over.key)?.removeAttribute("data-target");
      over = next;
      if (over) elements.current.get(over.key)?.setAttribute("data-target", "");
    };
    function follow(at: PointerEvent) {
      const [dx, dy] = [at.clientX - start.x, at.clientY - start.y];
      if (!from) {
        if (Math.hypot(dx, dy) < 6) return;
        cancelAnimationFrame(gliding.current);
        from = new Map(held.map((key) => [key, boxes.current.get(key)!]));
        surface.setAttribute("data-gliding", "");
        held.forEach((key) =>
          elements.current.get(key)?.setAttribute("data-held", ""),
        );
      }
      const { k } = view.current;
      for (const [key, box] of from)
        boxes.current.set(key, {
          ...box,
          x: box.x + dx / k,
          y: box.y + dy / k,
        });
      paint();
      const under = document
        .elementsFromPoint(at.clientX, at.clientY)
        .map((element) => element.closest<HTMLElement>(".board-card"))
        .find((element) => element && !held.includes(element.dataset.card!));
      const target = trees.cards.get(under?.dataset.card ?? "");
      mark(
        target && card.kind === "task" && canHold(trees, target, card)
          ? target
          : null,
      );
    }
    function drop() {
      const target = over;
      stop();
      if (!from) return;
      // The click that ends the movement must not open the card.
      addEventListener("click", swallow, { capture: true, once: true });
      setTimeout(() => removeEventListener("click", swallow, true));
      if (target && card.kind === "task") void move(card, target);
      else glide();
    }
    const swallow = (click: MouseEvent) => {
      click.stopPropagation();
      click.preventDefault();
    };
    function cancel(key: KeyboardEvent) {
      if (key.key !== "Escape" || !from) return;
      key.preventDefault();
      key.stopPropagation();
      stop();
      glide();
    }
    function stop() {
      mark(null);
      held.forEach((key) =>
        elements.current.get(key)?.removeAttribute("data-held"),
      );
      removeEventListener("pointermove", follow);
      removeEventListener("pointerup", drop);
      removeEventListener("keydown", cancel, true);
    }
    addEventListener("pointermove", follow);
    addEventListener("pointerup", drop);
    addEventListener("keydown", cancel, true);
  }

  const keep =
    <T extends Element>(store: React.RefObject<Map<string, T>>, key: string) =>
    (element: T | null) => {
      if (element) store.current.set(key, element);
      return () => void store.current.delete(key);
    };
  return (
    <div className="board-frame">
      <div
        ref={stage}
        className="board"
        data-list={list || undefined}
        data-compact={compact || undefined}
        onScroll={({ currentTarget }) => {
          // The browser scrolls to what takes the focus. The view does it here.
          if (!list) currentTarget.scrollTo(0, 0);
        }}
        onFocus={({ target }) => {
          const key = target.closest<HTMLElement>(".board-card")?.dataset.card;
          const box = key && targets.current.get(key);
          if (!list && box && target.matches(":focus-visible")) reveal(box);
        }}
      >
        <div ref={world} className="board-world">
          {!list && (
            <svg className="board-lines" aria-hidden="true">
              <defs>
                {["wait", "ready"].map((kind) => (
                  <marker
                    key={kind}
                    id={tip + kind}
                    className={kind}
                    viewBox="0 0 8 8"
                    refX="6"
                    refY="4"
                    markerWidth="7"
                    markerHeight="7"
                    markerUnits="userSpaceOnUse"
                    orient="auto"
                  >
                    <path d="M0 .6L7 4L0 7.4z" />
                  </marker>
                ))}
              </defs>
              {shown.map(
                ({ card }) =>
                  card.parent && (
                    <path
                      key={card.key}
                      ref={keep(paths, card.key)}
                      data-color={card.color}
                    />
                  ),
              )}
              {lines.map(({ from, to, ready }) => (
                <path
                  key={from + ">" + to}
                  ref={keep(paths, from + ">" + to)}
                  className={"arrow " + (ready ? "ready" : "wait")}
                  markerEnd={`url(#${tip}${ready ? "ready" : "wait"})`}
                />
              ))}
            </svg>
          )}
          {shown.map(({ card, depth }) => {
            const folded = closed.has(card.key);
            const add =
              overview.modules.tasks &&
              card.project &&
              (card.kind === "project" ||
                (card.kind === "task" &&
                  card.value.own &&
                  card.value.status !== "done"))
                ? `new:${card.project}/${today}` +
                  (card.kind === "task" ? "/" + card.value.id : "")
                : null;
            const title =
              card.kind === "project"
                ? (card.value?.name ?? t("No project"))
                : card.value.title;
            return (
              <article
                key={card.key}
                ref={keep(elements, card.key)}
                className="board-card"
                data-kind={card.kind}
                data-card={card.key}
                data-parent={card.parent ?? undefined}
                data-color={card.color}
                data-done={
                  (card.kind === "task" && card.value.status === "done") ||
                  undefined
                }
                data-open={sheets.includes(card.key) || undefined}
                style={{ "--depth": depth } as React.CSSProperties}
                onPointerDown={(event) => pickUp(event, card)}
              >
                <CardBody
                  {...{ card, open, busy }}
                  openSheets={sheets}
                  finish={(task) => void finish(task)}
                />
                {card.children.length > 0 && (
                  <button
                    type="button"
                    className="board-fold"
                    aria-expanded={!folded}
                    aria-label={
                      folded
                        ? t("Open the branch of {title}", { title })
                        : t("Close the branch of {title}", { title })
                    }
                    onClick={() => toggle(card.key)}
                  >
                    {folded ? (
                      countBelow(trees, card.key)
                    ) : (
                      <Icon name="minus" size={14} />
                    )}
                  </button>
                )}
                {add && (
                  <button
                    type="button"
                    className="board-add"
                    data-opens={add}
                    aria-label={t("Add a task to {title}", { title })}
                    onClick={() => open(add)}
                  >
                    <Icon name="plus" size={16} />
                  </button>
                )}
              </article>
            );
          })}
        </div>
      </div>
      {!list && (
        <div className="board-tools" role="group" aria-label={t("View")}>
          <button
            type="button"
            className="square"
            aria-label={t("Smaller")}
            onClick={() => canvas.zoomBy(0.8, undefined, true)}
          >
            <Icon name="minus" />
          </button>
          <span role="status">{canvas.zoom}%</span>
          <button
            type="button"
            className="square"
            aria-label={t("Larger")}
            onClick={() => canvas.zoomBy(1.25, undefined, true)}
          >
            <Icon name="plus" />
          </button>
          <button type="button" className="button" onClick={() => fit(true)}>
            {t("See all")}
          </button>
        </div>
      )}
      <div className="board-note" role="status">
        {change && !problem && !fresh && (
          <p>
            {change.kind === "done"
              ? t("“{task}” is done.", { task: change.task.title })
              : t("“{task}” is now part of “{target}”.", {
                  task: change.task.value.title,
                  target:
                    change.target.kind === "project"
                      ? (change.target.value?.name ?? "")
                      : change.target.value.title,
                })}{" "}
            <button type="button" className="link" onClick={undo}>
              {t("Undo")}
            </button>
          </p>
        )}
        <Problem>{problem}</Problem>
        {fresh && <FreshSignIn confirmed={clear} />}
      </div>
    </div>
  );
}
