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
