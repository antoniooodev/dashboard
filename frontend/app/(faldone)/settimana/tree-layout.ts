/*
 * Layout of trees and routes of their arrows, adapted from ToDoTree.
 *
 * MIT License
 * Copyright (c) 2026 Jacopo Garau and Antonio Tangaro
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */

export interface Size {
  w: number;
  h: number;
}
export interface Box extends Size {
  x: number;
  y: number;
}
export interface Placement extends Size {
  boxes: Map<string, Box>;
  /** Children reached through the trunk of their parent, after its first row. */
  trunks: Set<string>;
}

const gapX = 18;
const gapY = 46;
const gapTree = 64;
/** Room for the trunk between the two halves of a row. */
const corridor = 40;
const wrapFrom = 3;
const rowLimits = [12, 10, 8, 6, 5, 4, 3, 2];
/** Cards are easy to read down to this zoom. */
export const readable = 0.8;

/**
 * Places every root above its children, and the trees side by side in lines.
 * When a tree would be too wide to read, the children of a card go in several
 * rows, whose links run down one trunk so that none crosses a card.
 */
export function placeTrees(
  roots: string[],
  childrenOf: (id: string) => string[],
  size: Map<string, Size>,
  width: number,
): Placement {
  const room = width / readable;
  let best = arrange(roots, childrenOf, size, Infinity, room);
  for (const limit of rowLimits) {
    if (best.w <= room) break;
    const next = arrange(roots, childrenOf, size, limit, room);
    if (next.w < best.w) best = next;
  }
  return best;
}

function rowsOf(children: string[], limit: number) {
  if (children.length < wrapFrom || children.length <= limit) return [children];
  const count = Math.ceil(children.length / limit);
  const length = Math.ceil(children.length / count);
  return Array.from({ length: count }, (_, row) =>
    children.slice(row * length, (row + 1) * length),
  ).filter((row) => row.length);
}

function arrange(
  roots: string[],
  childrenOf: (id: string) => string[],
  size: Map<string, Size>,
  limit: number,
  room: number,
): Placement {
  /** How far a branch goes to each side of the middle of its card. */
  const sides = new Map<string, { left: number; right: number }>();
  const widthOf = (id: string) => {
    const { left, right } = sides.get(id) ?? { left: 0, right: 0 };
    return left + right;
  };
  const rows = new Map<string, string[][]>();
  const levels = new Map<string, number>();
  const span = (row: string[]) =>
    row.reduce((total, id) => total + widthOf(id), 0) +
    gapX * Math.max(0, row.length - 1);

  function measure(id: string) {
    const own = rowsOf(childrenOf(id), limit);
    rows.set(id, own);
    own.flat().forEach(measure);
    let left = (size.get(id)?.w ?? 0) / 2;
    let right = left;
    own.forEach((row, index) => {
      const last = index === own.length - 1;
      const [before, after] = last
        ? [span(row) / 2, span(row) / 2]
        : halves(row).map((half) => span(half) + corridor / 2);
      left = Math.max(left, before);
      right = Math.max(right, after);
    });
    sides.set(id, { left, right });
  }
  /** Parts of a row on each side of the trunk, as even as they can be. */
  function halves(row: string[]) {
    const uneven = (at: number) =>
      Math.abs(span(row.slice(0, at)) - span(row.slice(at)));
    let middle = 1;
    for (let at = 2; at < row.length; at++)
      if (uneven(at) < uneven(middle)) middle = at;
    return [row.slice(0, middle), row.slice(middle)];
  }

  const trees = roots.map((root) => {
    measure(root);
    const heights: number[] = [];
    const firstRows = new Set([0]);
    /** Every level lines up across the tree. Returns the deepest one. */
    function level(id: string, at: number): number {
      levels.set(id, at);
      heights[at] = Math.max(heights[at] ?? 0, size.get(id)?.h ?? 0);
      let next = at + 1;
      let deepest = at;
      rows.get(id)?.forEach((row, index) => {
        if (index === 0) firstRows.add(next);
        const last = Math.max(next, ...row.map((child) => level(child, next)));
        if (row.length) deepest = Math.max(deepest, last);
        next = last + 1;
      });
      return deepest;
    }
    level(root, 0);
    const tops = [0];
    for (let at = 1; at < heights.length; at++)
      tops[at] =
        tops[at - 1] +
        (heights[at - 1] ?? 0) +
        (firstRows.has(at) ? gapY : gapY * 0.8);
    return {
      root,
      tops,
      w: widthOf(root),
      h: (tops.at(-1) ?? 0) + (heights.at(-1) ?? 0),
    };
  });

  const lines: (typeof trees)[] = [[]];
  let filled = 0;
  for (const tree of trees) {
    if (filled > 0 && filled + tree.w > room) {
      lines.push([]);
      filled = 0;
    }
    lines[lines.length - 1].push(tree);
    filled += tree.w + gapTree;
  }
  const lengths = lines.map(
    (line) =>
      line.reduce((total, { w }) => total + w, 0) + gapTree * (line.length - 1),
  );
  const total = Math.max(0, ...lengths);

  const boxes = new Map<string, Box>();
  const trunks = new Set<string>();
  function place(id: string, left: number, top: number, tops: number[]) {
    const { w, h } = size.get(id) ?? { w: 0, h: 0 };
    const middle = left + (sides.get(id)?.left ?? 0);
    boxes.set(id, {
      x: middle - w / 2,
      y: top + tops[levels.get(id) ?? 0],
      w,
      h,
    });
    const row = (ids: string[], from: number) => {
      let x = from;
      for (const child of ids) {
        place(child, x, top, tops);
        x += widthOf(child) + gapX;
      }
    };
    const own = rows.get(id) ?? [];
    own.forEach((ids, index) => {
      if (index) ids.forEach((child) => trunks.add(child));
      if (index === own.length - 1) return row(ids, middle - span(ids) / 2);
      const [before, after] = halves(ids);
      row(before, middle - corridor / 2 - span(before));
      row(after, middle + corridor / 2);
    });
  }
  let top = 0;
  lines.forEach((line, index) => {
    let left = (total - lengths[index]) / 2;
    for (const tree of line) {
      place(tree.root, left, top, tree.tops);
      left += tree.w + gapTree;
    }
    top += Math.max(0, ...line.map(({ h }) => h)) + gapY * 1.6;
  });
  return { boxes, trunks, w: total, h: Math.max(0, top - gapY * 1.6) };
}

