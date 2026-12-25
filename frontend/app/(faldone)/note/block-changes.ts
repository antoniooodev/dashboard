export interface BlockChange {
  kind: "same" | "removed" | "added";
  /** Position in the earlier blocks when removed, else in the later ones. */
  index: number;
}

/**
 * Compares two lists of blocks and keeps the longest common order. Very long
 * notes fall back to one changed part, because the comparison is quadratic.
 */
export function blockChanges(before: string[], after: string[]) {
  let start = 0;
  while (
    start < before.length &&
    start < after.length &&
    before[start] === after[start]
  )
    start++;
  let end = 0;
  while (
    end < before.length - start &&
    end < after.length - start &&
    before[before.length - 1 - end] === after[after.length - 1 - end]
  )
    end++;
  const rows = before.length - start - end;
  const columns = after.length - start - end;
  const changes: BlockChange[] = [];
  for (let index = 0; index < start; index++)
    changes.push({ kind: "same", index });

  const compared = rows * columns <= 1_000_000;
  // Length of the common order from each pair of positions to the end.
  const common = compared
    ? Array.from({ length: rows + 1 }, () => new Uint32Array(columns + 1))
    : [];
  if (compared)
    for (let row = rows - 1; row >= 0; row--)
      for (let column = columns - 1; column >= 0; column--)
        common[row][column] =
          before[start + row] === after[start + column]
            ? common[row + 1][column + 1] + 1
            : Math.max(common[row + 1][column], common[row][column + 1]);
  let row = 0;
  let column = 0;
  while (row < rows || column < columns) {
    if (
      compared &&
      row < rows &&
      column < columns &&
      before[start + row] === after[start + column]
    ) {
      changes.push({ kind: "same", index: start + column++ });
      row++;
    } else if (
      row < rows &&
      (!compared ||
        column === columns ||
        common[row + 1][column] >= common[row][column + 1])
    )
      changes.push({ kind: "removed", index: start + row++ });
    else changes.push({ kind: "added", index: start + column++ });
  }
  for (let index = after.length - end; index < after.length; index++)
    changes.push({ kind: "same", index });
  return changes;
}
