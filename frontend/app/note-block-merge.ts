import { Fragment, type Node } from "prosemirror-model";

export function changedNoteBlocks(base: Node, next: Node) {
  let from = 0;
  while (
    from < Math.min(base.childCount, next.childCount) &&
    base.child(from).eq(next.child(from))
  )
    from++;
  let to = base.childCount;
  let end = next.childCount;
  while (
    to > from &&
    end > from &&
    base.child(to - 1).eq(next.child(end - 1))
  ) {
    to--;
    end--;
  }
  return {
    from,
    to,
    blocks: Array.from({ length: end - from }, (_, index) =>
      next.child(from + index),
    ),
  };
}

export function mergeNoteBlocks(base: Node, local: Node, remote: Node) {
  if (local.eq(remote) || base.eq(remote)) return local;
  if (base.eq(local)) return remote;
  const [first, second] = [
    changedNoteBlocks(base, local),
    changedNoteBlocks(base, remote),
  ].sort((left, right) => left.from - right.from);
  if (first.from === second.from || first.to > second.from) return null;
  const blocks = Array.from({ length: base.childCount }, (_, index) =>
    base.child(index),
  );
  blocks.splice(second.from, second.to - second.from, ...second.blocks);
  blocks.splice(first.from, first.to - first.from, ...first.blocks);
  return base.copy(Fragment.from(blocks));
}