/** The line from a card down to its child, along the trunk when it has one. */
export function branch(from: Box, to: Box, trunk: boolean) {
  const [x1, y1] = [from.x + from.w / 2, from.y + from.h];
  const [x2, y2] = [to.x + to.w / 2, to.y];
  const bend = trunk ? Math.min(gapY * 0.8, (y2 - y1) / 2) : 0;
  const start = bend > 0 ? y2 - bend : y1;
  const pull = Math.max(bend > 0 ? 0 : 20, Math.abs(y2 - start) * 0.5);
  return `M${x1} ${y1}${start > y1 ? "V" + start : ""}C${x1} ${start + pull} ${x2} ${y2 - pull} ${x2} ${y2}`;
}

type Curve = [number, number, number, number, number, number, number, number];
const sides = { r: [1, 0], l: [-1, 0], b: [0, 1], t: [0, -1] } as const;
type Side = keyof typeof sides;
const tipGap = 4;
const margin = 10;
const loop = 36;
const cell = 96;

function port({ x, y, w, h }: Box, side: Side, gap: number) {
  const [dx, dy] = sides[side];
  return {
    x: x + w / 2 + dx * (w / 2 + gap),
    y: y + h / 2 + dy * (h / 2 + gap),
    dx,
    dy,
  };
}
function pointAt(curve: Curve, t: number) {
  const u = 1 - t;
  const weights = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t];
  const along = (axis: 0 | 1) =>
    weights.reduce(
      (total, weight, index) => total + weight * curve[index * 2 + axis],
      0,
    );
  return [along(0), along(1)];
}
const straight = (x0: number, y0: number, x1: number, y1: number): Curve => [
  x0,
  y0,
  x0 + (x1 - x0) / 3,
  y0 + (y1 - y0) / 3,
  x0 + ((x1 - x0) * 2) / 3,
  y0 + ((y1 - y0) * 2) / 3,
  x1,
  y1,
];
const inside = ([px, py]: number[], { x, y, w, h }: Box, around: number) =>
  px > x - around &&
  px < x + w + around &&
  py > y - around &&
  py < y + h + around;
const cellOf = (x: number, y: number) =>
  Math.floor(x / cell) + ":" + Math.floor(y / cell);

