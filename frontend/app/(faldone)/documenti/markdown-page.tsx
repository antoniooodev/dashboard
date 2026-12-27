import { t } from "../../text";
import { readMarkdown } from "./markdown";

/** A sheet of paper with the start of a document, for people to look at. */
export function MarkdownPage({
  markdown,
  title,
  small = false,
  whole = false,
}: {
  markdown: string;
  title?: string;
  small?: boolean;
  /** Reads the text to its end, not only its start. */
  whole?: boolean;
}) {
  return (
    <div
      className="markdown-page"
      data-small={small || undefined}
      {...(small
        ? { "aria-hidden": true }
        : { role: "region", "aria-label": t("Preview"), tabIndex: 0 })}
    >
      {title && <p className="markdown-title">{title}</p>}
      {readMarkdown(markdown, small ? 14 : whole ? Infinity : undefined).map(
        (block, index) => {
          if (block.kind === "heading")
            return (
              <p
                key={index}
                className="markdown-heading"
                data-level={block.level}
              >
                {block.text}
              </p>
            );
          if (block.kind === "table")
            return (
              <table key={index}>
                <tbody>
                  {block.rows.map((row, line) => (
                    <tr key={line}>
                      {row.map((cell, column) =>
                        line ? (
                          <td key={column}>{cell}</td>
                        ) : (
                          <th key={column}>{cell}</th>
                        ),
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            );
          if (block.kind === "checks")
            return (
              <ul key={index} className="markdown-checks">
                {block.items.map(({ done, text }, line) => (
                  <li key={line} data-done={done || undefined}>
                    {text}
                  </li>
                ))}
              </ul>
            );
          if (block.kind === "list") {
            const List = block.ordered ? "ol" : "ul";
            return (
              <List key={index} className="markdown-list">
                {block.items.map((text, line) => (
                  <li key={line}>{text}</li>
                ))}
              </List>
            );
          }
          if (block.kind === "quote")
            return <blockquote key={index}>{block.text}</blockquote>;
          if (block.kind === "code") return <pre key={index}>{block.text}</pre>;
          return <p key={index}>{block.text}</p>;
        },
      )}
    </div>
  );
}
