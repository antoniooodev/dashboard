// Places of the icons on the desk. It imports nothing, so tests can load it.

/** Column and row of an icon. */
export type Cell = readonly [column: number, row: number];
export type Positions = Readonly<Record<string, Cell>>;

const key = ([column, row]: Cell) => column + "/" + row;

/**
 * Gives every icon a cell. Saved places come first, and the others take the
 * free cells in order. A saved place outside a narrow desk counts as none.
 */
export function placeIcons(
  ids: readonly string[],
  saved: Positions,
  columns: number,
): Map<string, Cell> {
  const cells = new Map<string, Cell>();
  const taken = new Set<string>();
  for (const id of ids) {
    const cell = saved[id];
    if (!cell || cell[0] >= columns || taken.has(key(cell))) continue;
    cells.set(id, cell);
    taken.add(key(cell));
  }
  let next = 0;
  for (const id of ids) {
    if (cells.has(id)) continue;
    let cell: Cell;
    do cell = [next % columns, Math.floor(next / columns)];
    while (taken.has(key(cell)) && ++next);
    cells.set(id, cell);
    taken.add(key(cell));
  }
  return cells;
}

/** Puts the moved icons where they were dropped, or in the closest free cell. */
export function dropIcons(
  cells: ReadonlyMap<string, Cell>,
  moved: ReadonlyMap<string, Cell>,
  columns: number,
): Positions {
  const result: Record<string, Cell> = {};
  const taken = new Set<string>();
  for (const [id, cell] of cells)
    if (!moved.has(id)) {
      result[id] = cell;
      taken.add(key(cell));
    }
  for (const [id, wanted] of moved) {
    const column = Math.min(columns - 1, Math.max(0, wanted[0]));
    const row = Math.max(0, wanted[1]);
    let best: Cell = [column, row];
    let distance = Infinity;
    for (let y = 0; y <= row + cells.size; y++)
      for (let x = 0; x < columns; x++) {
        const far = (x - column) ** 2 + (y - row) ** 2;
        if (far < distance && !taken.has(x + "/" + y)) {
          best = [x, y];
          distance = far;
        }
      }
    result[id] = best;
    taken.add(key(best));
  }
  return result;
}

/** The closest icon in the direction of an arrow key, or null. */
export function neighbour(
  cells: ReadonlyMap<string, Cell>,
  from: string,
  [right, down]: Cell,
): string | null {
  const start = cells.get(from);
  if (!start) return null;
  let best: string | null = null;
  let distance = Infinity;
  for (const [id, cell] of cells) {
    const x = cell[0] - start[0];
    const y = cell[1] - start[1];
    const ahead = x * right + y * down;
    if (ahead <= 0) continue;
    const far = ahead + 3 * Math.abs(x * down + y * right);
    if (far < distance) {
      best = id;
      distance = far;
    }
  }
  return best;
}
