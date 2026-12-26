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