/** Smooth routes between two cards: across, in a loop or down a free band. */
function routes(from: Box, to: Box, boxes: Box[]) {
  const found: Curve[][] = [];
  const names = Object.keys(sides) as Side[];
  for (const out of names)
    for (const into of names) {
      const start = port(from, out, 0);
      const end = port(to, into, tipGap);
      const [dx, dy] = [end.x - start.x, end.y - start.y];
      const distance = Math.hypot(dx, dy);
      if (out === into) {
        const furthest = (a: number, b: number, way: number) =>
          (way > 0 ? Math.max(a, b) : Math.min(a, b)) + way * loop;
        const x = furthest(start.x, end.x, start.dx);
        const y = furthest(start.y, end.y, start.dy);
        found.push([
          [
            start.x,
            start.y,
            start.dx ? x : start.x,
            start.dy ? y : start.y,
            start.dx ? x : end.x,
            start.dy ? y : end.y,
            end.x,
            end.y,
          ],
        ]);
        continue;
      }
      // It would leave away from the other card, or arrive from behind it.
      if (
        dx * start.dx + dy * start.dy < -distance * 0.2 ||
        -dx * end.dx - dy * end.dy < -distance * 0.2
      )
        continue;
      const pull = Math.max(28, Math.min(160, distance * 0.42));
      found.push([
        [
          start.x,
          start.y,
          start.x + start.dx * pull,
          start.y + start.dy * pull,
          end.x + end.dx * pull,
          end.y + end.dy * pull,
          end.x,
          end.y,
        ],
      ]);
    }
  const left = Math.min(from.x, to.x) - margin;
  const right = Math.max(from.x + from.w, to.x + to.w) + margin;
  const spans = boxes
    .filter(({ x, w }) => x < right && x + w > left)
    .map(({ y, h }) => [y - margin, y + h + margin])
    .sort(([a], [b]) => a - b);
  let end = -Infinity;
  for (const [first, last] of spans) {
    if (end > -Infinity && first - end > 6) band((end + first) / 2);
    end = Math.max(end, last);
  }
  return found;

  function band(y: number) {
    if (
      y < Math.min(from.y, to.y) - 120 ||
      y > Math.max(from.y + from.h, to.y + to.h) + 120
    )
      return;
    const start = port(from, y > from.y + from.h / 2 ? "b" : "t", 0);
    const stop = port(to, y > to.y + to.h / 2 ? "b" : "t", tipGap);
    const way = Math.sign(stop.x - start.x);
    const radius = Math.min(
      36,
      Math.abs(y - start.y),
      Math.abs(y - stop.y),
      Math.abs(stop.x - start.x) / 2,
    );
    if (
      radius < 6 ||
      (y - start.y) * start.dy < 0 ||
      (y - stop.y) * stop.dy < 0
    )
      return;
    const [y1, y2] = [y - start.dy * radius, y - stop.dy * radius];
    const [x1, x2] = [start.x + way * radius, stop.x - way * radius];
    const turn = 0.55 * radius;
    found.push([
      straight(start.x, start.y, start.x, y1),
      [start.x, y1, start.x, y1 + start.dy * turn, x1 - way * turn, y, x1, y],
      straight(x1, y, x2, y),
      [x2, y, x2 + way * turn, y, stop.x, y2 + stop.dy * turn, stop.x, y2],
      straight(stop.x, y2, stop.x, stop.y),
    ]);
  }
}

/**
 * Arrows from what comes first to what waits for it. Each takes the route that
 * crosses the fewest cards, and then the shortest one.
 */
export function arrows(placed: Map<string, Box>) {
  const boxes = [...placed.values()];
  const grid = new Map<string, Box[]>();
  for (const box of boxes)
    for (
      let x = Math.floor((box.x - margin) / cell);
      x <= Math.floor((box.x + box.w + margin) / cell);
      x++
    )
      for (
        let y = Math.floor((box.y - margin) / cell);
        y <= Math.floor((box.y + box.h + margin) / cell);
        y++
      ) {
        const key = x + ":" + y;
        grid.set(key, [...(grid.get(key) ?? []), box]);
      }

  return (from: Box, to: Box) => {
    let best: { score: number; curves: Curve[] } | null = null;
    for (const curves of routes(from, to, boxes)) {
      let score = 0;
      let length = 0;
      curves.forEach((curve, index) => {
        const hull =
          Math.hypot(curve[2] - curve[0], curve[3] - curve[1]) +
          Math.hypot(curve[4] - curve[2], curve[5] - curve[3]) +
          Math.hypot(curve[6] - curve[4], curve[7] - curve[5]);
        const steps = Math.max(4, Math.min(160, Math.ceil(hull / 10)));
        let last = [curve[0], curve[1]];
        for (let step = 1; step <= steps; step++) {
          const point = pointAt(curve, step / steps);
          const part = Math.hypot(point[0] - last[0], point[1] - last[1]);
          length += part;
          score += part;
          last = point;
          const crossed = grid
            .get(cellOf(point[0], point[1]))
            ?.some((box) =>
              box === from || box === to
                ? (index > 0 || length > 14) &&
                  (index < curves.length - 1 || step < steps - 1) &&
                  inside(point, box, 2)
                : inside(point, box, margin),
            );
          if (crossed) score += 600;
        }
      });
      if (!best || score < best.score) best = { score, curves };
    }
    if (!best) return "";
    const round = (value: number) => Math.round(value * 10) / 10;
    const [first] = best.curves;
    return (
      `M${round(first[0])} ${round(first[1])}` +
      best.curves
        .map((curve) => "C" + curve.slice(2).map(round).join(" "))
        .join("")
    );
  };
}
