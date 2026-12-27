import { request } from "../../model";
import { msg } from "../../text";

export interface Note {
  id: string;
  parent_id: string | null;
  title: string;
  content: string;
  blocks: object | null;
  tags: string[];
  favorite: boolean;
  archived: boolean;
  owned: boolean;
  version: number;
  updated_at: string;
  can_collaborate?: boolean;
}

/** Notes written before the block editor hold plain lines of text. */
export const noteBlocks = ({
  blocks,
  content,
}: Pick<Note, "blocks" | "content">) =>
  blocks ?? {
    type: "doc",
    content: content.split("\n").map((line) => ({
      type: "paragraph",
      ...(line && { content: [{ type: "text", text: line }] }),
    })),
  };

export const noteTitleLimit = 160;

/** Cuts a title to the limit without splitting a character. */
export const noteTitle = (title: string) =>
  title.slice(0, noteTitleLimit).replace(/[\uD800-\uDBFF]$/u, "");

/** Reads labels separated by commas, or returns null when there are too many. */
export function readTags(text: string) {
  const tags = [
    ...new Set(
      text
        .split(",")
        .map((tag) => tag.trim())
        .filter(Boolean),
    ),
  ];
  return tags.length <= 12 && tags.every((tag) => tag.length <= 40)
    ? tags
    : null;
}
export const tagsProblem = msg("Use at most 12 tags of 40 characters.");

export type Details = Partial<
  Pick<Note, "title" | "tags" | "favorite" | "archived">
>;

/** Changes the page around a body that other people may be editing. */
export async function changeDetails(path: string, details: Details) {
  for (let attempt = 0; ; attempt++) {
    const latest = await request<Note>(path);
    try {
      return await request<Note>(path, {
        method: "PUT",
        body: JSON.stringify({
          title: latest.title,
          ...(latest.blocks
            ? { blocks: latest.blocks }
            : { content: latest.content, blocks: null }),
          tags: latest.tags,
          favorite: latest.favorite,
          archived: latest.archived,
          ...details,
          version: latest.version,
        }),
      });
    } catch (reason) {
      const stale =
        reason instanceof Error && "status" in reason && reason.status === 409;
      if (!stale || attempt === 2) throw reason;
    }
  }
}
